import crypto from "crypto";
import { RedisPool } from "../../data/redis/clients";
import { formatRemainingTime } from "./errors";

export interface LoginRateLimitConfig {
    minRequestIntervalSeconds: number;
    maxRequestsPerWindow: number;
    windowSeconds: number;
    cooldownSeconds: number;
}

export const DEFAULT_LOGIN_RATE_LIMITS: LoginRateLimitConfig = {
    minRequestIntervalSeconds: 60,
    maxRequestsPerWindow: 3,
    windowSeconds: 900, // 15 minutes
    cooldownSeconds: 900 // 15 minutes
};

export interface RateLimitCheckResult {
    allowed: boolean;
    remainingSeconds?: number;
    reason?: "INTERVAL" | "WINDOW_EXCEEDED" | "TELEGRAM_FLOOD";
}

interface LocalBucket {
    timestamps: number[];
    cooldownUntil: number;
}

const localUserBuckets = new Map<string, LocalBucket>();
const localPhoneBuckets = new Map<string, LocalBucket>();

export function hashNormalizedPhone(e164Phone: string): string {
    return crypto
        .createHash("sha256")
        .update(`samosa:phone:${String(e164Phone || "").trim()}`)
        .digest("hex")
        .slice(0, 32);
}

export function resetLocalRateLimitsForTest(): void {
    localUserBuckets.clear();
    localPhoneBuckets.clear();
}

export class LoginRateLimiter {
    private config: LoginRateLimitConfig;

    constructor(config: Partial<LoginRateLimitConfig> = {}) {
        this.config = { ...DEFAULT_LOGIN_RATE_LIMITS, ...config };
    }

    public getConfig(): LoginRateLimitConfig {
        return { ...this.config };
    }

    public setConfig(partial: Partial<LoginRateLimitConfig>): void {
        this.config = { ...this.config, ...partial };
    }

    public async checkAndConsumeCodeRequest(
        userId: string,
        e164Phone: string,
        nowMs = Date.now()
    ): Promise<RateLimitCheckResult> {
        const phoneHash = hashNormalizedPhone(e164Phone);
        const client = RedisPool.getClient("limit");

        if (client) {
            try {
                const userCooldownKey = `auth_rl:cooldown:u:${userId}`;
                const phoneCooldownKey = `auth_rl:cooldown:p:${phoneHash}`;
                const [uTtl, pTtl] = await Promise.all([
                    client.ttl(userCooldownKey),
                    client.ttl(phoneCooldownKey)
                ]);
                const maxCooldown = Math.max(uTtl, pTtl);
                if (maxCooldown > 0) {
                    return {
                        allowed: false,
                        remainingSeconds: maxCooldown,
                        reason: "TELEGRAM_FLOOD"
                    };
                }

                const intervalKey = `auth_rl:interval:u:${userId}`;
                const intervalTtl = await client.ttl(intervalKey);
                if (intervalTtl > 0) {
                    return {
                        allowed: false,
                        remainingSeconds: intervalTtl,
                        reason: "INTERVAL"
                    };
                }

                const userWinKey = `auth_rl:win:u:${userId}`;
                const phoneWinKey = `auth_rl:win:p:${phoneHash}`;

                const [uCount, pCount] = await Promise.all([
                    client.incr(userWinKey),
                    client.incr(phoneWinKey)
                ]);
                if (uCount === 1) await client.expire(userWinKey, this.config.windowSeconds);
                if (pCount === 1) await client.expire(phoneWinKey, this.config.windowSeconds);

                if (uCount > this.config.maxRequestsPerWindow || pCount > this.config.maxRequestsPerWindow) {
                    await Promise.all([
                        client.set(userCooldownKey, "1", "EX", this.config.cooldownSeconds),
                        client.set(phoneCooldownKey, "1", "EX", this.config.cooldownSeconds)
                    ]);
                    return {
                        allowed: false,
                        remainingSeconds: this.config.cooldownSeconds,
                        reason: "WINDOW_EXCEEDED"
                    };
                }

                await client.set(intervalKey, "1", "EX", this.config.minRequestIntervalSeconds);
                return { allowed: true };
            } catch {
                // Fall back to local memory limiter if Redis throws transiently
            }
        }

        // In-process fallback limiter (preserves identical protection in single-node or unconfigured Redis)
        const uBucket = localUserBuckets.get(userId) || { timestamps: [], cooldownUntil: 0 };
        const pBucket = localPhoneBuckets.get(phoneHash) || { timestamps: [], cooldownUntil: 0 };

        const activeCooldownUntil = Math.max(uBucket.cooldownUntil, pBucket.cooldownUntil);
        if (activeCooldownUntil > nowMs) {
            return {
                allowed: false,
                remainingSeconds: Math.ceil((activeCooldownUntil - nowMs) / 1000),
                reason: "WINDOW_EXCEEDED"
            };
        }

        const windowStart = nowMs - this.config.windowSeconds * 1000;
        uBucket.timestamps = uBucket.timestamps.filter((t) => t > windowStart);
        pBucket.timestamps = pBucket.timestamps.filter((t) => t > windowStart);

        const lastUserTs = uBucket.timestamps[uBucket.timestamps.length - 1] || 0;
        const intervalMs = this.config.minRequestIntervalSeconds * 1000;
        if (lastUserTs > 0 && nowMs - lastUserTs < intervalMs) {
            return {
                allowed: false,
                remainingSeconds: Math.ceil((lastUserTs + intervalMs - nowMs) / 1000),
                reason: "INTERVAL"
            };
        }

        if (
            uBucket.timestamps.length >= this.config.maxRequestsPerWindow ||
            pBucket.timestamps.length >= this.config.maxRequestsPerWindow
        ) {
            const cooldownUntil = nowMs + this.config.cooldownSeconds * 1000;
            uBucket.cooldownUntil = cooldownUntil;
            pBucket.cooldownUntil = cooldownUntil;
            localUserBuckets.set(userId, uBucket);
            localPhoneBuckets.set(phoneHash, pBucket);
            return {
                allowed: false,
                remainingSeconds: this.config.cooldownSeconds,
                reason: "WINDOW_EXCEEDED"
            };
        }

        uBucket.timestamps.push(nowMs);
        pBucket.timestamps.push(nowMs);
        localUserBuckets.set(userId, uBucket);
        localPhoneBuckets.set(phoneHash, pBucket);
        return { allowed: true };
    }

    public async applyExternalFloodCooldown(
        userId: string,
        e164Phone: string | undefined,
        telegramWaitSeconds: number | undefined,
        nowMs = Date.now()
    ): Promise<number> {
        const effectiveSeconds = Math.max(
            this.config.cooldownSeconds,
            typeof telegramWaitSeconds === "number" && telegramWaitSeconds > 0
                ? Math.ceil(telegramWaitSeconds)
                : 0
        );
        const phoneHash = e164Phone ? hashNormalizedPhone(e164Phone) : undefined;
        const client = RedisPool.getClient("limit");

        if (client) {
            try {
                const ops: Promise<any>[] = [
                    client.set(`auth_rl:cooldown:u:${userId}`, "1", "EX", effectiveSeconds)
                ];
                if (phoneHash) {
                    ops.push(client.set(`auth_rl:cooldown:p:${phoneHash}`, "1", "EX", effectiveSeconds));
                }
                await Promise.all(ops);
                return effectiveSeconds;
            } catch {}
        }

        const cooldownUntil = nowMs + effectiveSeconds * 1000;
        const uBucket = localUserBuckets.get(userId) || { timestamps: [], cooldownUntil: 0 };
        uBucket.cooldownUntil = Math.max(uBucket.cooldownUntil, cooldownUntil);
        localUserBuckets.set(userId, uBucket);

        if (phoneHash) {
            const pBucket = localPhoneBuckets.get(phoneHash) || { timestamps: [], cooldownUntil: 0 };
            pBucket.cooldownUntil = Math.max(pBucket.cooldownUntil, cooldownUntil);
            localPhoneBuckets.set(phoneHash, pBucket);
        }

        return effectiveSeconds;
    }
}

export const loginRateLimiter = new LoginRateLimiter();

export function buildRateLimitCooldownMessage(remainingSeconds: number): string {
    const formatted = formatRemainingTime(remainingSeconds);
    return [
        "⏳ **LOGIN TEMPORARILY PAUSED**",
        "━━━━━━━━━━━━━━━━━━━━━━",
        "Too many login attempts were detected.",
        "",
        `For account security and Telegram rate-limit protection, please try again after **${formatted}**.`
    ].join("\n");
}
