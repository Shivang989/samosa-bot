import Redis from "ioredis";
import { ENV } from "../../config/env";
import { DependencyHealth } from "../../core/common-types";
import { logger } from "../../core/logger";

export type RedisPurpose = "cache" | "limit" | "queue" | "flow";

interface RedisEndpointMeta {
    purpose: RedisPurpose;
    healthName: string;
    url: string;
    commandTimeoutMs: number;
}

class RedisClusterManager {
    private clients: Map<RedisPurpose, Redis> = new Map();

    private getEndpoints(): RedisEndpointMeta[] {
        return [
            { purpose: "cache", healthName: "redis_cache", url: ENV.REDIS_CACHE_URL, commandTimeoutMs: 1500 },
            { purpose: "limit", healthName: "redis_limit", url: ENV.REDIS_LIMIT_URL, commandTimeoutMs: 1500 },
            { purpose: "queue", healthName: "redis_queue", url: ENV.REDIS_QUEUE_URL, commandTimeoutMs: 2000 },
            { purpose: "flow", healthName: "redis_flow", url: ENV.REDIS_FLOW_URL, commandTimeoutMs: 1500 }
        ];
    }

    public async connectConfigured(): Promise<void> {
        for (const ep of this.getEndpoints()) {
            if (!ep.url) continue;
            if (this.clients.has(ep.purpose)) continue;

            const client = new Redis(ep.url, {
                lazyConnect: true,
                connectTimeout: 3_000,
                commandTimeout: ep.commandTimeoutMs,
                maxRetriesPerRequest: 2,
                enableReadyCheck: true,
                retryStrategy(times: number) {
                    if (times > 5) return null;
                    return Math.min(times * 500, 3000);
                }
            });

            client.on("error", (err: Error) => {
                logger.warn("redis", "client_error", { purpose: ep.purpose, message: err.message });
            });

            try {
                await client.connect();
                await client.ping();
                this.clients.set(ep.purpose, client);
                logger.info("redis", "client_connected", { purpose: ep.purpose });
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err);
                logger.warn("redis", "client_connect_failed", { purpose: ep.purpose, message });
                client.disconnect();
            }
        }
    }

    public getClient(purpose: RedisPurpose): Redis | null {
        const client = this.clients.get(purpose);
        if (!client || client.status !== "ready") {
            return null;
        }
        return client;
    }

    public isConfigured(purpose: RedisPurpose): boolean {
        const ep = this.getEndpoints().find((e) => e.purpose === purpose);
        return Boolean(ep?.url);
    }

    public async probeHealth(): Promise<DependencyHealth[]> {
        const results: DependencyHealth[] = [];

        for (const ep of this.getEndpoints()) {
            if (!ep.url) {
                results.push({ name: ep.healthName, state: "UNCONFIGURED", required: false });
                continue;
            }

            const client = this.clients.get(ep.purpose);
            if (!client) {
                results.push({ name: ep.healthName, state: "DEGRADED", required: false });
                continue;
            }

            const start = Date.now();
            try {
                await client.ping();
                results.push({
                    name: ep.healthName,
                    state: "HEALTHY",
                    required: false,
                    latencyMs: Date.now() - start
                });
            } catch {
                results.push({ name: ep.healthName, state: "DEGRADED", required: false });
            }
        }

        return results;
    }

    public async closeAll(): Promise<void> {
        for (const [purpose, client] of this.clients.entries()) {
            try {
                await client.quit();
            } catch {
                client.disconnect();
            }
            this.clients.delete(purpose);
            logger.info("redis", "client_closed", { purpose });
        }
    }
}

export const RedisPool = new RedisClusterManager();

