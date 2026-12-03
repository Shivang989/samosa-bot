import crypto from "crypto";
import { CountryCode } from "libphonenumber-js/max";
import { TelegramClient } from "telegram";
import { RedisPool } from "../../data/redis/clients";
import { redisFlow } from "../../data/redis/flow";
import { redisLocks } from "../../data/redis/locks";
import { OtpDeliveryDetails } from "./code-delivery";

export type LoginState =
    | "IDLE"
    | "COUNTRY_SELECTION"
    | "PHONE_INPUT"
    | "PHONE_REVIEW"
    | "REQUESTING_CODE"
    | "AWAITING_CODE"
    | "AWAITING_2FA"
    | "QR_LOGIN"
    | "SUCCESS"
    | "CANCELLED"
    | "EXPIRED"
    | "INVALID_NUMBER"
    | "AUTHENTICATION_FAILED"
    | "RATE_LIMITED";

export interface ActiveLoginSession {
    userId: string;
    attemptId: string;
    nonce: string;
    state: LoginState;
    clientInstance?: TelegramClient;
    promptMessageId?: number;
    countryIso?: CountryCode;
    countrySearchQuery?: string;
    countryPage?: number;
    pendingDigits?: string;
    e164Phone?: string;
    maskedPhone?: string;
    phoneCodeHash?: string;
    delivery?: OtpDeliveryDetails;
    keypadBuffer: string;
    resendAvailableAt?: number;
    qrCancelled?: boolean;
    isProcessing?: boolean;
    createdAt: number;
    lastActiveAt: number;
}

interface PersistedLoginStatePayload {
    userId: string;
    attemptId: string;
    nonce: string;
    state: LoginState;
    promptMessageId?: number;
    countryIso?: CountryCode;
    countrySearchQuery?: string;
    countryPage?: number;
    pendingDigits?: string;
    e164Phone?: string;
    maskedPhone?: string;
    phoneCodeHash?: string;
    delivery?: OtpDeliveryDetails;
    keypadBuffer: string;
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

export function createFreshLoginSession(
    userId: string,
    initialState: LoginState = "PHONE_INPUT",
    promptMessageId?: number
): ActiveLoginSession {
    const now = Date.now();
    const session: ActiveLoginSession = {
        userId,
        attemptId: crypto.randomUUID(),
        nonce: crypto.randomBytes(6).toString("hex"),
        state: initialState,
        promptMessageId,
        keypadBuffer: "",
        createdAt: now,
        lastActiveAt: now
    };
    activeSessions.set(userId, session);
    return session;
}

export async function persistLoginSession(session: ActiveLoginSession): Promise<void> {
    session.lastActiveAt = Date.now();
    activeSessions.set(session.userId, session);

    const payload: PersistedLoginStatePayload = {
        userId: session.userId,
        attemptId: session.attemptId,
        nonce: session.nonce,
        state: session.state,
        promptMessageId: session.promptMessageId,
        countryIso: session.countryIso,
        countrySearchQuery: session.countrySearchQuery,
        countryPage: session.countryPage,
        pendingDigits: session.pendingDigits,
        e164Phone: session.e164Phone,
        maskedPhone: session.maskedPhone,
        phoneCodeHash: session.phoneCodeHash,
        delivery: session.delivery,
        keypadBuffer: session.keypadBuffer,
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

    const restored: ActiveLoginSession = {
        ...persisted,
        keypadBuffer: persisted.keypadBuffer || "",
        isProcessing: false
    };
    activeSessions.set(userId, restored);
    return restored;
}

export async function terminateLoginSession(
    userId: string,
    terminalState: LoginState = "CANCELLED"
): Promise<void> {
    const existing = activeSessions.get(userId);
    if (existing) {
        existing.state = terminalState;
        existing.qrCancelled = true;
        if (existing.clientInstance) {
            await existing.clientInstance.disconnect().catch(() => {});
            existing.clientInstance = undefined;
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
