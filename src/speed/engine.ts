import { logger } from "../core/logger";
import {
    CommandRegistry,
    RegisteredCommand,
    SpeedCommandInput,
    SpeedExecutionContext
} from "./dispatch";
import { MicroCache } from "./micro-cache";
import { SpeedStatsSnapshot, SpeedTelemetry } from "./stats";

export interface DispatchOutcome {
    handled: boolean;
    commandName?: string;
    totalMs: number;
    dbMs: number;
    redisMs: number;
    telegramMs: number;
    error?: unknown;
}

export class ResponseSpeedEngine {
    public readonly registry = new CommandRegistry();
    public readonly cache = new MicroCache(500);
    public readonly telemetry = new SpeedTelemetry();

    public registerCommand(definition: RegisteredCommand): void {
        this.registry.register(definition);
    }

    public async execute(input: SpeedCommandInput): Promise<DispatchOutcome> {
        const startNs = input.receivedAtNs || this.telemetry.nowNs();
        const definition = this.registry.resolve(input.command);

        if (!definition) {
            return {
                handled: false,
                totalMs: this.telemetry.elapsedMs(startNs),
                dbMs: 0,
                redisMs: 0,
                telegramMs: 0
            };
        }

        let dbMs = 0;
        let redisMs = 0;
        let telegramMs = 0;

        const ctx: SpeedExecutionContext = {
            input,
            timeDb: async <T>(op: () => Promise<T>): Promise<T> => {
                const t0 = this.telemetry.nowNs();
                try {
                    return await op();
                } finally {
                    dbMs += this.telemetry.elapsedMs(t0);
                }
            },
            timeRedis: async <T>(op: () => Promise<T>): Promise<T> => {
                const t0 = this.telemetry.nowNs();
                try {
                    return await op();
                } finally {
                    redisMs += this.telemetry.elapsedMs(t0);
                }
            },
            timeTelegram: async <T>(op: () => Promise<T>): Promise<T> => {
                const t0 = this.telemetry.nowNs();
                try {
                    return await op();
                } finally {
                    telegramMs += this.telemetry.elapsedMs(t0);
                }
            },
            parallel: async <T extends readonly unknown[]>(
                tasks: { [K in keyof T]: Promise<T[K]> }
            ): Promise<T> => {
                return Promise.all(tasks);
            },
            getCached: <T>(key: string): T | undefined => {
                const hit = this.cache.get<T>(key);
                if (hit !== undefined) {
                    this.telemetry.recordCacheHit();
                } else {
                    this.telemetry.recordCacheMiss();
                }
                return hit;
            },
            setCached: <T>(key: string, value: T, ttlMs = 2000): void => {
                this.cache.set(key, value, ttlMs);
            },
            invalidateCache: (keyOrPrefix: string, isPrefix = false): void => {
                if (isPrefix) {
                    this.cache.invalidatePrefix(keyOrPrefix);
                } else {
                    this.cache.invalidate(keyOrPrefix);
                }
            }
        };

        try {
            this.registry.enforcePermission(definition, input.role);
            await definition.handler(ctx);

            const totalMs = this.telemetry.elapsedMs(startNs);
            this.telemetry.recordCommand({
                command: definition.name,
                totalMs,
                dbMs,
                redisMs,
                telegramMs,
                ok: true
            });

            return {
                handled: true,
                commandName: definition.name,
                totalMs,
                dbMs,
                redisMs,
                telegramMs
            };
        } catch (err: unknown) {
            const totalMs = this.telemetry.elapsedMs(startNs);
            this.telemetry.recordCommand({
                command: definition.name,
                totalMs,
                dbMs,
                redisMs,
                telegramMs,
                ok: false
            });

            const message = err instanceof Error ? err.message : String(err);
            logger.warn("speed_engine", "command_execution_failed", {
                command: definition.name,
                userId: input.userId,
                totalMs: Math.round(totalMs * 100) / 100,
                message
            });

            return {
                handled: true,
                commandName: definition.name,
                totalMs,
                dbMs,
                redisMs,
                telegramMs,
                error: err
            };
        }
    }

    public getMetricsReport(): SpeedStatsSnapshot {
        return this.telemetry.getSnapshot();
    }
}

export const SpeedEngine = new ResponseSpeedEngine();
