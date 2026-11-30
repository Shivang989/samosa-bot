import { ObjectId } from "mongodb";
import { Api } from "telegram";
import { MongoStore } from "../../data/mongo/client";
import { SpeedEngine } from "../../speed/engine";
import { extractTelegramId, UserCommandPayload } from "../../telegram/types";

export function parseIstDateTimeToEpoch(dateStr: string, timeStr: string): number | null {
    const [day, month, year] = dateStr.split("/").map(Number);
    const [hours, minutes] = timeStr.split(":").map(Number);
    if (!day || !month || !year || Number.isNaN(hours) || Number.isNaN(minutes)) {
        return null;
    }
    const IST_OFFSET_SECONDS = 5 * 3600 + 30 * 60;
    const utcEpoch = Math.floor(Date.UTC(year, month - 1, day, hours, minutes) / 1000);
    const target = utcEpoch - IST_OFFSET_SECONDS;
    return Number.isFinite(target) ? target : null;
}

export function registerTaskCommands(): void {
    SpeedEngine.registerCommand({
        name: ".set",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Schedule native Telegram cloud messages in IST (UTC+5:30)",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const args = ctx.input.args;

            if (args.length < 6) {
                if (typeof message.edit === "function") {
                    await message.edit({
                        text: "ℹ️ **Usage (IST):** `.set <DD/MM/YYYY> <HH:mm> <count> <interval_sec> <message>`\n**Example:** `.set 05/12/2026 15:30 5 60 Hello`"
                    }).catch(() => {});
                }
                return;
            }

            const scheduleTimestamp = parseIstDateTimeToEpoch(args[1], args[2]);
            const count = parseInt(args[3], 10);
            const interval = parseInt(args[4], 10);
            const payloadMsg = args.slice(5).join(" ").trim();

            if (!scheduleTimestamp || Number.isNaN(count) || Number.isNaN(interval) || count <= 0 || interval < 0 || !payloadMsg) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "❌ **Invalid date, time, count, or interval.**" }).catch(() => {});
                }
                return;
            }

            if (scheduleTimestamp <= Math.floor(Date.now() / 1000)) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "❌ **Scheduled timestamp must be in the future (IST).**" }).catch(() => {});
                }
                return;
            }

            const sendCount = Math.min(count, 100);
            await ctx.timeTelegram(async () => {
                for (let i = 0; i < sendCount; i++) {
                    await client.invoke(new Api.messages.SendMessage({
                        peer: message.peerId,
                        message: payloadMsg,
                        scheduleDate: scheduleTimestamp + i * interval
                    }));
                }
            });

            if (typeof message.edit === "function") {
                await message.edit({
                    text: `✅ **Queued ${sendCount} cloud message(s)** starting at **${args[2]} IST** on **${args[1]}**!`
                }).catch(() => {});
            }
        }
    });
    SpeedEngine.registerCommand({
        name: ".dbset",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Schedule persistent recurring messages in database worker",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const args = ctx.input.args;

            if (args.length < 5) {
                if (typeof message.edit === "function") {
                    await message.edit({
                        text: "ℹ️ **Usage:** `.dbset <delay_sec> <repeat_count> <interval_sec> <message>`\n**Example:** `.dbset 30 10 60 Ping check`"
                    }).catch(() => {});
                }
                return;
            }

            const initialDelay = parseInt(args[1], 10);
            const count = parseInt(args[2], 10);
            const interval = parseInt(args[3], 10);
            const taskMsg = args.slice(4).join(" ").trim();

            if (Number.isNaN(initialDelay) || Number.isNaN(count) || Number.isNaN(interval) || count <= 0 || !taskMsg) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "❌ **Invalid numeric parameters or empty message.**" }).catch(() => {});
                }
                return;
            }

            const chatId = extractTelegramId(message.chatId || message.peerId) || identity.userId;
            await ctx.timeDb(() =>
                MongoStore.collections.vault.db.collection("tasks").insertOne({
                    userId: identity.userId,
                    chatId,
                    isChannel: Boolean(message.isChannel),
                    message: taskMsg,
                    nextRun: Date.now() + initialDelay * 1000,
                    interval: interval * 1000,
                    remaining: count,
                    status: "PENDING",
                    createdAt: Date.now()
                })
            );

            if (typeof message.edit === "function") {
                await message.edit({
                    text: `✅ **Database task scheduled!** Dispatches **${count}** time(s) every **${interval}s**.`
                }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".tasks",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "List active scheduled background tasks",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const activeTasks = await ctx.timeDb(() =>
                MongoStore.collections.vault.db.collection("tasks")
                    .find({ userId: identity.userId, status: "PENDING" })
                    .toArray()
            );

            if (!activeTasks || activeTasks.length === 0) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "📂 **No pending database tasks found.**" }).catch(() => {});
                }
                return;
            }

            const lines = [`📋 **ACTIVE RUNNING TASKS (${activeTasks.length})**`, `━━━━━━━━━━━━━━━━━━━━━`, ``];
            activeTasks.forEach((t: any, idx: number) => {
                const nextSec = Math.max(0, Math.round((Number(t.nextRun) - Date.now()) / 1000));
                lines.push(`**${idx + 1}. ID:** \`${t._id}\``);
                lines.push(`   ↳ **Next Run In:** \`${nextSec}s\` | **Remaining:** \`${t.remaining}\``);
                lines.push(`   ↳ **Content:** "${String(t.message || "").slice(0, 30)}..."\n`);
            });
            lines.push(`Cancel any task using \`.canceltask <task_id>\``);

            if (typeof message.edit === "function") {
                await message.edit({ text: lines.join("\n") }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".canceltask",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Cancel a pending scheduled database task",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const taskId = ctx.input.args[1]?.trim();
            if (!taskId) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "ℹ️ **Usage:** `.canceltask <task_id>`" }).catch(() => {});
                }
                return;
            }

            try {
                const res = await ctx.timeDb(() =>
                    MongoStore.collections.vault.db.collection("tasks").updateOne(
                        { _id: new ObjectId(taskId), userId: identity.userId },
                        { $set: { status: "CANCELLED" } }
                    )
                );
                if (typeof message.edit === "function") {
                    await message.edit({
                        text: res.modifiedCount > 0
                            ? `✅ **Task \`${taskId}\` cancelled.**`
                            : "❌ **Task not found or already completed.**"
                    }).catch(() => {});
                }
            } catch {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "❌ **Invalid task identifier format.**" }).catch(() => {});
                }
            }
        }
    });
}
