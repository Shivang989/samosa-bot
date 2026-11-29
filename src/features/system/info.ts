import { SpeedEngine } from "../../speed/engine";
import { extractTelegramId, UserCommandPayload } from "../../telegram/types";
import { UserAccounts } from "../../telegram/user/accounts";

export function registerSystemCommands(): void {
    SpeedEngine.registerCommand({
        name: ".ping",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Measure command latency and verify active session",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const elapsedMs = Math.max(
                0.1,
                Math.round(SpeedEngine.telemetry.elapsedMs(ctx.input.receivedAtNs) * 100) / 100
            );

            await ctx.timeTelegram(async () => {
                if (typeof message.edit === "function") {
                    await message.edit({
                        text: [
                            `🏓 **Pong!**`,
                            `⏱️ **Processing:** \`${elapsedMs}ms\``,
                            `👤 **Account:** \`${identity.userId}\``,
                            `🚀 **Engine:** Samosa Runtime`
                        ].join("\n")
                    });
                }
            });
        }
    });

    SpeedEngine.registerCommand({
        name: ".id",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Display chat ID, operator ID, and replied user ID",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const chatId = extractTelegramId(message?.chatId || message?.peerId) || "Unknown";

            let replyLine = "";
            if (message?.replyTo?.replyToMsgId && typeof message.getReplyMessage === "function") {
                const replied: any = await ctx.timeTelegram(() =>
                    message.getReplyMessage().catch(() => null)
                );
                if (replied) {
                    const targetId = extractTelegramId(replied.senderId) || "Anonymous";
                    replyLine = `\n🎯 **Replied User ID:** \`${targetId}\`\n🔹 **Replied Msg ID:** \`${replied.id}\``;
                }
            }

            await ctx.timeTelegram(async () => {
                if (typeof message.edit === "function") {
                    await message.edit({
                        text: [
                            `🆔 **Samosa Identifier**`,
                            `━━━━━━━━━━━━━━━━━━━━━`,
                            `📍 **Chat ID:** \`${chatId}\``,
                            `👤 **Your ID:** \`${identity.userId}\`${replyLine}`
                        ].join("\n")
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
