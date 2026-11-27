interface CacheEntry<T> {
    value: T;
    expiresAt: number;
}

export class MicroCache {
    private store: Map<string, CacheEntry<unknown>> = new Map();
    private readonly maxEntries: number;

    constructor(maxEntries = 500) {
        this.maxEntries = Math.max(50, maxEntries);
    }

    public get<T>(key: string): T | undefined {
        const entry = this.store.get(key);
        if (!entry) {
            return undefined;
        }
        if (Date.now() > entry.expiresAt) {
            this.store.delete(key);
            return undefined;
        }
        return entry.value as T;
    }

    public set<T>(key: string, value: T, ttlMs = 2000): void {
        if (this.store.size >= this.maxEntries && !this.store.has(key)) {
            const oldestKey = this.store.keys().next().value;
            if (oldestKey !== undefined) {
                this.store.delete(oldestKey);
            }
        }
        this.store.set(key, {
            value,
            expiresAt: Date.now() + Math.max(100, ttlMs)
        });
    }

    public invalidate(key: string): void {
        this.store.delete(key);
    }

    public invalidatePrefix(prefix: string): number {
        let removed = 0;
        for (const key of this.store.keys()) {
            if (key.startsWith(prefix)) {
                this.store.delete(key);
                removed++;
            }
        }
        return removed;
    }

    public clear(): void {
        this.store.clear();
    }

    public size(): number {
        return this.store.size;
    }
}
