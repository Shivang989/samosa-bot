import { Api } from "telegram";
import { SpeedEngine } from "../../speed/engine";
import { extractTelegramId, UserCommandPayload } from "../../telegram/types";
import { UserAccounts } from "../../telegram/user/accounts";

function isPrivateChatMessage(message: any): boolean {
    if (typeof message?.isPrivate === "boolean") {
        return message.isPrivate;
    }
    const peer = message?.peerId;
    if (!peer) return false;
    if (peer.className === "PeerUser") return true;
    if (
        typeof peer === "object" &&
        "userId" in peer &&
        peer.userId !== undefined &&
        !("channelId" in peer) &&
        !("chatId" in peer)
    ) {
        return true;
    }
    return false;
}

function resolveCurrentChatId(message: any, fallbackId: string): string {
    if (message?.chatId !== undefined && message?.chatId !== null) {
        const direct = extractTelegramId(message.chatId);
        if (direct) return direct;
    }

    const peer = message?.peerId;
    if (peer && typeof peer === "object") {
        if (peer.channelId !== undefined && peer.channelId !== null) {
            const raw = extractTelegramId(peer.channelId);
            if (raw) return raw.startsWith("-") ? raw : `-100${raw}`;
        }
        if (peer.chatId !== undefined && peer.chatId !== null) {
            const raw = extractTelegramId(peer.chatId);
            if (raw) return raw.startsWith("-") ? raw : `-${raw}`;
        }
        if (peer.userId !== undefined && peer.userId !== null) {
            const raw = extractTelegramId(peer.userId);
            if (raw) return raw;
        }
    }

    return extractTelegramId(peer) || fallbackId || "Unknown";
}

function resolveRepliedSenderName(sender: any, replied: any): string {
    const candidates = [
        sender?.firstName,
        sender?.first_name,
        sender?.title,
        replied?.postAuthor,
        sender?.username,
        sender?.deleted ? "Deleted Account" : ""
    ];

    for (const candidate of candidates) {
        if (typeof candidate === "string") {
            const sanitized = candidate.replace(/[\r\n\t]+/g, " ").trim();
            if (sanitized) {
                return sanitized;
            }
        }
    }

    return "Anonymous";
}

export function registerSystemCommands(): void {
    SpeedEngine.registerCommand({
        name: ".ping",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Measure command latency and verify active session",
        handler: async (ctx) => {
            const { message } = ctx.input.payload as UserCommandPayload;
            const elapsedMs = Math.max(
                0.1,
                Math.round(SpeedEngine.telemetry.elapsedMs(ctx.input.receivedAtNs) * 100) / 100
            );

            await ctx.timeTelegram(async () => {
                if (typeof message.edit === "function") {
                    await message.edit({
                        text: [
                            `🏓 Pong! ${elapsedMs} ms ⏱️`,
                            `🚀 By: @TheSamosaBot`,
                            `⚡ Fast. Smart. Reliable.`
                        ].join("\n"),
                        formattingEntities: [],
                        parseMode: undefined
                    });
                }
            });
        }
    });

    SpeedEngine.registerCommand({
        name: ".id",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Display chat/user ID or replied user's first name and ID",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const hasReplyHeader = Boolean(
                message?.replyTo?.replyToMsgId || message?.isReply
            );

            let replied: any = null;
            if (hasReplyHeader && typeof message.getReplyMessage === "function") {
                replied = await ctx.timeTelegram(() =>
                    message.getReplyMessage().catch(() => null)
                );
            }

            const isStandaloneForumTopicPost = Boolean(
                message?.replyTo?.forumTopic &&
                !message?.replyTo?.replyToTopId &&
                replied?.className === "MessageService"
            );

            if (hasReplyHeader && !isStandaloneForumTopicPost) {
                let sender: any = replied?.sender || null;
                if (!sender && replied && typeof replied.getSender === "function") {
                    sender = await ctx.timeTelegram(() =>
                        replied.getSender().catch(() => null)
                    );
                }
                if (!sender && replied?.senderId && typeof client?.getEntity === "function") {
                    sender = await ctx.timeTelegram(() =>
                        client.getEntity(replied.senderId).catch(() => null)
                    );
                }

                const targetFirstName = resolveRepliedSenderName(sender, replied);
                const targetUserId =
                    extractTelegramId(replied?.senderId) ||
                    extractTelegramId(sender?.id) ||
                    extractTelegramId(replied?.fromId) ||
                    "Unknown";

                const replyPrefix = `I━━━━━━━━━━━━━\n👤 ${targetFirstName} ID: `;
                const replyText = `${replyPrefix}${targetUserId}`;
                const replyEntities: Api.TypeMessageEntity[] =
                    targetUserId && targetUserId !== "Unknown"
                        ? [
                              new Api.MessageEntityCode({
                                  offset: replyPrefix.length,
                                  length: targetUserId.length
                              })
                          ]
                        : [];

                await ctx.timeTelegram(async () => {
                    if (typeof message.edit === "function") {
                        await message.edit({
                            text: replyText,
                            formattingEntities: replyEntities,
                            parseMode: undefined
                        });
                    }
                });
                return;
            }

            const isPrivate = isPrivateChatMessage(message);
            const myId = extractTelegramId(identity.userId) || "Unknown";
            const chatId = resolveCurrentChatId(message, myId);
            const chatLabel = isPrivate ? "Chat ID" : "Group ID";
            const chatPrefix = `📍 ${chatLabel}: `;
            const text = [
                `${chatPrefix}${chatId}`,
                `I━━━━━━━━━━━━━`,
                `👤 My ID: ${myId}`
            ].join("\n");
            const formattingEntities: Api.TypeMessageEntity[] =
                chatId && chatId !== "Unknown"
                    ? [
                          new Api.MessageEntityCode({
                              offset: chatPrefix.length,
                              length: chatId.length
                          })
                      ]
                    : [];

            await ctx.timeTelegram(async () => {
                if (typeof message.edit === "function") {
                    await message.edit({
                        text,
                        formattingEntities,
                        parseMode: undefined
                    });
                }
            });
        }
    });

    SpeedEngine.registerCommand({
        name: ".count",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Count private chats, groups, and channels",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const dialogs: any[] = await ctx.timeTelegram(() => client.getDialogs({}));
            let privateChats = 0;
            let groups = 0;
            let channels = 0;

            for (const dialog of dialogs) {
                if (dialog.isChannel) channels++;
                else if (dialog.isGroup) groups++;
                else if (dialog.isUser) privateChats++;
            }

            await ctx.timeTelegram(async () => {
                if (typeof message.edit === "function") {
                    await message.edit({
                        text: [
                            `📊 **Account Dialog Metrics**`,
                            `━━━━━━━━━━━━━━━━━━━━━`,
                            `👤 **Private Chats:** \`${privateChats}\``,
                            `👥 **Groups:** \`${groups}\``,
                            `📢 **Channels:** \`${channels}\``,
                            `📁 **Total Dialogs:** \`${dialogs.length}\``
                        ].join("\n")
                    });
                }
            });
        }
    });

    SpeedEngine.registerCommand({
        name: ".optimize",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Run memory cleanup and report runtime resource usage",
        handler: async (ctx) => {
            const { message } = ctx.input.payload as UserCommandPayload;
            const beforeMb = Math.round((process.memoryUsage().heapUsed / 1024 / 1024) * 100) / 100;

            let gcRan = false;
            const globalWithGc = global as unknown as { gc?: () => void };
            if (typeof globalWithGc.gc === "function") {
                globalWithGc.gc();
                gcRan = true;
            }

            const mem = process.memoryUsage();
            const afterMb = Math.round((mem.heapUsed / 1024 / 1024) * 100) / 100;
            const rssMb = Math.round((mem.rss / 1024 / 1024) * 100) / 100;
            const activeSessions = UserAccounts.getActiveUserIds().length;

            await ctx.timeTelegram(async () => {
                if (typeof message.edit === "function") {
                    await message.edit({
                        text: [
                            `⚙️ **Samosa System Optimization**`,
                            `━━━━━━━━━━━━━━━━━━━━━`,
                            `🧠 **Heap Memory:** \`${beforeMb} MB\` ➔ \`${afterMb} MB\``,
                            `🖥️ **Resident Memory (RSS):** \`${rssMb} MB\``,
                            `🟢 **Active Sessions:** \`${activeSessions}\``,
                            `🧹 **Garbage Collection:** \`${gcRan ? "Manual GC Executed" : "Standard V8 Cycle"}\``,
                            `⚡ **Uptime:** \`${Math.floor(process.uptime())}s\``
                        ].join("\n")
                    });
                }
            });
        }
    });

    SpeedEngine.registerCommand({
        name: ".speed",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Show measured p50, p95, and p99 command latency metrics",
        handler: async (ctx) => {
            const { message } = ctx.input.payload as UserCommandPayload;
            const stats = SpeedEngine.getMetricsReport();

            const lines: string[] = [
                `⚡ **Samosa Response Speed Telemetry**`,
                `━━━━━━━━━━━━━━━━━━━━━`,
                `• **Tracked Commands:** \`${stats.totalCommands}\` (\`${stats.totalErrors}\` errors)`,
                `• **L1 Cache Hit Rate:** \`${stats.cacheHitRatePct}%\` (\`${stats.cacheHits}\` hits / \`${stats.cacheMisses}\` misses)`
            ];

            const topCommands = stats.commands.slice(0, 6);
            if (topCommands.length > 0) {
                lines.push("", "**Measured Latencies (ms):**");
                for (const c of topCommands) {
                    lines.push(
                        `• \`${c.command}\` (${c.count}x): p50 \`${c.p50Ms}ms\` | p95 \`${c.p95Ms}ms\` | p99 \`${c.p99Ms}ms\``
                    );
                }
            } else {
                lines.push("", "_No command samples recorded yet._");
            }

            await ctx.timeTelegram(async () => {
                if (typeof message.edit === "function") {
                    await message.edit({ text: lines.join("\n") });
                }
            });
        }
    });
}
