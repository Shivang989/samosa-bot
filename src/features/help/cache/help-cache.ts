import { RedisPool } from "../../../data/redis/clients";
import { MicroCache } from "../../../speed/micro-cache";

const VERSION_REDIS_KEY = "help:published_version";
const DEFAULT_TTL_SECONDS = 300;

export class HelpCacheService {
    private localCache = new MicroCache(400);
    private localVersion = 1;

    public async getPublishedVersion(): Promise<number> {
        const redis = RedisPool.getClient("cache");
        if (redis) {
            try {
                const raw = await redis.get(VERSION_REDIS_KEY);
                if (raw) {
                    const parsed = Number(raw);
                    if (Number.isInteger(parsed) && parsed > 0) {
                        this.localVersion = parsed;
                        return parsed;
                    }
                }
            } catch {}
        }
        return this.localVersion;
    }

    public async bumpPublishedVersion(): Promise<number> {
        this.localCache.clear();
        const redis = RedisPool.getClient("cache");
        if (redis) {
            try {
                const next = await redis.incr(VERSION_REDIS_KEY);
                this.localVersion = next;
                return next;
            } catch {}
        }
        this.localVersion += 1;
        return this.localVersion;
    }

    public async getOrLoad<T>(
        subKey: string,
        loader: () => Promise<T>,
        ttlSeconds = DEFAULT_TTL_SECONDS
    ): Promise<T> {
        const version = await this.getPublishedVersion();
        const fullKey = `help:v${version}:${subKey}`;

        const l1Hit = this.localCache.get<T>(fullKey);
        if (l1Hit !== undefined) {
            return l1Hit;
        }

        const redis = RedisPool.getClient("cache");
        if (redis) {
            try {
                const raw = await redis.get(fullKey);
                if (raw) {
                    const parsed = JSON.parse(raw) as T;
                    this.localCache.set(fullKey, parsed, Math.min(ttlSeconds * 1000, 30_000));
                    return parsed;
                }
            } catch {}
        }

        const fresh = await loader();
        this.localCache.set(fullKey, fresh, Math.min(ttlSeconds * 1000, 30_000));

        if (redis) {
            try {
                await redis.set(fullKey, JSON.stringify(fresh), "EX", ttlSeconds);
            } catch {}
        }

        return fresh;
    }

    public clearLocalForTests(): void {
        this.localCache.clear();
        this.localVersion = 1;
    }
}

export const HelpCache = new HelpCacheService();
