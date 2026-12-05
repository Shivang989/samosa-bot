import bigInt from "big-integer";
import crypto from "crypto";
import { performance } from "perf_hooks";
import { Api, TelegramClient } from "telegram";
import { UserAccounts } from "../../telegram/user/accounts";

export interface LatencyMeasurement {
    pingMs: number;
    measuredAt: number;
}

export interface LatencyMonitorConfig {
    cacheTtlMs: number;
    probeTimeoutMs: number;
    maxHistorySamples: number;
}

export const DEFAULT_LATENCY_CONFIG: LatencyMonitorConfig = {
    cacheTtlMs: 30_000,
    probeTimeoutMs: 4_000,
    maxHistorySamples: 6
};

interface UserLatencyEntry {
    latest?: LatencyMeasurement;
    history: LatencyMeasurement[];
    inFlight?: Promise<LatencyMeasurement | null>;
}

function invokeWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("PING_PROBE_TIMEOUT")), timeoutMs);
        timer.unref?.();
        promise.then(
            (val) => {
                clearTimeout(timer);
                resolve(val);
            },
            (err) => {
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

export class SessionLatencyService {
    private entries = new Map<string, UserLatencyEntry>();
    private config: LatencyMonitorConfig;

    constructor(config: Partial<LatencyMonitorConfig> = {}) {
        this.config = { ...DEFAULT_LATENCY_CONFIG, ...config };
    }

    public getConfig(): LatencyMonitorConfig {
        return { ...this.config };
    }

    public setConfig(patch: Partial<LatencyMonitorConfig>): void {
        this.config = { ...this.config, ...patch };
    }

    public recordSample(userId: string, pingMs: number, measuredAt = Date.now()): LatencyMeasurement {
        const cleanId = String(userId || "").trim();
        const normalizedMs = Math.max(1, Math.round(pingMs));
        const sample: LatencyMeasurement = { pingMs: normalizedMs, measuredAt };

        const entry = this.entries.get(cleanId) || { history: [] };
        entry.latest = sample;
        entry.history.push(sample);
        if (entry.history.length > this.config.maxHistorySamples) {
            entry.history.splice(0, entry.history.length - this.config.maxHistorySamples);
        }
        this.entries.set(cleanId, entry);
        return sample;
    }

    public getCachedLatency(userId: string, nowMs = Date.now()): LatencyMeasurement | null {
        const cleanId = String(userId || "").trim();
        const entry = this.entries.get(cleanId);
        if (!entry?.latest) return null;
        if (nowMs - entry.latest.measuredAt > this.config.cacheTtlMs) {
            return null;
        }
        return entry.latest;
    }

    public getRecentSamples(userId: string, windowMs = 5 * 60 * 1000, nowMs = Date.now()): LatencyMeasurement[] {
        const cleanId = String(userId || "").trim();
        const entry = this.entries.get(cleanId);
        if (!entry) return [];
        return entry.history.filter((s) => nowMs - s.measuredAt <= windowMs);
    }

    public invalidateUser(userId: string): void {
        const cleanId = String(userId || "").trim();
        const entry = this.entries.get(cleanId);
        if (entry) {
            entry.latest = undefined;
            entry.inFlight = undefined;
        }
    }

    public clearUser(userId: string): void {
        this.entries.delete(String(userId || "").trim());
    }

    public resetAllForTests(): void {
        this.entries.clear();
    }

    public async probeClientRoundTrip(
        userId: string,
        client: TelegramClient
    ): Promise<LatencyMeasurement | null> {
        const cleanId = String(userId || "").trim();
        if (!client || !client.connected) {
            return null;
        }

        const existing = this.entries.get(cleanId);
        if (existing?.inFlight) {
            return existing.inFlight;
        }

        const runProbe = async (): Promise<LatencyMeasurement | null> => {
            try {
                const pingId = bigInt(crypto.randomBytes(6).readUIntBE(0, 6));
                const t0 = performance.now();
                await invokeWithTimeout(
                    client.invoke(new Api.Ping({ pingId })),
                    this.config.probeTimeoutMs
                );
                const elapsedMs = performance.now() - t0;
                return this.recordSample(cleanId, elapsedMs);
            } catch {
                return null;
            } finally {
                const current = this.entries.get(cleanId);
                if (current) {
                    current.inFlight = undefined;
                }
            }
        };

        const entry = existing || { history: [] };
        entry.inFlight = runProbe();
        this.entries.set(cleanId, entry);
        return entry.inFlight;
    }

    /**
     * Returns cached latency when fresh, or triggers one bounded MTProto Ping probe if connected.
     * Returns null when disconnected or unmeasurable (never returns 0 ms).
     */
    public async getOrMeasureLatency(
        userId: string,
        options?: { forceRefresh?: boolean }
    ): Promise<LatencyMeasurement | null> {
        const cleanId = String(userId || "").trim();
        const client = UserAccounts.getClient(cleanId);
        if (!client || !client.connected) {
            return null;
        }

        if (!options?.forceRefresh) {
            const cached = this.getCachedLatency(cleanId);
            if (cached) {
                return cached;
            }
        }

        return this.probeClientRoundTrip(cleanId, client);
    }
}

export const SessionLatencyMonitor = new SessionLatencyService();

export function formatLatencyDisplay(measurement: LatencyMeasurement | null | undefined): string {
    if (!measurement || typeof measurement.pingMs !== "number" || !Number.isFinite(measurement.pingMs) || measurement.pingMs <= 0) {
        return "N/A";
    }
    return `${Math.round(measurement.pingMs)} ms`;
}
