import { TelegramClient } from "telegram";
import { MongoStore } from "../../data/mongo/client";
import { extractTelegramId } from "../../telegram/types";
import { callLlm, LlmMessage } from "./llm";
import { getConversationHistory } from "./memory";
import { executeTool, TOOL_DEFINITIONS, ToolExecutionContext } from "./tools";

export async function handleTaskConfirmation(
    message: any,
    client: TelegramClient,
    userId: string,
    inputText: string
): Promise<boolean> {
    const clean = inputText.trim().toLowerCase();
    const isConfirm = ["confirm", "yes", "proceed", "approve"].includes(clean);
    const isCancel = ["cancel", "no", "stop", "abort"].includes(clean);
    if (!isConfirm && !isCancel) return false;

    const col = MongoStore.collections.vault.db.collection("agent_tasks");
    const chatIdStr = extractTelegramId(message.chatId || message.peerId) || userId;

    const pendingTask: any = await col.findOne({
        userId,
        chatId: chatIdStr,
        status: "AWAITING_CONFIRMATION",
        expiresAt: { $gt: new Date() }
    }).catch(() => null);

    if (!pendingTask) return false;

    const taskId = String(pendingTask.taskId);
    const pendingAction = pendingTask.pendingAction;

    if (isCancel) {
        await col.updateOne({ taskId }, { $set: { status: "CANCELLED", updatedAt: new Date() } }).catch(() => {});
        if (typeof message.edit === "function") {
            await message.edit({ text: `🛑 **Action Cancelled:** Task \`${taskId}\` aborted.` }).catch(() => {});
        }
        return true;
    }

    if (isConfirm && pendingAction) {
        if (typeof message.edit === "function") {
            await message.edit({ text: `⚡ **Confirmed:** Running \`${pendingAction.toolName}\`...` }).catch(() => {});
        }
        const execContext: ToolExecutionContext = {
            userId,
            role: "USER",
            chatId: chatIdStr,
            peer: message.peerId,
            client,
            triggerMessage: message
        };
        const res = await executeTool(pendingAction.toolName, pendingAction.args || {}, execContext, true);
        await col.updateOne(
            { taskId },
            { $set: { status: res.ok ? "COMPLETED" : "FAILED", pendingAction: null, updatedAt: new Date() } }
        ).catch(() => {});

        if (typeof message.edit === "function") {
            await message.edit({
                text: `✅ **Task Completed: \`${taskId}\`**\n━━━━━━━━━━━━━━━━━━━━━\n🔧 **Tool:** \`${pendingAction.toolName}\`\n📄 **Output:**\n${res.output}`
            }).catch(() => {});
        }
        return true;
    }

    return false;
}
export async function runAgentTask(
    prompt: string,
    context: ToolExecutionContext,
    options?: { maxSteps?: number; replyToMsgId?: number }
): Promise<string> {
    const maxSteps = options?.maxSteps || 4;
    const taskId = `task_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const { userId, chatId, client, peer } = context;
    const col = MongoStore.collections.vault.db.collection("agent_tasks");

    let progressMsg: any = null;
    try {
        progressMsg = await client.sendMessage(peer, {
            message: `🧠 **Samosa Agent:** Analyzing request [\`${taskId}\`]...`,
            replyTo: options?.replyToMsgId
        });
    } catch {}

    const messages: LlmMessage[] = [];
    const recentTurns = await getConversationHistory(userId, chatId, 4).catch(() => []);
    for (const turn of recentTurns) {
        messages.push({ role: turn.role, content: turn.text });
    }
    messages.push({ role: "user", content: prompt });

    await col.insertOne({
        taskId, userId, chatId, prompt, steps: [], status: "RUNNING", createdAt: new Date(), updatedAt: new Date()
    }).catch(() => {});

    try {
        let finalResponse = "";
        for (let step = 1; step <= maxSteps; step++) {
            const systemPrompt = [
                `You are Samosa, an autonomous multi-step AI assistant operating inside Telegram.`,
                `Available tools: ${TOOL_DEFINITIONS.map((t) => `${t.name} (${t.description})`).join("; ")}`,
                `To call a tool, respond ONLY with JSON: \`\`\`json\n{"action":"tool_call","toolName":"<name>","args":{...}}\n\`\`\``,
                `To give the final answer, respond ONLY with JSON: \`\`\`json\n{"action":"final_answer","answer":"<response>"}\n\`\`\``
            ].join("\n");

            const llmRes = await callLlm({ userId, systemPrompt, messages, tools: TOOL_DEFINITIONS, timeoutMs: 25_000 });
            if (!llmRes.content) {
                finalResponse = "⚠️ No response received from AI provider.";
                break;
            }

            const jsonMatch = llmRes.content.match(/```json\s*([\s\S]*?)\s*```/) || llmRes.content.match(/\{[\s\S]*\}/);
            let parsed: any = null;
            if (jsonMatch) {
                try { parsed = JSON.parse(jsonMatch[1] || jsonMatch[0]); } catch {}
            }

            if (!parsed || parsed.action === "final_answer") {
                finalResponse = parsed?.answer || llmRes.content.replace(/```json[\s\S]*?```/g, "").trim();
                break;
            }

            if (parsed.action === "tool_call" && parsed.toolName) {
                const toolName = String(parsed.toolName);
                const toolArgs = parsed.args || {};
                const toolResult = await executeTool(toolName, toolArgs, context, false);

                if (toolResult.requiresConfirmation) {
                    const expiresAt = new Date(Date.now() + 120_000);
                    await col.updateOne(
                        { taskId },
                        { $set: { status: "AWAITING_CONFIRMATION", pendingAction: { toolName, args: toolResult.pendingArgs || toolArgs }, expiresAt, updatedAt: new Date() } }
                    ).catch(() => {});
                    const notice = `⚠️ **Confirmation Required [\`${taskId}\`]**\n━━━━━━━━━━━━━━━━━━━━━\n🔧 **Action:** ${toolResult.confirmationDescription}\n\nReply **confirm** to proceed or **cancel** to abort within 2 minutes.`;
                    if (progressMsg) await progressMsg.edit({ text: notice }).catch(() => {});
                    return notice;
                }

                messages.push({ role: "assistant", content: `Invoked ${toolName}` });
                messages.push({ role: "tool", content: `[Tool Result: ${toolName}]:\n${toolResult.output}` });
            } else {
                finalResponse = llmRes.content;
                break;
            }
        }

        if (!finalResponse) finalResponse = "✅ Task processing completed.";
        await col.updateOne({ taskId }, { $set: { status: "COMPLETED", updatedAt: new Date() } }).catch(() => {});
        if (progressMsg) await progressMsg.edit({ text: `🤖 **Samosa:**\n\n${finalResponse}` }).catch(() => {});
        return finalResponse;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await col.updateOne({ taskId }, { $set: { status: "FAILED", errorReason: msg, updatedAt: new Date() } }).catch(() => {});
        const failText = `❌ **Agent Error:** \`${msg}\``;
        if (progressMsg) await progressMsg.edit({ text: failText }).catch(() => {});
        return failText;
    }
}
