import { Api, TelegramClient } from "telegram";
import { MongoStore } from "../../data/mongo/client";
import { SpeedEngine } from "../../speed/engine";
import { parseUserCommandTrigger, registerIncomingHook } from "../../telegram/router/commands";
import { extractTelegramId, SessionIdentity, UserCommandPayload } from "../../telegram/types";
import { handleTaskConfirmation, runAgentTask } from "./agent";
import { generateLlmResponse } from "./llm";
import { addUserMemory, buildUserMemoryContext, clearUserMemories, deleteUserMemory, listUserMemories } from "./memory";
import { AssistSticker, classifyStickerSemantics } from "./packs";
import { ToolExecutionContext } from "./tools";

export const STICKER_COOLDOWN_MS = 120_000;
export const DEFAULT_INACTIVITY_MS = 180_000;

const automatedOutgoingIds = new Set<string>();
const lastManualActivity = new Map<string, number>();
const stickerStreakCounter = new Map<string, number>();
const autoReplyRateWindow = new Map<string, { count: number; windowStart: number }>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function registerAutomatedOutgoing(userId: string, messageId?: number): void {
    if (!messageId) return;
    const key = `${userId}_${messageId}`;
    automatedOutgoingIds.add(key);
    if (automatedOutgoingIds.size > 2000) {
        const oldest = automatedOutgoingIds.values().next().value;
        if (oldest) automatedOutgoingIds.delete(oldest);
    }
}

export async function selectAndReserveSticker(
    userId: string,
    senderIdStr: string,
    incomingEmoji: string,
    incomingPackShortName: string
): Promise<{ status: "RESERVED" | "ALL_ON_COOLDOWN" | "NO_PACKS"; sticker?: AssistSticker }> {
    let stickersCol: any; try { stickersCol = MongoStore.collections.vault.db.collection("assist_stickers"); } catch { return { status: "NO_PACKS" }; }
    const allStickers = (await stickersCol.find({ userId }).toArray()) as unknown as AssistSticker[];
    if (!allStickers || allStickers.length === 0) return { status: "NO_PACKS" };

    const now = new Date();
    const nowMs = now.getTime();
    const targetCats = classifyStickerSemantics(incomingEmoji, incomingPackShortName);

    const scored = allStickers.map((s) => {
        const sCats = s.categories?.length ? s.categories : classifyStickerSemantics(s.emoji, s.packTitle || s.packShortName);
        let score = s.emoji && incomingEmoji && s.emoji.includes(incomingEmoji) ? 50 : 0;
        for (const cat of targetCats) if (sCats.includes(cat)) score += 30;
        if (s.lastSentToPeer === senderIdStr) score -= 15;
        const cooling = Boolean(s.cooldownUntil) && new Date(s.cooldownUntil!).getTime() > nowMs;
        return { sticker: s, relevance: score, cooling };
    });

    const relevant = scored.filter((x) => x.relevance > 0);
    const pool = (relevant.length > 0 ? relevant : scored)
        .filter((x) => !x.cooling)
        .sort((a, b) => b.relevance - a.relevance);

    if (pool.length === 0) return { status: "ALL_ON_COOLDOWN" };

    for (const item of pool.slice(0, 20)) {
        const lockNow = new Date();
        const lockUntil = new Date(lockNow.getTime() + STICKER_COOLDOWN_MS);
        const claimed = await stickersCol.findOneAndUpdate(
            {
                userId,
                documentId: item.sticker.documentId,
                $or: [{ cooldownUntil: { $exists: false } }, { cooldownUntil: null }, { cooldownUntil: { $lte: lockNow } }]
            },
            { $set: { cooldownUntil: lockUntil, lastUsedAt: lockNow, lastSentToPeer: senderIdStr } },
            { returnDocument: "after" }
        ).catch(() => null);
        const doc = (claimed as any)?.value ?? claimed;
        if (doc?.documentId === item.sticker.documentId) {
            return { status: "RESERVED", sticker: doc as AssistSticker };
        }
    }
    return { status: "ALL_ON_COOLDOWN" };
}
async function handleAssistIncoming(
    userId: string,
    client: TelegramClient,
    message: any,
    identity: SessionIdentity
): Promise<void> {
    const rawText = String(message?.text || message?.message || "").trim();

    if (message?.out) {
        if (message?.id && automatedOutgoingIds.has(`${userId}_${message.id}`)) return;
        const parsedTrigger = parseUserCommandTrigger(rawText);
        if (!parsedTrigger || !SpeedEngine.registry.resolve(parsedTrigger.canonicalCommand)) lastManualActivity.set(userId, Date.now());
        if (rawText) {
            const handledConfirm = await handleTaskConfirmation(message, client, userId, rawText).catch(() => false);
            if (handledConfirm) return;
            if (/^(samosa|jarvis)\b/i.test(rawText)) {
                const query = rawText.replace(/^(samosa|jarvis)\b[,:\s]*/i, "").trim();
                if (query) {
                    const chatId = extractTelegramId(message.chatId || message.peerId) || userId;
                    const ctx: ToolExecutionContext = { userId, role: identity.role, chatId, peer: message.peerId, client, triggerMessage: message };
                    await runAgentTask(query, ctx, { replyToMsgId: message.id });
                }
            }
        }
        return;
    }

    const senderIdStr = extractTelegramId(message?.senderId || message?.peerId);
    if (!senderIdStr || senderIdStr === "777000" || senderIdStr === userId) return;

    let sessionsCol: any; try { sessionsCol = MongoStore.collections.vault.db.collection("sessions"); } catch { return; }
    const session: any = await sessionsCol?.findOne({ userId }).catch(() => null);
    if (!session?.assistEnabled) return;

    const sender: any = typeof message.getSender === "function" ? await message.getSender().catch(() => null) : null;
    if (sender?.bot) return;

    const thresholdMs = typeof session.assistInactivityMs === "number" ? session.assistInactivityMs : DEFAULT_INACTIVITY_MS;
    const lastActive = lastManualActivity.get(userId) || 0;
    if (lastActive > 0 && Date.now() - lastActive < thresholdMs) return;

    const rateKey = `${userId}_${senderIdStr}`;
    const rate = autoReplyRateWindow.get(rateKey);
    if (rate && Date.now() - rate.windowStart < 120_000) {
        if (rate.count >= 3) return;
    } else {
        autoReplyRateWindow.set(rateKey, { count: 0, windowStart: Date.now() });
    }

    const isDm = Boolean(message?.isPrivate || message?.peerId?.className === "PeerUser" || message?.peerId?.userId);
    const isMentioned = Boolean(message?.mentioned);
    let isReplyToSelf = false;
    if ((message?.isReply || message?.replyTo) && typeof message?.getReplyMessage === "function") {
        const rep = await message.getReplyMessage().catch(() => null);
        if (rep && (rep.out || extractTelegramId(rep.senderId) === userId)) isReplyToSelf = true;
    }
    if (!isDm && !isMentioned && !isReplyToSelf) return;
    const chatIdStr = extractTelegramId(message.chatId || message.peerId) || senderIdStr;
    const eventKey = `${userId}_${chatIdStr}_${message.id}`;
    const eventsCol = MongoStore.collections.vault.db.collection("assist_events");
    try {
        await eventsCol.insertOne({ eventKey, userId, chatId: chatIdStr, senderId: senderIdStr, messageId: message.id, status: "PROCESSING", createdAt: new Date() });
    } catch {
        return;
    }

    let isSticker = Boolean(message?.sticker);
    let incomingEmoji = "✨";
    let incomingPack = "";
    const doc = message?.media?.document || message?.document;
    for (const attr of doc?.attributes || []) {
        if (attr instanceof Api.DocumentAttributeSticker || attr.className === "DocumentAttributeSticker") {
            isSticker = true;
            incomingEmoji = attr.alt || "✨";
            if (attr.stickerset instanceof Api.InputStickerSetShortName) incomingPack = attr.stickerset.shortName;
            break;
        }
    }

    const streakKey = `${userId}_${chatIdStr}`;
    if (isSticker && (stickerStreakCounter.get(streakKey) || 0) < 3) {
        const res = await selectAndReserveSticker(userId, senderIdStr, incomingEmoji, incomingPack);
        if (res.status === "RESERVED" && res.sticker) {
            await sleep(1200);
            try {
                const setRes: any = await client.invoke(new Api.messages.GetStickerSet({
                    stickerset: new Api.InputStickerSetShortName({ shortName: res.sticker.packShortName }),
                    hash: 0
                }));
                const targetDoc = (setRes?.documents || []).find((d: any) => d.id?.toString() === res.sticker!.documentId);
                if (targetDoc) {
                    const sent: any = await client.sendMessage(message.peerId, { file: targetDoc, replyTo: message.id });
                    registerAutomatedOutgoing(userId, sent?.id);
                    stickerStreakCounter.set(streakKey, (stickerStreakCounter.get(streakKey) || 0) + 1);
                    const cur = autoReplyRateWindow.get(rateKey) || { count: 0, windowStart: Date.now() };
                    autoReplyRateWindow.set(rateKey, { count: cur.count + 1, windowStart: cur.windowStart });
                    await eventsCol.updateOne({ eventKey }, { $set: { status: "COMPLETED", responseType: "STICKER" } }).catch(() => {});
                    return;
                }
            } catch {}
        }
    } else {
        stickerStreakCounter.set(streakKey, 0);
    }

    const memoryBlock = await buildUserMemoryContext(userId, rawText);
    const persona = memoryBlock || session.customPersona || "Reply naturally and concisely on behalf of the account owner (1-2 short sentences).";
    const prompt = rawText
        ? `Incoming message:\n"${rawText}"\n\nWrite a natural, direct reply on my behalf (1-2 sentences):`
        : `The user sent a "${incomingEmoji}" sticker. Write a brief 1-sentence reaction:`;

    await sleep(1200);
    const replyText = (await generateLlmResponse({ prompt, systemInstruction: persona }))
        .replace(/^(Me\s*:|Reply\s*:)/i, "")
        .replace(/^["']|["']$/g, "")
        .trim();

    if (!replyText) return;
    const sentMsg: any = await client.sendMessage(message.peerId, { message: replyText, replyTo: message.id }).catch(() => null);
    if (sentMsg?.id) {
        registerAutomatedOutgoing(userId, sentMsg.id);
        const cur = autoReplyRateWindow.get(rateKey) || { count: 0, windowStart: Date.now() };
        autoReplyRateWindow.set(rateKey, { count: cur.count + 1, windowStart: cur.windowStart });
        await eventsCol.updateOne({ eventKey }, { $set: { status: "COMPLETED", responseType: "TEXT", outgoingMessageId: sentMsg.id } }).catch(() => {});
    }
}
export function registerAssistCommands(): void {
    registerIncomingHook(handleAssistIncoming);

    SpeedEngine.registerCommand({
        name: ".assist",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Toggle autonomous AI away-mode proxy (.assist on|off|away <mins>)",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const sub = (ctx.input.args[1] || "").toLowerCase();
            let sessionsCol: any = null; try { sessionsCol = MongoStore.collections.vault.db.collection("sessions"); } catch {}

            if (sub === "on") {
                await ctx.timeDb(() => sessionsCol?.updateOne({ userId: identity.userId }, { $set: { assistEnabled: true } }, { upsert: true }));
                if (typeof message.edit === "function") {
                    await message.edit({ text: `🟢 **Samosa AI Assist: ENABLED** (\`${identity.userId}\`)\n• Replies to DMs & group mentions when away\n• Sticker replies active with 120s cooldown` }).catch(() => {});
                }
                return;
            }
            if (sub === "off") {
                await ctx.timeDb(() => sessionsCol?.updateOne({ userId: identity.userId }, { $set: { assistEnabled: false } }, { upsert: true }));
                if (typeof message.edit === "function") {
                    await message.edit({ text: `🔴 **Samosa AI Assist: DISABLED** (\`${identity.userId}\`)` }).catch(() => {});
                }
                return;
            }
            if (sub === "away") {
                const mins = parseFloat(ctx.input.args[2] || "");
                if (Number.isNaN(mins) || mins < 0.5 || mins > 1440) {
                    if (typeof message.edit === "function") await message.edit({ text: "⚠️ **Usage:** `.assist away <0.5-1440 minutes>`" }).catch(() => {});
                    return;
                }
                await ctx.timeDb(() => sessionsCol?.updateOne({ userId: identity.userId }, { $set: { assistInactivityMs: Math.round(mins * 60_000) } }, { upsert: true }));
                if (typeof message.edit === "function") await message.edit({ text: `⏱️ **Away Threshold:** \`${mins} min\`` }).catch(() => {});
                return;
            }

            const doc: any = await sessionsCol?.findOne({ userId: identity.userId }).catch(() => null);
            const awayMins = Math.round(((doc?.assistInactivityMs || DEFAULT_INACTIVITY_MS) / 60_000) * 10) / 10;
            if (typeof message.edit === "function") {
                await message.edit({
                    text: `ℹ️ **Samosa AI Assist:** ${doc?.assistEnabled ? "🟢 Active" : "🔴 Inactive"}\n⏱️ **Away Threshold:** \`${awayMins} min\`\n\nCommands: \`.assist on\`, \`.assist off\`, \`.assist away <mins>\`, \`.assistpack\``
                }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".memory",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Manage isolated AI long-term memory (.memory add|list|del|clear)",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const sub = (ctx.input.args[1] || "list").toLowerCase();

            if (sub === "add") {
                const content = ctx.input.args.slice(2).join(" ").trim();
                if (!content) {
                    if (typeof message.edit === "function") await message.edit({ text: "⚠️ **Usage:** `.memory add <fact>`" }).catch(() => {});
                    return;
                }
                const item = await addUserMemory(identity.userId, content, "fact");
                if (typeof message.edit === "function") await message.edit({ text: `🧠 **Memory #${item.memoryId} Saved:** \`${item.content}\`` }).catch(() => {});
                return;
            }
            if (sub === "del" || sub === "delete") {
                const id = parseInt(ctx.input.args[2] || "", 10);
                if (Number.isNaN(id)) return;
                const ok = await deleteUserMemory(identity.userId, id);
                if (typeof message.edit === "function") await message.edit({ text: ok ? `🗑️ **Deleted Memory #${id}.**` : `⚠️ **Memory #${id} not found.**` }).catch(() => {});
                return;
            }
            if (sub === "clear") {
                const count = await clearUserMemories(identity.userId);
                if (typeof message.edit === "function") await message.edit({ text: `🧹 **Cleared ${count} memory item(s).**` }).catch(() => {});
                return;
            }

            const memories = await listUserMemories(identity.userId);
            const lines = memories.length ? memories.map((m) => `• **#${m.memoryId}** [\`${m.category}\`]: ${m.content}`) : ["_No facts stored yet. Use `.memory add <fact>`._"];
            if (typeof message.edit === "function") {
                await message.edit({ text: [`🧠 **Isolated AI Memory (${memories.length})**`, `━━━━━━━━━━━━━━━━━━━━━`, ...lines].join("\n") }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".savememory",
        aliases: [".checkmemory"],
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Set or inspect custom AI persona directives",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            let sessionsCol: any = null; try { sessionsCol = MongoStore.collections.vault.db.collection("sessions"); } catch {}
            if (ctx.input.command === ".checkmemory") {
                const doc: any = await sessionsCol?.findOne({ userId: identity.userId }).catch(() => null);
                const persona = doc?.customPersona || "Default Samosa assistant instructions";
                if (typeof message.edit === "function") {
                    await message.edit({ text: `🧠 **Current AI Persona:**\n━━━━━━━━━━━━━━━━━━━━━\n${persona}` }).catch(() => {});
                }
                return;
            }
            const directive = ctx.input.args.slice(1).join(" ").trim();
            if (!directive) {
                if (typeof message.edit === "function") await message.edit({ text: "⚠️ **Usage:** `.savememory <persona instructions>`" }).catch(() => {});
                return;
            }
            await sessionsCol?.updateOne({ userId: identity.userId }, { $set: { customPersona: directive } }, { upsert: true });
            SpeedEngine.cache.invalidatePrefix(`memctx:${identity.userId}:`);
            if (typeof message.edit === "function") await message.edit({ text: `🧠 **Persona Updated:** \`${directive}\`` }).catch(() => {});
        }
    });
}
