import { RedisPool } from "./clients";

export class RedisLimitAndLockService {
    /**
     * Acquires an atomic short-lived lock (used for update deduplication & sticker cooldowns).
     * If Redis is configured for limits but unreachable, fails closed (returns false) for safety.
     */
    public async acquireLock(lockName: string, ttlSeconds: number): Promise<boolean> {
        const client = RedisPool.getClient("limit");
        if (!client) {
            return !RedisPool.isConfigured("limit");
        }

        try {
            const res = await client.set(`lock:${lockName}`, "1", "EX", Math.max(1, ttlSeconds), "NX");
            return res === "OK";
        } catch {
            return false;
        }
    }

    public async releaseLock(lockName: string): Promise<void> {
        const client = RedisPool.getClient("limit");
        if (!client) return;

        try {
            await client.del(`lock:${lockName}`);
        } catch {}
    }

    /**
     * Checks fixed-window rate limits. Fails closed if limit Redis is configured but unavailable.
     */
    public async checkRateLimit(bucketKey: string, maxRequests: number, windowSeconds: number): Promise<boolean> {
        const client = RedisPool.getClient("limit");
        if (!client) {
            return !RedisPool.isConfigured("limit");
        }

        const key = `limit:${bucketKey}`;
        try {
            const count = await client.incr(key);
            if (count === 1) {
                await client.expire(key, Math.max(1, windowSeconds));
            }
            return count <= maxRequests;
        } catch {
            return false;
        }
    }
}

export const redisLocks = new RedisLimitAndLockService();
