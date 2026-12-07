import { logger } from "../../core/logger";
import { RedisPool } from "./clients";

export interface DedupeLockResult { acquired: boolean; mode: "redis" | "memory_fallback" | "unconfigured"; }
export class RedisLimitAndLockService {
    private localDedupeLocks = new Map<string, number>();
    private lastFallbackWarnAt = 0;
    private acquireLocalFallbackLock(lockName: string, ttlSeconds: number): boolean {
        const now = Date.now();
        for (const [k, exp] of this.localDedupeLocks.entries()) { if (exp <= now) this.localDedupeLocks.delete(k); }
        const cur = this.localDedupeLocks.get(lockName);
        if (cur && cur > now) return false;
        while (this.localDedupeLocks.size >= 5000) { const oldest = this.localDedupeLocks.keys().next().value; if (!oldest) break; this.localDedupeLocks.delete(oldest); }
        this.localDedupeLocks.set(lockName, now + Math.max(1, ttlSeconds) * 1000);
        return true;
    }
    public clearLocalLocksForTests(): void { this.localDedupeLocks.clear(); this.lastFallbackWarnAt = 0; }
    public async acquireDedupeLock(lockName: string, ttlSeconds: number): Promise<DedupeLockResult> {
        if (!RedisPool.isConfigured("limit")) return { acquired: this.acquireLocalFallbackLock(lockName, ttlSeconds), mode: "unconfigured" };
        const client = RedisPool.getClient("limit");
        if (!client) {
            if (Date.now() - this.lastFallbackWarnAt >= 30000) { this.lastFallbackWarnAt = Date.now(); logger.warn("redis_locks", "limit_redis_unavailable_using_memory_dedupe", { reason: "client_not_ready" }); }
            return { acquired: this.acquireLocalFallbackLock(lockName, ttlSeconds), mode: "memory_fallback" };
        }
        try {
            const res = await client.set("lock:" + lockName, "1", "EX", Math.max(1, ttlSeconds), "NX");
            return { acquired: res === "OK", mode: "redis" };
        } catch (err: unknown) {
            if (Date.now() - this.lastFallbackWarnAt >= 30000) { this.lastFallbackWarnAt = Date.now(); logger.warn("redis_locks", "limit_redis_error_using_memory_dedupe", { message: err instanceof Error ? err.message : String(err) }); }
            return { acquired: this.acquireLocalFallbackLock(lockName, ttlSeconds), mode: "memory_fallback" };
        }
    }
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
