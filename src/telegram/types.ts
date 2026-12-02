import { TelegramClient } from "telegram";
import { RequiredRole } from "../speed/dispatch";

export interface SessionIdentity {
    userId: string;
    firstName: string;
    username?: string;
    role: RequiredRole;
    connectedAt: Date;
}

export interface UserCommandPayload {
    message: any;
    client: TelegramClient;
    identity: SessionIdentity;
}

export type OutgoingMessageHook = (
    userId: string,
    client: TelegramClient,
    message: any
) => Promise<void>;

export type IncomingMessageHook = (
    userId: string,
    client: TelegramClient,
    message: any,
    identity: SessionIdentity
) => Promise<void>;

export interface BotMessageContext {
    message: any;
    bot: TelegramClient;
    senderId: string;
    senderFirstName: string;
    senderUsername?: string;
    isPrivateChat: boolean;
    isGroupChat?: boolean;
    isChannelChat?: boolean;
    isGroupOrChannel: boolean;
    rawText: string;
    replyTarget: any;
}

export type BotInputInterceptor = (ctx: BotMessageContext) => Promise<boolean>;
export type BotSlashHandler = (ctx: BotMessageContext, argText: string) => Promise<void>;

export interface ButtonCallbackContext {
    event: any;
    bot: TelegramClient;
    botUsername: string;
    data: string;
    userId: string;
    firstName: string;
    username?: string;
    role: RequiredRole;
}

export type ButtonCallbackHandler = (ctx: ButtonCallbackContext) => Promise<void>;

export function extractTelegramId(raw: unknown): string {
    if (raw === null || raw === undefined) return "";
    if (typeof raw === "string" || typeof raw === "number" || typeof raw === "bigint") {
        return String(raw).trim();
    }
    if (typeof raw === "object") {
        const obj = raw as Record<string, unknown>;
        if (obj.userId !== undefined) return extractTelegramId(obj.userId);
        if (obj.channelId !== undefined) return extractTelegramId(obj.channelId);
        if (obj.chatId !== undefined) return extractTelegramId(obj.chatId);
        if (typeof obj.toString === "function") {
            const str = obj.toString();
            if (str && str !== "[object Object]") return str.trim();
        }
    }
    return "";
}
