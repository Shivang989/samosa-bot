import { SpeedEngine } from "../../speed/engine";
import { UserCommandPayload } from "../../telegram/types";

export function registerCleanupCommands(): void {
    SpeedEngine.registerCommand({
        name: ".d",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Delete replied message and trigger command",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const reply = typeof message.getReplyMessage === "function"
                ? await message.getReplyMessage().catch(() => null)
                : null;

            const idsToDelete: number[] = [];
            if (reply?.id) idsToDelete.push(Number(reply.id));
            if (message?.id) idsToDelete.push(Number(message.id));

            await ctx.timeTelegram(async () => {
                if (idsToDelete.length > 0 && message.peerId && typeof client.deleteMessages === "function") {
                    await client.deleteMessages(message.peerId, idsToDelete, { revoke: true }).catch(() => {});
                } else if (typeof message.delete === "function") {
                    await message.delete({ revoke: true }).catch(() => {});
                }
            });
        }
    });

    SpeedEngine.registerCommand({
        name: ".dall",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Delete recent messages in current chat",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const requested = Number(ctx.input.args[1] || "10");
            const limit = Math.min(50, Math.max(1, Number.isFinite(requested) ? requested : 10));

            await ctx.timeTelegram(async () => {
                const history: any[] = await client.getMessages(message.peerId, { limit: limit + 1 }).catch(() => []);
                const ids = history.map((m) => Number(m.id)).filter((id) => Number.isFinite(id) && id > 0);
                if (ids.length > 0) {
                    await client.deleteMessages(message.peerId, ids, { revoke: true }).catch(() => {});
                }
            });
        }
    });

    SpeedEngine.registerCommand({
        name: ".destruct",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Send a message that self-destructs after N seconds",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const seconds = Number(ctx.input.args[1]);
            const body = ctx.input.args.slice(2).join(" ").trim();

            if (!Number.isFinite(seconds) || seconds < 1 || seconds > 300 || !body) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "ℹ️ **Usage:** `.destruct <1-300s> <message>`" }).catch(() => {});
                }
                return;
            }

            await ctx.timeTelegram(async () => {
                if (typeof message.edit === "function") {
                    await message.edit({ text: body });
                }
            });

            const timer = setTimeout(() => {
                if (typeof message.delete === "function") {
                    void message.delete({ revoke: true }).catch(() => {});
                } else if (message.peerId && message.id) {
                    void client.deleteMessages(message.peerId, [message.id], { revoke: true }).catch(() => {});
                }
            }, seconds * 1000);
            timer.unref();
        }
    });
}
