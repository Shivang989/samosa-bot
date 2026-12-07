import { Button } from "telegram/tl/custom/button";
import { BotEvents } from "../../../telegram/bot/events";
import { DmFlowCoordinator } from "../../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { BotMessageContext } from "../../../telegram/types";
import { editMenuMessage } from "../../menus/screens";
import { HelpPermissions } from "../permissions/help-permissions";
import { TutorialKind, TutorialQuizOption } from "../shared/types";
import {
    normalizeTutorialId,
    TutorialService
} from "./tutorial-service";

interface TutorialFlowState {
    userId: string;
    mode:
        | "CREATE_ID"
        | "CREATE_TITLE"
        | "CREATE_SUMMARY"
        | "CREATE_CMD"
        | "ADD_STEP_TEXT"
        | "ADD_STEP_QUIZ";
    targetTutorialId?: string;
    draftId?: string;
    draftTitle?: string;
    draftSummary?: string;
    draftKind?: TutorialKind;
    expiresAt: number;
}

const tutorialFlows = new Map<string, TutorialFlowState>();

export function clearTutorialFlowForTest(userId?: string): void {
    if (userId) tutorialFlows.delete(userId);
    else tutorialFlows.clear();
}

function setTutorialFlow(state: Omit<TutorialFlowState, "expiresAt">): void {
    void DmFlowCoordinator.activate(state.userId, "tutorial_panel");
    tutorialFlows.set(state.userId, {
        ...state,
        expiresAt: Date.now() + 10 * 60 * 1000
    });
}

function getTutorialFlow(userId: string): TutorialFlowState | null {
    const entry = tutorialFlows.get(userId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        tutorialFlows.delete(userId);
        return null;
    }
    return entry;
}

export async function buildTutorialManagerHomeView(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const list = await TutorialService.listTutorials({ includeDrafts: true, page: 0, pageSize: 6 });
    const text = [
        `6️⃣ **Interactive Tutorials & Video Guides Manager**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Active Tutorials (Draft & Published):** \`${list.total}\``,
        `• **Supported Formats:** Step-by-Step, Interactive Quiz, Video + Written Guide, Feature Workflow`
    ].join("\n");

    const buttons = [
        [
            Button.inline("➕ Create Tutorial", Buffer.from("tutmgr:create")),
            Button.inline("📂 Manage Tutorials", Buffer.from("tutmgr:list:0"))
        ],
        [
            Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function buildTutorialInspectView(tutorialId: string): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const tut = await TutorialService.getTutorial(tutorialId);
    if (!tut) {
        return {
            text: `⚠️ Tutorial \`${tutorialId}\` not found.`,
            buttons: [[Button.inline("⬅️ Back", Buffer.from("tutmgr:home"))]]
        };
    }

    const stepLines =
        tut.steps.length === 0
            ? ["• _No steps added yet. Add a content step or quiz checkpoint below._"]
            : tut.steps.map((s) => {
                  const badge = s.isQuiz ? "❓ [Quiz]" : s.mediaId ? "🎥 [Media]" : "📘 [Step]";
                  return `${s.order}. ${badge} **${s.title}** (\`${s.stepId}\`)`;
              });

    const text = [
        `🎓 **Tutorial: ${tut.title}** (\`${tut.tutorialId}\`)`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Kind:** \`${tut.kind}\` | **Status:** \`${tut.status}\` (v${tut.version})`,
        `• **Summary:** ${tut.summary}`,
        `• **Linked Command:** ${tut.relatedCommandKey ? `\`${tut.relatedCommandKey}\`` : "_None_"}`,
        `• **Steps (\`${tut.steps.length}\`):**`,
        ...stepLines
    ].join("\n");

    const buttons = [
        [
            Button.inline("➕ Add Content Step", Buffer.from(`tutmgr:addstep:${tut.tutorialId}`)),
            Button.inline("❓ Add Quiz Step", Buffer.from(`tutmgr:addquiz:${tut.tutorialId}`))
        ],
        [
            Button.inline("🧱 Reorder / Delete Steps", Buffer.from(`tutmgr:steps:${tut.tutorialId}`)),
            Button.inline("🚀 Validate & Publish", Buffer.from(`tutmgr:publish:${tut.tutorialId}`))
        ],
        [Button.inline("🗑 Archive Tutorial", Buffer.from(`tutmgr:archive:${tut.tutorialId}`))],
        [
            Button.inline("⬅️ Tutorials List", Buffer.from("tutmgr:list:0")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function handleTutorialInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const flow = getTutorialFlow(ctx.senderId);
    if (!flow) return false;

    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        tutorialFlows.delete(ctx.senderId);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "❌ Tutorial manager action cancelled." });
        return true;
    }

    try {
        if (flow.mode === "CREATE_ID") {
            const cleanId = normalizeTutorialId(raw);
            if (!cleanId || cleanId.length < 2) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Please send a valid Tutorial ID (e.g., `vault_walkthrough`)."
                });
                return true;
            }
            setTutorialFlow({ userId: ctx.senderId, mode: "CREATE_TITLE", draftId: cleanId });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ Tutorial ID: \`${cleanId}\`\n\nNow send the **Tutorial Title**:`
            });
            return true;
        }

        if (flow.mode === "CREATE_TITLE") {
            setTutorialFlow({
                userId: ctx.senderId,
                mode: "CREATE_SUMMARY",
                draftId: flow.draftId,
                draftTitle: raw
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Now send a short **Summary** for **${raw}**:`
            });
            return true;
        }

        if (flow.mode === "CREATE_SUMMARY") {
            setTutorialFlow({
                userId: ctx.senderId,
                mode: "CREATE_SUMMARY",
                draftId: flow.draftId,
                draftTitle: flow.draftTitle,
                draftSummary: raw
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Select the **Tutorial Type**:`,
                buttons: [
                    [
                        Button.inline("1️⃣ Step-by-Step", Buffer.from("tutmgr:kind:STEP_BY_STEP")),
                        Button.inline("❓ Interactive Quiz", Buffer.from("tutmgr:kind:QUIZ"))
                    ],
                    [
                        Button.inline("🎥 Video + Written", Buffer.from("tutmgr:kind:VIDEO_WRITTEN")),
                        Button.inline("🔄 Workflow", Buffer.from("tutmgr:kind:WORKFLOW"))
                    ],
                    [Button.inline("❌ Cancel", Buffer.from("tutmgr:home"))]
                ]
            });
            return true;
        }

        if (flow.mode === "CREATE_CMD") {
            tutorialFlows.delete(ctx.senderId);
            const created = await TutorialService.createTutorial(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                {
                    tutorialId: flow.draftId!,
                    title: flow.draftTitle!,
                    summary: flow.draftSummary!,
                    kind: flow.draftKind || "STEP_BY_STEP",
                    relatedCommandKey: raw === "-" ? undefined : raw,
                    status: "DRAFT"
                }
            );
            const inspect = await buildTutorialInspectView(created.tutorialId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Tutorial Draft Created!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }

        if (flow.mode === "ADD_STEP_TEXT" && flow.targetTutorialId) {
            const tutId = flow.targetTutorialId;
            tutorialFlows.delete(ctx.senderId);
            // Format: Title | Body | optional_mediaId
            const parts = raw.split("|").map((p) => p.trim());
            const title = parts.length >= 2 ? parts[0] : "Tutorial Step";
            const body = parts.length >= 2 ? parts[1] : parts[0];
            const mediaId = parts[2] || undefined;

            await TutorialService.addStep(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                tutId,
                { title, body, mediaId }
            );

            const inspect = await buildTutorialInspectView(tutId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Tutorial Step Added!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }

        if (flow.mode === "ADD_STEP_QUIZ" && flow.targetTutorialId) {
            const tutId = flow.targetTutorialId;
            // Format: Question | Option A, Option B, Option C | CorrectOptionNumber(1-based) | Explanation
            const parts = raw.split("|").map((p) => p.trim());
            if (parts.length < 3) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message:
                        "⚠️ Format: `<Question> | <Option A, Option B, Option C> | <Correct Number 1..N> | <Optional Explanation>`"
                });
                return true;
            }
            const question = parts[0];
            const rawOpts = parts[1]
                .split(",")
                .map((o) => o.trim())
                .filter(Boolean);
            const correctIdx = Number(parts[2]) - 1;
            if (rawOpts.length < 2 || !Number.isInteger(correctIdx) || correctIdx < 0 || correctIdx >= rawOpts.length) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Provide at least 2 comma-separated options and a valid 1-based correct option number."
                });
                return true;
            }

            const options: TutorialQuizOption[] = rawOpts.map((label, idx) => ({
                optionId: String.fromCharCode(65 + idx),
                label
            }));
            const correctOptionId = options[correctIdx].optionId;
            const explanation = parts[3] || undefined;

            tutorialFlows.delete(ctx.senderId);
            await TutorialService.addStep(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                tutId,
                {
                    title: "Knowledge Check",
                    body: question,
                    isQuiz: true,
                    question,
                    options,
                    correctOptionId,
                    explanation
                }
            );

            const inspect = await buildTutorialInspectView(tutId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Quiz Step Added!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }
    } catch (err: unknown) {
        tutorialFlows.delete(ctx.senderId);
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: `❌ ${msg}` });
        return true;
    }

    return false;
}

export function registerTutorialManagerHandlers(): void {
    DmFlowCoordinator.register("tutorial_panel", clearTutorialFlowForTest);
    BotEvents.registerInterceptor(handleTutorialInput);

    ButtonRouter.registerPrefix("tutmgr:", async (ctx) => {
        if (!(await HelpPermissions.hasPermission(ctx.userId, "help.tutorial.manage"))) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({ message: "⛔ Requires help.tutorial.manage", alert: true })
                    .catch(() => {});
            }
            return;
        }

        if (ctx.data === "tutmgr:home") {
            tutorialFlows.delete(ctx.userId);
            const view = await buildTutorialManagerHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "tutmgr:create") {
            setTutorialFlow({ userId: ctx.userId, mode: "CREATE_ID" });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `➕ **Create Interactive Tutorial**\n\nSend a unique **Tutorial ID** (e.g., \`vault_walkthrough\`), or \`/cancel\`:`,
                [[Button.inline("❌ Cancel", Buffer.from("tutmgr:home"))]]
            );
            return;
        }

        if (ctx.data.startsWith("tutmgr:kind:")) {
            const kind = ctx.data.slice("tutmgr:kind:".length) as TutorialKind;
            const flow = getTutorialFlow(ctx.userId);
            if (!flow?.draftId) return;
            setTutorialFlow({
                userId: ctx.userId,
                mode: "CREATE_CMD",
                draftId: flow.draftId,
                draftTitle: flow.draftTitle,
                draftSummary: flow.draftSummary,
                draftKind: kind
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `Send the **Related Command Key** (e.g., \`save\`) or \`-\` if standalone:`,
                [[Button.inline("❌ Cancel", Buffer.from("tutmgr:home"))]]
            );
            return;
        }

        if (ctx.data.startsWith("tutmgr:list:")) {
            const page = Number(ctx.data.split(":")[2] || "0") || 0;
            const res = await TutorialService.listTutorials({ includeDrafts: true, page, pageSize: 6 });
            const buttons = res.items.map((t) => [
                Button.inline(
                    `${t.status === "PUBLISHED" ? "🟢" : "📝"} ${t.title} (${t.tutorialId})`,
                    Buffer.from(`tutmgr:inspect:${t.tutorialId}`)
                )
            ]);
            buttons.push([Button.inline("⬅️ Back", Buffer.from("tutmgr:home"))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `📂 **Tutorials (${res.total} total)**`,
                buttons
            );
            return;
        }

        if (ctx.data.startsWith("tutmgr:inspect:")) {
            const tutId = ctx.data.slice("tutmgr:inspect:".length);
            const view = await buildTutorialInspectView(tutId);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("tutmgr:addstep:")) {
            const tutId = ctx.data.slice("tutmgr:addstep:".length);
            setTutorialFlow({ userId: ctx.userId, mode: "ADD_STEP_TEXT", targetTutorialId: tutId });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `➕ **Add Content Step to \`${tutId}\`**\n\nSend \`<Step Title> | <Step Instructions> | <optional_mediaId>\`:`,
                [[Button.inline("❌ Cancel", Buffer.from(`tutmgr:inspect:${tutId}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("tutmgr:addquiz:")) {
            const tutId = ctx.data.slice("tutmgr:addquiz:".length);
            setTutorialFlow({ userId: ctx.userId, mode: "ADD_STEP_QUIZ", targetTutorialId: tutId });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `❓ **Add Interactive Quiz Step to \`${tutId}\`**\n\nSend:\n\`<Question> | <Option 1, Option 2, Option 3> | <Correct Option Number 1..N> | <Explanation>\``,
                [[Button.inline("❌ Cancel", Buffer.from(`tutmgr:inspect:${tutId}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("tutmgr:steps:")) {
            const tutId = ctx.data.slice("tutmgr:steps:".length);
            const tut = await TutorialService.getTutorial(tutId);
            if (!tut) return;
            const rows: ReturnType<typeof Button.inline>[][] = tut.steps.map((s) => [
                Button.inline(`#${s.order} ${s.title.slice(0, 18)}`, Buffer.from(`tutmgr:inspect:${tutId}`)),
                Button.inline("⬆️", Buffer.from(`tutmgr:stpmove:${tutId}:${s.stepId}:up`)),
                Button.inline("⬇️", Buffer.from(`tutmgr:stpmove:${tutId}:${s.stepId}:down`)),
                Button.inline("🗑", Buffer.from(`tutmgr:stpdel:${tutId}:${s.stepId}`))
            ]);
            rows.push([Button.inline("⬅️ Back to Tutorial", Buffer.from(`tutmgr:inspect:${tutId}`))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🧱 **Manage Steps for \`${tutId}\`**`,
                rows
            );
            return;
        }

        if (ctx.data.startsWith("tutmgr:stpmove:")) {
            const parts = ctx.data.split(":");
            await TutorialService.moveStep(
                { userId: ctx.userId, name: ctx.firstName },
                parts[2],
                parts[3],
                parts[4] as "up" | "down"
            );
            const view = await buildTutorialInspectView(parts[2]);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("tutmgr:stpdel:")) {
            const parts = ctx.data.split(":");
            await TutorialService.deleteStep(
                { userId: ctx.userId, name: ctx.firstName },
                parts[2],
                parts[3]
            );
            const view = await buildTutorialInspectView(parts[2]);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("tutmgr:publish:")) {
            const tutId = ctx.data.slice("tutmgr:publish:".length);
            try {
                const published = await TutorialService.publishTutorial(
                    { userId: ctx.userId, name: ctx.firstName },
                    tutId
                );
                const view = await buildTutorialInspectView(published.tutorialId);
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    `🚀 **Tutorial Published (v${published.version})!**\n\n${view.text}`,
                    view.buttons
                );
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                await editMenuMessage(ctx.event, ctx.bot, `❌ ${msg}`, [
                    [Button.inline("⬅️ Back to Tutorial", Buffer.from(`tutmgr:inspect:${tutId}`))]
                ]);
            }
            return;
        }

        if (ctx.data.startsWith("tutmgr:archive:")) {
            const tutId = ctx.data.slice("tutmgr:archive:".length);
            await TutorialService.archiveTutorial(
                { userId: ctx.userId, name: ctx.firstName },
                tutId
            );
            const home = await buildTutorialManagerHomeView();
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✅ Tutorial \`${tutId}\` archived.\n\n${home.text}`,
                home.buttons
            );
        }
    });
}
