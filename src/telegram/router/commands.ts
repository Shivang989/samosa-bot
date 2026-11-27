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
    const rawText = String(message?.text || message?.message || "").trim();
    if (!rawText.startsWith(".")) {
        return null;
    }

    const args = rawText.split(/\s+/);
    const command = args[0].toLowerCase();
    const chatId = extractTelegramId(message?.chatId || message?.peerId) || identity.userId;

    const payload: UserCommandPayload = {
        message,
        client,
        identity
    };

    const outcome = await SpeedEngine.execute({
        command,
        args,
        rawText,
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
