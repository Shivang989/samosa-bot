import { TelegramClient } from "telegram";
import { toSafeUserMessage } from "../../core/errors";
import { DispatchOutcome, SpeedEngine } from "../../speed/engine";
import {
    extractTelegramId,
    IncomingMessageHook,
    OutgoingMessageHook,
    SessionIdentity,
    UserCommandPayload
} from "../types";

const outgoingHooks: OutgoingMessageHook[] = [];
const incomingHooks: IncomingMessageHook[] = [];

const USER_COMMAND_PREFIX_REGEX = /^[.#]([a-zA-Z][a-zA-Z0-9_]*)(?=\s|$)/;

export interface ParsedUserCommand {
    prefix: "." | "#";
    canonicalCommand: string;
    normalizedArgs: string[];
    normalizedRawText: string;
}

export function parseUserCommandTrigger(rawText: string): ParsedUserCommand | null {
    const trimmed = String(rawText || "").trim();
    const match = trimmed.match(USER_COMMAND_PREFIX_REGEX);
    if (!match) {
        return null;
    }

    const prefix = trimmed[0] as "." | "#";
    const canonicalCommand = `.${match[1].toLowerCase()}`;
    const args = trimmed.split(/\s+/);
    const normalizedArgs = [canonicalCommand, ...args.slice(1)];
    const normalizedRawText = `${canonicalCommand}${trimmed.slice(match[0].length)}`;

    return {
        prefix,
        canonicalCommand,
        normalizedArgs,
        normalizedRawText
    };
}

export function registerOutgoingHook(hook: OutgoingMessageHook): void {
    outgoingHooks.push(hook);
}

export function registerIncomingHook(hook: IncomingMessageHook): void {
    incomingHooks.push(hook);
}

export function getIncomingHooks(): readonly IncomingMessageHook[] {
    return incomingHooks;
}

export function getOutgoingHooks(): readonly OutgoingMessageHook[] {
    return outgoingHooks;
}

export async function dispatchUserCommand(
    message: any,
    client: TelegramClient,
    identity: SessionIdentity,
    receivedAtNs: bigint
): Promise<DispatchOutcome | null> {
    const parsed = parseUserCommandTrigger(String(message?.text || message?.message || ""));
    if (!parsed) {
        return null;
    }

    const chatId = extractTelegramId(message?.chatId || message?.peerId) || identity.userId;

    const payload: UserCommandPayload = {
        message,
        client,
        identity
    };

    const outcome = await SpeedEngine.execute({
        command: parsed.canonicalCommand,
        args: parsed.normalizedArgs,
        rawText: parsed.normalizedRawText,
        userId: identity.userId,
        chatId,
        role: identity.role,
        receivedAtNs,
        payload
    });

    if (outcome.handled && outcome.error) {
        const safeText = `❌ ${toSafeUserMessage(outcome.error)}`;
        try {
            if (typeof message.edit === "function") {
                await message.edit({ text: safeText });
            } else if (message.peerId) {
                await client.sendMessage(message.peerId, { message: safeText });
            }
        } catch {}
    }

    return outcome;
}
