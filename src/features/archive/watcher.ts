import { ResourceManager } from "../../core/resources";
import { TelegramClient } from "telegram";
import { logger } from "../../core/logger";
import { MongoStore } from "../../data/mongo/client";
import { SpeedEngine } from "../../speed/engine";
import { registerIncomingHook } from "../../telegram/router/commands";
import { extractTelegramId, SessionIdentity, UserCommandPayload } from "../../telegram/types";
import { UserAccounts } from "../../telegram/user/accounts";

export interface WatcherRule {
    sessionUserId: string;
    sourceChatId: string;
    sourceTitle?: string;
    destinationChatId: string;
    destinationTopicId?: number;
    mode: "ALL" | "TEXT_ONLY" | "MEDIA_ONLY";
    active: boolean;
}

interface QueueItem {
    client: TelegramClient;
    destinationChatId: string;
    destinationTopicId?: number;
    header: string;
    message: any;
}

class ArchiverEngine {
    private watchersCache = new Map<string, WatcherRule[]>();
    private dispatchQueue: QueueItem[] = [];
    private isQueueProcessing = false;
    private queueTimer: NodeJS.Timeout | null = null;

    startQueueWorker(): void {
        if (this.queueTimer) return;
        this.queueTimer = setInterval(async () => {
            if (this.isQueueProcessing || this.dispatchQueue.length === 0 || !ResourceManager.canAcceptBackground()) return;
            this.isQueueProcessing = true;
            const item = this.dispatchQueue.shift();
            if (!item) { this.isQueueProcessing = false; return; }
            try {
                const target: any = /^-?\d+$/.test(item.destinationChatId) ? BigInt(item.destinationChatId) : item.destinationChatId;
                const opts: any = {};
                if (item.destinationTopicId) opts.replyTo = item.destinationTopicId;
                if (item.message?.media) {
                    opts.file = item.message.media;
                    opts.caption = `${item.header}${item.message.text || ""}`;
                    await item.client.sendFile(target, opts);
                } else {
                    opts.message = `${item.header}${item.message?.text || ""}`;
                    await item.client.sendMessage(target, opts);
                }
            } catch (err: unknown) {
                logger.warn("archiver", "queue_dispatch_failed", { message: err instanceof Error ? err.message : String(err) });
            } finally {
                this.isQueueProcessing = false;
            }
        }, 1200);
        this.queueTimer.unref();
    }

    async initWatchers(): Promise<void> {
        try {
            const rules = await MongoStore.collections.vault.db.collection("watchers").find({ active: true }).toArray();
            this.watchersCache.clear();
            for (const raw of rules) {
                const rule = raw as unknown as WatcherRule;
                const list = this.watchersCache.get(rule.sessionUserId) || [];
                list.push(rule);
                this.watchersCache.set(rule.sessionUserId, list);
            }
        } catch {}
    }

    async addWatcher(rule: WatcherRule): Promise<void> {
        await MongoStore.collections.vault.db.collection("watchers").updateOne(
            { sessionUserId: rule.sessionUserId, sourceChatId: rule.sourceChatId },
            { $set: rule },
            { upsert: true }
        );
        await this.initWatchers();
    }

    async removeWatcher(sessionUserId: string, sourceChatId: string): Promise<boolean> {
        const res = await MongoStore.collections.vault.db.collection("watchers").deleteOne({ sessionUserId, sourceChatId });
        await this.initWatchers();
        return (res.deletedCount || 0) > 0;
    }

    getRulesForUser(sessionUserId: string): WatcherRule[] {
        return this.watchersCache.get(sessionUserId) || [];
    }
    async handleIncomingMessage(userId: string, client: TelegramClient, message: any, _identity: SessionIdentity): Promise<void> {
        const rules = this.watchersCache.get(userId);
        if (!rules || rules.length === 0) return;

        const rawChatId = extractTelegramId(message.chatId || message.peerId);
        if (!rawChatId) return;

        const matched = rules.find((r) => r.sourceChatId === rawChatId || rawChatId.endsWith(r.sourceChatId.replace("-100", "")));
        if (!matched || rawChatId === matched.destinationChatId) return;
        if (matched.mode === "TEXT_ONLY" && message.media) return;
        if (matched.mode === "MEDIA_ONLY" && !message.media) return;

        let senderTitle = "Unknown";
        try {
            const sender: any = await message.getSender();
            senderTitle = sender?.firstName || sender?.title || extractTelegramId(message.senderId) || "Anonymous";
        } catch {}

        const timeFormatted = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
        const header = [
            `📡 **LIVE MIRROR FEED**`,
            `━━━━━━━━━━━━━━━━━━━━━`,
            `📍 **Source:** \`${matched.sourceTitle || "Monitored Chat"}\` (\`${rawChatId}\`)`,
            `👤 **Sender:** \`${senderTitle}\` (\`${extractTelegramId(message.senderId) || "N/A"}\`)`,
            `🕒 **Time:** \`${timeFormatted} IST\``,
            `━━━━━━━━━━━━━━━━━━━━━`,
            ``
        ].join("\n");

        this.dispatchQueue.push({
            client,
            destinationChatId: matched.destinationChatId,
            destinationTopicId: matched.destinationTopicId,
            header,
            message
        });
    }

    async dumpHistory(sessionUserId: string, sourceChatId: string, limit: number, destinationChatId: string, topicId?: number): Promise<number> {
        const client = UserAccounts.getClient(sessionUserId);
        if (!client) throw new Error(`Session user ${sessionUserId} is offline.`);

        const targetSource: any = /^-?\d+$/.test(sourceChatId) ? BigInt(sourceChatId) : sourceChatId;
        const messages: any[] = await client.getMessages(targetSource, { limit: Math.min(200, Math.max(1, limit)) });
        const chronological = [...messages].reverse();

        for (const msg of chronological) {
            let senderName = "User";
            try {
                const s: any = await msg.getSender();
                senderName = s?.firstName || s?.title || extractTelegramId(msg.senderId) || "Unknown";
            } catch {}
            const header = `📂 **HISTORICAL ARCHIVE DUMP**\n━━━━━━━━━━━━━━━━━━━━━\n👤 **Sender:** \`${senderName}\` | **Msg ID:** \`${msg.id}\`\n\n`;
            this.dispatchQueue.push({ client, destinationChatId, destinationTopicId: topicId, header, message: msg });
        }
        return chronological.length;
    }
}

export const Archiver = new ArchiverEngine();

export function registerArchiveHandlers(): void {
    Archiver.startQueueWorker();
    registerIncomingHook((userId, client, message, identity) =>
        Archiver.handleIncomingMessage(userId, client, message, identity)
    );

    SpeedEngine.registerCommand({
        name: ".watch",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Mirror messages from current chat into a destination chat ID",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const destChatId = ctx.input.args[1]?.trim();
            const modeArg = (ctx.input.args[2] || "ALL").toUpperCase();
            const mode = modeArg === "TEXT_ONLY" || modeArg === "MEDIA_ONLY" ? modeArg : "ALL";
            const sourceChatId = extractTelegramId(message.chatId || message.peerId);

            if (!destChatId || !sourceChatId) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "ℹ️ **Usage:** `.watch <destination_chat_id> [ALL|TEXT_ONLY|MEDIA_ONLY]`" }).catch(() => {});
                }
                return;
            }

            const entity: any = await client.getEntity(message.peerId).catch(() => null);
            await ctx.timeDb(() =>
                Archiver.addWatcher({
                    sessionUserId: identity.userId,
                    sourceChatId,
                    sourceTitle: entity?.title || entity?.firstName || sourceChatId,
                    destinationChatId: destChatId,
                    mode,
                    active: true
                })
            );
            if (typeof message.edit === "function") {
                await message.edit({ text: `📡 **Watcher Active:** Mirroring \`${sourceChatId}\` ➔ \`${destChatId}\` (\`${mode}\`).` }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".unwatch",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Stop mirroring current or specified chat ID",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const sourceId = ctx.input.args[1]?.trim() || extractTelegramId(message.chatId || message.peerId);
            if (!sourceId) return;
            const removed = await ctx.timeDb(() => Archiver.removeWatcher(identity.userId, sourceId));
            if (typeof message.edit === "function") {
                await message.edit({
                    text: removed ? `🛑 **Watcher Stopped** for \`${sourceId}\`.` : `ℹ️ **No active watcher** for \`${sourceId}\`.`
                }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".watchers",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "List active chat mirror rules",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const rules = Archiver.getRulesForUser(identity.userId);
            if (typeof message.edit === "function") {
                if (rules.length === 0) {
                    await message.edit({ text: "📡 **No active chat watchers configured.**" }).catch(() => {});
                    return;
                }
                const lines = [`📡 **Active Chat Watchers (${rules.length})**`, `━━━━━━━━━━━━━━━━━━━━━`];
                rules.forEach((r, i) => lines.push(`${i + 1}. \`${r.sourceChatId}\` ➔ \`${r.destinationChatId}\` (\`${r.mode}\`)`));
                await message.edit({ text: lines.join("\n") }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".fetch",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Dump recent messages from a source chat into a destination chat",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const sourceId = ctx.input.args[1]?.trim();
            const limit = Number(ctx.input.args[2] || "20");
            const destId = ctx.input.args[3]?.trim() || extractTelegramId(message.chatId || message.peerId);
            if (!sourceId || !destId) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "ℹ️ **Usage:** `.fetch <source_chat_id> <limit> [dest_chat_id]`" }).catch(() => {});
                }
                return;
            }
            const queued = await Archiver.dumpHistory(identity.userId, sourceId, limit, destId);
            if (typeof message.edit === "function") {
                await message.edit({ text: `📂 **Queued ${queued} historical message(s)** for archive delivery.` }).catch(() => {});
            }
        }
    });
}
