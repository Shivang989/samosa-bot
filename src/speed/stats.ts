export interface SpanBreakdown {
    dbMs: number;
    redisMs: number;
    telegramMs: number;
}

export interface CommandLatencySample {
    command: string;
    totalMs: number;
    dbMs: number;
    redisMs: number;
    telegramMs: number;
    ok: boolean;
}

export interface CommandMetricsSummary {
    command: string;
    count: number;
    errorCount: number;
    avgMs: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    avgDbMs: number;
    avgRedisMs: number;
    avgTelegramMs: number;
}

export interface SpeedStatsSnapshot {
    totalCommands: number;
    totalErrors: number;
    cacheHits: number;
    cacheMisses: number;
    cacheHitRatePct: number;
    commands: CommandMetricsSummary[];
}

const MAX_SAMPLES_PER_COMMAND = 500;

interface CommandBucket {
    totalCount: number;
    errorCount: number;
    totalSamplesMs: number[];
    dbSamplesMs: number[];
    redisSamplesMs: number[];
    telegramSamplesMs: number[];
}

function roundMs(value: number): number {
    return Math.round(value * 100) / 100;
}

function percentile(sortedAsc: number[], pct: number): number {
    if (sortedAsc.length === 0) return 0;
    const index = Math.min(
        sortedAsc.length - 1,
        Math.max(0, Math.floor((pct / 100) * (sortedAsc.length - 1)))
    );
    return sortedAsc[index];
}

function average(values: number[]): number {
    if (values.length === 0) return 0;
    let sum = 0;
    for (const v of values) sum += v;
    return sum / values.length;
}

export class SpeedTelemetry {
    private buckets: Map<string, CommandBucket> = new Map();
    private totalCommands = 0;
    private totalErrors = 0;
    private cacheHits = 0;
    private cacheMisses = 0;

    public nowNs(): bigint {
        return process.hrtime.bigint();
    }

    public elapsedMs(startNs: bigint): number {
        return Number(process.hrtime.bigint() - startNs) / 1_000_000;
    }

    public recordCacheHit(): void {
        this.cacheHits++;
    }

    public recordCacheMiss(): void {
        this.cacheMisses++;
    }

    public recordCommand(sample: CommandLatencySample): void {
        this.totalCommands++;
        if (!sample.ok) {
            this.totalErrors++;
        }

        let bucket = this.buckets.get(sample.command);
        if (!bucket) {
            bucket = {
                totalCount: 0,
                errorCount: 0,
                totalSamplesMs: [],
                dbSamplesMs: [],
                redisSamplesMs: [],
                telegramSamplesMs: []
            };
            this.buckets.set(sample.command, bucket);
        }

        bucket.totalCount++;
        if (!sample.ok) {
            bucket.errorCount++;
        }

        this.pushBounded(bucket.totalSamplesMs, sample.totalMs);
        this.pushBounded(bucket.dbSamplesMs, sample.dbMs);
        this.pushBounded(bucket.redisSamplesMs, sample.redisMs);
        this.pushBounded(bucket.telegramSamplesMs, sample.telegramMs);
    }

    private pushBounded(target: number[], value: number): void {
        if (target.length >= MAX_SAMPLES_PER_COMMAND) {
            target.shift();
        }
        target.push(value);
    }

    public getSnapshot(): SpeedStatsSnapshot {
        const summaries: CommandMetricsSummary[] = [];

        for (const [command, bucket] of this.buckets.entries()) {
            const sorted = [...bucket.totalSamplesMs].sort((a, b) => a - b);
            summaries.push({
                command,
                count: bucket.totalCount,
                errorCount: bucket.errorCount,
                avgMs: roundMs(average(sorted)),
                p50Ms: roundMs(percentile(sorted, 50)),
                p95Ms: roundMs(percentile(sorted, 95)),
                p99Ms: roundMs(percentile(sorted, 99)),
                maxMs: roundMs(sorted.length > 0 ? sorted[sorted.length - 1] : 0),
                avgDbMs: roundMs(average(bucket.dbSamplesMs)),
                avgRedisMs: roundMs(average(bucket.redisSamplesMs)),
                avgTelegramMs: roundMs(average(bucket.telegramSamplesMs))
            });
        }

        summaries.sort((a, b) => b.count - a.count);

        const totalLookups = this.cacheHits + this.cacheMisses;
        const hitRate = totalLookups > 0 ? roundMs((this.cacheHits / totalLookups) * 100) : 0;

        return {
            totalCommands: this.totalCommands,
            totalErrors: this.totalErrors,
            cacheHits: this.cacheHits,
            cacheMisses: this.cacheMisses,
            cacheHitRatePct: hitRate,
            commands: summaries
        };
    }

    public reset(): void {
        this.buckets.clear();
        this.totalCommands = 0;
        this.totalErrors = 0;
        this.cacheHits = 0;
        this.cacheMisses = 0;
    }
}
