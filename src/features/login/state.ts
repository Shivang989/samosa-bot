import crypto from "crypto";
import { CountryCode } from "libphonenumber-js/max";
import { TelegramClient } from "telegram";
import { RedisPool } from "../../data/redis/clients";
import { redisFlow } from "../../data/redis/flow";
import { redisLocks } from "../../data/redis/locks";
import { DmFlowCoordinator } from "../../telegram/bot/flow-coordinator";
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
    initialState: LoginState = "PHONE_INPUT",
    promptMessageId?: number,
    chatId?: string
): ActiveLoginSession {
    const now = Date.now();
    const session: ActiveLoginSession = {
        userId,
        chatId: chatId || userId,
        attemptId: crypto.randomUUID(),
        nonce: crypto.randomBytes(6).toString("hex"),
        state: initialState,
        promptMessageId,
        keypadBuffer: "",
        invalidCodeAttempts: 0,
        createdAt: now,
        lastActiveAt: now
    };
    activeSessions.set(userId, session);
    return session;
}

export async function persistLoginSession(session: ActiveLoginSession): Promise<void> {
    session.lastActiveAt = Date.now();
    activeSessions.set(session.userId, session);
    await DmFlowCoordinator.activate(session.userId, "connect_login");

    // Never persist raw OTP digits in external flow storage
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
        keypadBuffer: "",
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
        existing.keypadBuffer = "";
        if (typeof existing.qrWakeup === "function") {
            try {
                existing.qrWakeup();
            } catch {}
            existing.qrWakeup = undefined;
        }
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
