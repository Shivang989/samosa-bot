import { RedisPool } from "./clients";

const PREFIX = "cache:";

export class RedisCacheService {
    public async getJson<T>(key: string): Promise<T | null> {
        const client = RedisPool.getClient("cache");
        if (!client) return null;

        try {
            const raw = await client.get(`${PREFIX}${key}`);
            if (!raw) return null;
            return JSON.parse(raw) as T;
        } catch {
            return null;
        }
    }

    public async setJson<T>(key: string, value: T, ttlSeconds = 30): Promise<void> {
        const client = RedisPool.getClient("cache");
        if (!client) return;

        try {
            await client.set(`${PREFIX}${key}`, JSON.stringify(value), "EX", Math.max(1, ttlSeconds));
        } catch {}
    }

    public async invalidate(key: string): Promise<void> {
        const client = RedisPool.getClient("cache");
        if (!client) return;

        try {
            await client.del(`${PREFIX}${key}`);
        } catch {}
    }
}

export const redisCache = new RedisCacheService();
