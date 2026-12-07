import { TelegramClient } from "telegram";
import { NewMessage } from "telegram/events";
import { redisLocks } from "../../data/redis/locks";
import { SpeedEngine } from "../../speed/engine";
import {
    dispatchUserCommand,
    getIncomingHooks,
    getOutgoingHooks,
    parseUserCommandTrigger
} from "../router/commands";
import { extractTelegramId, SessionIdentity } from "../types";
import { SessionHealthMonitor } from "../../features/login/session-health";

export function attachUserClientEvents(
    client: TelegramClient,
    identity: SessionIdentity
): void {
    client.addEventHandler(async (event: any) => {
        const receivedAtNs = SpeedEngine.telemetry.nowNs();
        const message = event?.message;
        if (!message) return;

        const chatId = extractTelegramId(message.chatId || message.peerId) || "unknown";
        const msgId = String(message.id || "");
        if (msgId) {
            const lockKey = `update:${identity.userId}:${chatId}:${msgId}`;
            const lockRes = await redisLocks.acquireDedupeLock(lockKey, 30);
            if (!lockRes.acquired) {
                return;
            }
        }

        if (message.out) {
            for (const hook of getOutgoingHooks()) {
                void hook(identity.userId, client, message).catch(() => {});
            }

            const rawText = String(message.text || message.message || "").trim();
            if (parseUserCommandTrigger(rawText)) {
                try {
                    const res = await dispatchUserCommand(message, client, identity, receivedAtNs);
                    if (res?.handled) {
                        SessionHealthMonitor.recordOperationSuccess(identity.userId);
                    }
                } catch (err: unknown) {
                    const msg = err instanceof Error ? err.message : String(err);
                    const isAuth = /AUTH_KEY|SESSION_REVOKED|USER_DEACTIVATED/i.test(msg);
                    SessionHealthMonitor.recordOperationFailure(identity.userId, isAuth);
                }
            }
            return;
        }

        const hooks = getIncomingHooks();
        if (hooks.length > 0) {
            await Promise.allSettled(
                hooks.map((hook) => hook(identity.userId, client, message, identity))
            );
        }
    }, new NewMessage({}));
}
