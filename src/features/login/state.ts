import crypto from "crypto";
import { CountryCode } from "libphonenumber-js/max";
import { TelegramClient } from "telegram";
import { logger } from "../../core/logger";
import { RedisPool } from "../../data/redis/clients";
import { redisFlow } from "../../data/redis/flow";
import { redisLocks } from "../../data/redis/locks";
import { DmFlowCoordinator } from "../../telegram/bot/flow-coordinator";
import { OtpDeliveryDetails } from "./code-delivery";

export type LoginState =
    | "IDLE"
    | "WAITING_FOR_PHONE"
    | "COUNTRY_SELECTION"
    | "SENDING_CODE"
    | "WAITING_FOR_CODE"
    | "VERIFYING_CODE"
    | "WAITING_FOR_2FA"
    | "CONNECTED"
    | "QR_LOGIN"
    | "CANCELLED"
    | "EXPIRED"
    | "AUTHENTICATION_FAILED"
    | "RATE_LIMITED";

const ALLOWED_TRANSITIONS: Record<LoginState, ReadonlySet<LoginState>> = {
    IDLE: new Set(["WAITING_FOR_PHONE", "QR_LOGIN", "CANCELLED"]),
    WAITING_FOR_PHONE: new Set([
        "WAITING_FOR_PHONE",
        "COUNTRY_SELECTION",
        "SENDING_CODE",
        "QR_LOGIN",
        "CANCELLED",
        "EXPIRED"
    ]),
    COUNTRY_SELECTION: new Set([
        "COUNTRY_SELECTION",
        "WAITING_FOR_PHONE",
        "SENDING_CODE",
        "CANCELLED",
        "EXPIRED"
    ]),
    SENDING_CODE: new Set([
        "WAITING_FOR_CODE",
        "CONNECTED",
        "WAITING_FOR_PHONE",
        "COUNTRY_SELECTION",
        "RATE_LIMITED",
        "AUTHENTICATION_FAILED",
        "CANCELLED",
        "EXPIRED"
    ]),
    WAITING_FOR_CODE: new Set([
        "WAITING_FOR_CODE",
        "VERIFYING_CODE",
        "SENDING_CODE",
        "WAITING_FOR_PHONE",
        "RATE_LIMITED",
        "AUTHENTICATION_FAILED",
        "CANCELLED",
        "EXPIRED"
    ]),
    VERIFYING_CODE: new Set([
        "CONNECTED",
        "WAITING_FOR_2FA",
        "WAITING_FOR_CODE",
        "SENDING_CODE",
        "RATE_LIMITED",
        "AUTHENTICATION_FAILED",
        "CANCELLED",
        "EXPIRED"
    ]),
    WAITING_FOR_2FA: new Set([
        "WAITING_FOR_2FA",
        "CONNECTED",
        "RATE_LIMITED",
        "AUTHENTICATION_FAILED",
        "CANCELLED",
        "EXPIRED"
    ]),
    QR_LOGIN: new Set([
        "QR_LOGIN",
        "WAITING_FOR_2FA",
        "CONNECTED",
        "WAITING_FOR_PHONE",
        "AUTHENTICATION_FAILED",
        "CANCELLED",
        "EXPIRED"
    ]),
    CONNECTED: new Set(["IDLE", "CANCELLED"]),
    CANCELLED: new Set(["IDLE"]),
    EXPIRED: new Set(["IDLE"]),
    AUTHENTICATION_FAILED: new Set(["IDLE", "WAITING_FOR_PHONE"]),
    RATE_LIMITED: new Set(["IDLE"])
};

export interface ActiveLoginSession {
    userId: string;
    chatId?: string;
    attemptId: string;
    nonce: string;
    state: LoginState;
    clientInstance?: TelegramClient;
    promptMessageId?: number;
    qrMessageId?: number;
    countryIso?: CountryCode;
    detectedCountryIso?: CountryCode;
    countrySearchQuery?: string;
    countryPage?: number;
    pendingDigits?: string;
    hadInternationalPrefix?: boolean;
    e164Phone?: string;
    maskedPhone?: string;
    phoneCodeHash?: string;
    delivery?: OtpDeliveryDetails;
    keypadBuffer: string;
    invalidCodeAttempts?: number;
    resendAvailableAt?: number;
    cancelled?: boolean;
    qrCancelled?: boolean;
    qrWakeup?: () => void;
    isProcessing?: boolean;
    createdAt: number;
    lastActiveAt: number;
}

interface PersistedLoginStatePayload {
    userId: string;
    chatId?: string;
    attemptId: string;
    nonce: string;
    state: LoginState;
    promptMessageId?: number;
    qrMessageId?: number;
    countryIso?: CountryCode;
    detectedCountryIso?: CountryCode;
    countrySearchQuery?: string;
    countryPage?: number;
    pendingDigits?: string;
    hadInternationalPrefix?: boolean;
    e164Phone?: string;
    maskedPhone?: string;
    phoneCodeHash?: string;
    delivery?: OtpDeliveryDetails;
    invalidCodeAttempts?: number;
    resendAvailableAt?: number;
    createdAt: number;
    lastActiveAt: number;
}

export const LOGIN_STATE_TTL_SECONDS = 600;

const activeSessions = new Map<string, ActiveLoginSession>();
const localMutexes = new Set<string>();

function redisKey(userId: string): string {
    return `login:${userId}`;
}

export function transitionLoginState(
    session: ActiveLoginSession,
    nextState: LoginState,
    reason?: string
): void {
    const prev = session.state;
    if (prev !== nextState && !ALLOWED_TRANSITIONS[prev]?.has(nextState)) {
        throw new Error(`INVALID_LOGIN_STATE_TRANSITION: ${prev} -> ${nextState}`);
    }
    session.state = nextState;
    session.lastActiveAt = Date.now();
    logger.info("login_state", "state_transition", {
        userId: session.userId,
        attemptId: session.attemptId,
        from: prev,
        to: nextState,
        reason: reason || "step"
    });
}

export function isLoginSessionActive(session: ActiveLoginSession): boolean {
    if (session.cancelled) return false;
    const current = activeSessions.get(session.userId);
    return Boolean(current && current.attemptId === session.attemptId && !current.cancelled);
}

export function initLoginFlowCoordinator(): void {
    DmFlowCoordinator.register("connect_login", async (userId) => {
        if (userId) {
            await terminateLoginSession(userId, "CANCELLED");
        } else {
            for (const uid of Array.from(activeSessions.keys())) {
                await terminateLoginSession(uid, "CANCELLED");
            }
        }
    });
}

export function createFreshLoginSession(
    userId: string,
    initialState: LoginState = "WAITING_FOR_PHONE",
    promptMessageId?: number,
    chatId?: string
): ActiveLoginSession {
    const now = Date.now();
    const session: ActiveLoginSession = {
        userId,
        chatId: chatId || userId,
        attemptId: crypto.randomUUID(),
        nonce: crypto.randomBytes(6).toString("hex"),
        state: "IDLE",
        promptMessageId,
        keypadBuffer: "",
        invalidCodeAttempts: 0,
        cancelled: false,
        createdAt: now,
        lastActiveAt: now
    };
    transitionLoginState(session, initialState, "session_created");
    activeSessions.set(userId, session);
    return session;
}

export async function persistLoginSession(session: ActiveLoginSession): Promise<void> {
    if (session.cancelled) return;
    session.lastActiveAt = Date.now();
    activeSessions.set(session.userId, session);
    await DmFlowCoordinator.activate(session.userId, "connect_login");

    // Never persist raw OTP digits, passwords, or secrets in external flow storage
    const payload: PersistedLoginStatePayload = {
        userId: session.userId,
        chatId: session.chatId,
        attemptId: session.attemptId,
        nonce: session.nonce,
        state: session.state,
        promptMessageId: session.promptMessageId,
        qrMessageId: session.qrMessageId,
        countryIso: session.countryIso,
        detectedCountryIso: session.detectedCountryIso,
        countrySearchQuery: session.countrySearchQuery,
        countryPage: session.countryPage,
        pendingDigits: session.pendingDigits,
        hadInternationalPrefix: session.hadInternationalPrefix,
        e164Phone: session.e164Phone,
        maskedPhone: session.maskedPhone,
        phoneCodeHash: session.phoneCodeHash,
        delivery: session.delivery,
        invalidCodeAttempts: session.invalidCodeAttempts,
        resendAvailableAt: session.resendAvailableAt,
        createdAt: session.createdAt,
        lastActiveAt: session.lastActiveAt
    };

    await redisFlow.setFlowState(redisKey(session.userId), payload, LOGIN_STATE_TTL_SECONDS);
}

export async function loadLoginSession(userId: string): Promise<ActiveLoginSession | undefined> {
    const now = Date.now();
    const inMem = activeSessions.get(userId);
    if (inMem) {
        if (inMem.cancelled) {
            activeSessions.delete(userId);
            return undefined;
        }
        if (now - inMem.lastActiveAt > LOGIN_STATE_TTL_SECONDS * 1000) {
            await terminateLoginSession(userId, "EXPIRED");
            return undefined;
        }
        return inMem;
    }

    const persisted = await redisFlow.getFlowState<PersistedLoginStatePayload>(redisKey(userId));
    if (!persisted) {
        return undefined;
    }

    if (now - persisted.lastActiveAt > LOGIN_STATE_TTL_SECONDS * 1000) {
        await redisFlow.clearFlowState(redisKey(userId));
        return undefined;
    }

    // If process restarted mid-SENDING_CODE or mid-VERIFYING_CODE, recover safely to prior interactive step
    let recoveredState: LoginState = persisted.state;
    if (recoveredState === "SENDING_CODE") {
        recoveredState = persisted.e164Phone || persisted.pendingDigits ? "COUNTRY_SELECTION" : "WAITING_FOR_PHONE";
    } else if (recoveredState === "VERIFYING_CODE") {
        recoveredState = "WAITING_FOR_CODE";
    }

    const restored: ActiveLoginSession = {
        ...persisted,
        state: recoveredState,
        keypadBuffer: "",
        cancelled: false,
        isProcessing: false
    };
    activeSessions.set(userId, restored);
    logger.info("login_state", "session_restored", {
        userId: restored.userId,
        attemptId: restored.attemptId,
        state: restored.state
    });
    return restored;
}

export async function terminateLoginSession(
    userId: string,
    terminalState: LoginState = "CANCELLED"
): Promise<void> {
    const existing = activeSessions.get(userId);
    if (existing) {
        logger.info("login_state", "session_terminated", {
            userId: existing.userId,
            attemptId: existing.attemptId,
            from: existing.state,
            terminalState
        });
        existing.state = terminalState;
        existing.cancelled = true;
        existing.qrCancelled = true;
        existing.keypadBuffer = "";
        existing.pendingDigits = undefined;
        existing.e164Phone = undefined;
        existing.phoneCodeHash = undefined;
        if (typeof existing.qrWakeup === "function") {
            try {
                existing.qrWakeup();
            } catch (wakeErr: unknown) {
                logger.warn("login_state", "qr_wakeup_error", {
                    userId,
                    message: wakeErr instanceof Error ? wakeErr.message : String(wakeErr)
                });
            }
            existing.qrWakeup = undefined;
        }
        if (existing.clientInstance) {
            const client = existing.clientInstance;
            existing.clientInstance = undefined;
            await client.disconnect().catch((discErr: unknown) => {
                logger.warn("login_state", "client_disconnect_error", {
                    userId,
                    message: discErr instanceof Error ? discErr.message : String(discErr)
                });
            });
        }
    }
    activeSessions.delete(userId);
    await redisFlow.clearFlowState(redisKey(userId));
}

export function getActiveLoginStateForTest(userId: string): ActiveLoginSession | undefined {
    return activeSessions.get(userId);
}

export function dropInMemoryLoginStateForTest(userId: string): void {
    activeSessions.delete(userId);
}

export async function acquireLoginMutex(lockName: string, ttlSeconds = 15): Promise<boolean> {
    if (localMutexes.has(lockName)) {
        return false;
    }
    localMutexes.add(lockName);
    if (RedisPool.getClient("limit")) {
        const ok = await redisLocks.acquireLock(lockName, ttlSeconds);
        if (!ok) {
            localMutexes.delete(lockName);
            return false;
        }
    }
    return true;
}

export async function releaseLoginMutex(lockName: string): Promise<void> {
    localMutexes.delete(lockName);
    if (RedisPool.getClient("limit")) {
        await redisLocks.releaseLock(lockName);
    }
}

setInterval(() => {
    const now = Date.now();
    for (const [uid, st] of activeSessions.entries()) {
        if (now - st.lastActiveAt > LOGIN_STATE_TTL_SECONDS * 1000) {
            void terminateLoginSession(uid, "EXPIRED");
        }
    }
}, 60_000).unref();
