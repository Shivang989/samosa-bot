import { ENV } from "../../config/env";
import { logger } from "../../core/logger";
import { RequiredRole } from "../../speed/dispatch";
import { ButtonCallbackContext, ButtonCallbackHandler, extractTelegramId } from "../types";
import { TelegramClient } from "telegram";

class ButtonCallbackRouter {
    private exactHandlers: Map<string, ButtonCallbackHandler> = new Map();
    private prefixHandlers: Array<{ prefix: string; handler: ButtonCallbackHandler }> = [];

    public registerExact(callbackId: string, handler: ButtonCallbackHandler): void {
        this.exactHandlers.set(callbackId, handler);
    }

    public registerPrefix(prefix: string, handler: ButtonCallbackHandler): void {
        this.prefixHandlers.push({ prefix, handler });
    }

    public resolveHandler(data: string): ButtonCallbackHandler | undefined {
        const exact = this.exactHandlers.get(data);
        if (exact) return exact;

        for (const entry of this.prefixHandlers) {
            if (data.startsWith(entry.prefix)) {
                return entry.handler;
            }
        }
        return undefined;
    }

    public async route(event: any, bot: TelegramClient, botUsername: string): Promise<boolean> {
        try {
            if (typeof event?.answer === "function") {
                await event.answer().catch(() => {});
            }
        } catch {}

        let data = "";
        if (event?.data) {
            data = Buffer.isBuffer(event.data) ? event.data.toString("utf-8") : String(event.data);
        } else if (event?.query?.data) {
            data = Buffer.isBuffer(event.query.data)
                ? event.query.data.toString("utf-8")
                : String(event.query.data);
        }

        if (!data) return false;

        const handler = this.resolveHandler(data);
        if (!handler) return false;

        const sender = typeof event?.getSender === "function" ? await event.getSender().catch(() => null) : null;
        const userId =
            extractTelegramId(event?.senderId) ||
            extractTelegramId(event?.query?.userId) ||
            extractTelegramId(sender?.id);

        if (!userId) return false;

        const firstName = String(sender?.firstName || sender?.first_name || "User");
        const username = sender?.username ? String(sender.username) : undefined;
        const role: RequiredRole = ENV.OWNER_IDS.includes(userId) ? "OWNER" : "USER";

        try {
            await handler({
                event,
                bot,
                botUsername,
                data,
                userId,
                firstName,
                username,
                role
            });
            return true;
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            logger.error("bot_buttons", "callback_handler_error", { data, userId, message });
            return false;
        }
    }
}

export const ButtonRouter = new ButtonCallbackRouter();
