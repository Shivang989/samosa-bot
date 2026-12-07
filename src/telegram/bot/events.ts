import { Api, TelegramClient } from "telegram";
import { logger } from "../../core/logger";
import { ButtonRouter } from "../router/buttons";
import { DmFlowCoordinator } from "./flow-coordinator";
import {
    BotInputInterceptor,
    BotMessageContext,
    BotSlashHandler,
    extractTelegramId
} from "../types";

class BotEventDispatcher {
    private interceptors: BotInputInterceptor[] = [];
    private dmCommands: Map<string, BotSlashHandler> = new Map();
    private groupCommands: Map<string, BotSlashHandler> = new Map();
    private channelCommands: Map<string, BotSlashHandler> = new Map();

    public registerInterceptor(interceptor: BotInputInterceptor): void {
        this.interceptors.push(interceptor);
    }

    public registerDmCommand(command: string, handler: BotSlashHandler): void {
        this.dmCommands.set(command.toLowerCase().replace(/^\//, ""), handler);
    }

    public registerGroupCommand(command: string, handler: BotSlashHandler): void {
        this.groupCommands.set(command.toLowerCase().replace(/^\//, ""), handler);
    }

    public registerChannelCommand(command: string, handler: BotSlashHandler): void {
        this.channelCommands.set(command.toLowerCase().replace(/^\//, ""), handler);
    }

    public isCommandRegistered(command: string): boolean {
        const clean = String(command || "").toLowerCase().replace(/^[/.#]+/, "").trim();
        if (!clean) return false;
        return (
            this.dmCommands.has(clean) ||
            this.groupCommands.has(clean) ||
            this.channelCommands.has(clean)
        );
    }

    public listRegisteredBotCommands(): string[] {
        const names = new Set<string>([
            ...this.dmCommands.keys(),
            ...this.groupCommands.keys(),
            ...this.channelCommands.keys()
        ]);
        return Array.from(names).sort();
    }

    public async handleMessageEvent(event: any, bot: TelegramClient): Promise<void> {
        try {
            const message = event?.message;
            if (!message || message.out) return;

            const rawText = String(message.text || message.message || "").trim();
            const hasMedia = Boolean(message.media);
            if (!rawText && !hasMedia) return;

            const sender = typeof message.getSender === "function" ? await message.getSender().catch(() => null) : null;

            const isPrivateChat = Boolean(
                message.isPrivate ||
                message.peerId?.className === "PeerUser" ||
                message.peerId instanceof Api.PeerUser
            );

            const isChannelPeer =
                message.peerId?.className === "PeerChannel" ||
                message.peerId instanceof Api.PeerChannel;

            const isGroupChat =
                !isPrivateChat &&
                Boolean(
                    message.isGroup ||
                    message.peerId?.className === "PeerChat" ||
                    message.peerId instanceof Api.PeerChat
                );

            const isChannelChat =
                !isPrivateChat &&
                !isGroupChat &&
                Boolean(message.isChannel || isChannelPeer);

            const isGroupOrChannel = !isPrivateChat && (isGroupChat || isChannelChat);

            const senderId = isGroupOrChannel
                ? extractTelegramId(message.senderId) ||
                  extractTelegramId(message.fromId) ||
                  extractTelegramId(sender?.id)
                : extractTelegramId(message.senderId) ||
                  extractTelegramId(message.fromId) ||
                  extractTelegramId(message.peerId) ||
                  extractTelegramId(sender?.id);

            const replyTarget =
                (typeof event.getInputChat === "function" ? await event.getInputChat().catch(() => null) : null) ||
                message.chatId ||
                message.peerId ||
                senderId;

            if (!senderId && !isChannelChat) return;

            const ctx: BotMessageContext = {
                message,
                bot,
                senderId,
                senderFirstName: String(sender?.firstName || "there"),
                senderUsername: sender?.username ? String(sender.username) : undefined,
                isPrivateChat,
                isGroupChat,
                isChannelChat,
                isGroupOrChannel,
                rawText,
                replyTarget
            };

            const slashMatch =
                rawText.match(/^\/([a-zA-Z0-9_]+)(?:@\w+)?(?:\s+(.*))?$/s) ||
                rawText.match(/^[.#](help)(?:@\w+)?(?:\s+(.*))?$/is);

            if (isChannelChat) {
                if (slashMatch) {
                    const cmdName = slashMatch[1].toLowerCase();
                    const argText = (slashMatch[2] || "").trim();
                    const channelHandler = this.channelCommands.get(cmdName) || this.groupCommands.get(cmdName);
                    if (channelHandler) {
                        await channelHandler(ctx, argText);
                    }
                }
                return;
            }

            if (isGroupChat) {
                if (slashMatch) {
                    const cmdName = slashMatch[1].toLowerCase();
                    const argText = (slashMatch[2] || "").trim();
                    const groupHandler = this.groupCommands.get(cmdName);
                    if (groupHandler) {
                        await groupHandler(ctx, argText);
                    }
                }
                return;
            }

            if (slashMatch) {
                const cmdName = slashMatch[1].toLowerCase();
                const argText = (slashMatch[2] || "").trim();

                // Allow active flow interceptors to handle /default or /cancel when a flow is active
                if (cmdName === "default" || cmdName === "cancel") {
                    for (const interceptor of this.interceptors) {
                        const handled = await interceptor(ctx);
                        if (handled) return;
                    }
                    if (cmdName === "default") return;
                }

                const dmHandler = this.dmCommands.get(cmdName);
                if (dmHandler) {
                    if (cmdName !== "default" && cmdName !== "cancel") {
                        await DmFlowCoordinator.clearAll(ctx.senderId);
                    }
                    await dmHandler(ctx, argText);
                    return;
                }
            }

            for (const interceptor of this.interceptors) {
                const handled = await interceptor(ctx);
                if (handled) return;
            }
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            logger.error("bot_events", "message_dispatch_error", { message });
        }
    }

    public async handleCallbackEvent(event: any, bot: TelegramClient, botUsername: string): Promise<void> {
        await ButtonRouter.route(event, bot, botUsername);
    }
}

export const BotEvents = new BotEventDispatcher();
