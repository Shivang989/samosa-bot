import { performance } from "perf_hooks";
import { logger } from "./logger";

export type TaskPriority = "FOREGROUND" | "BACKGROUND";

export interface ResourceMetrics {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    eventLoopUtilization: number;
    activeBackground: number;
    queuedBackground: number;
    maxConcurrency: number;
    underPressure: boolean;
    pressureReasons: string[];
}

export interface BackgroundTaskOptions {
    timeoutMs?: number;
    deferOnPressure?: boolean;
}

interface QueuedJob<T> {
    name: string;
    fn: (signal: AbortSignal) => Promise<T>;
    resolve: (value: T) => void;
    reject: (reason: unknown) => void;
    timeoutMs: number;
}

class LightweightResourceManager {
    private activeCount = 0;
    private queue: QueuedJob<any>[] = [];
    private shuttingDown = false;
    private lastElu = performance.eventLoopUtilization();
    private cachedEluRatio = 0;
    private lastEluSampleAt = 0;

    private getMaxConcurrency(): number {
        const raw = Number(process.env.RESOURCE_MAX_CONCURRENCY || "2");
        return Number.isFinite(raw) && raw >= 1 ? Math.min(8, Math.floor(raw)) : 2;
    }

    private getMaxHeapMb(): number {
        const raw = Number(process.env.RESOURCE_MAX_HEAP_MB || "1024");
        return Number.isFinite(raw) && raw >= 128 ? raw : 1024;
    }

    private getMaxEluThreshold(): number {
        const raw = Number(process.env.RESOURCE_MAX_CPU_UTIL || "0.85");
        return Number.isFinite(raw) && raw > 0.1 && raw <= 1 ? raw : 0.85;
    }

    sampleEventLoopUtilization(): number {
        const now = Date.now();
        if (now - this.lastEluSampleAt >= 1000) {
            const next = performance.eventLoopUtilization(this.lastElu);
            this.lastElu = performance.eventLoopUtilization();
            this.cachedEluRatio = Number(next.utilization.toFixed(3));
            this.lastEluSampleAt = now;
        }
        return this.cachedEluRatio;
    }
    getMetrics(): ResourceMetrics {
        const mem = process.memoryUsage();
        const rssMb = Math.round((mem.rss / 1024 / 1024) * 10) / 10;
        const heapUsedMb = Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10;
        const heapTotalMb = Math.round((mem.heapTotal / 1024 / 1024) * 10) / 10;
        const elu = this.sampleEventLoopUtilization();
        const reasons: string[] = [];

        if (heapUsedMb >= this.getMaxHeapMb()) {
            reasons.push(`HEAP_LIMIT_${heapUsedMb}MB>=${this.getMaxHeapMb()}MB`);
        }
        if (elu >= this.getMaxEluThreshold()) {
            reasons.push(`CPU_ELU_${elu}>=${this.getMaxEluThreshold()}`);
        }

        return {
            rssMb,
            heapUsedMb,
            heapTotalMb,
            eventLoopUtilization: elu,
            activeBackground: this.activeCount,
            queuedBackground: this.queue.length,
            maxConcurrency: this.getMaxConcurrency(),
            underPressure: reasons.length > 0,
            pressureReasons: reasons
        };
    }

    canAcceptBackground(): boolean {
        if (this.shuttingDown) return false;
        return !this.getMetrics().underPressure;
    }

    async runBackground<T>(
        name: string,
        fn: (signal: AbortSignal) => Promise<T>,
        options?: BackgroundTaskOptions
    ): Promise<T> {
        if (this.shuttingDown) {
            throw new Error("RESOURCE_SHUTTING_DOWN: Rejecting new background task.");
        }

        const timeoutMs = options?.timeoutMs ?? 20_000;
        const deferOnPressure = options?.deferOnPressure ?? true;

        if (deferOnPressure) {
            const metrics = this.getMetrics();
            if (metrics.underPressure) {
                logger.warn("resource_manager", "task_deferred_under_pressure", {
                    task: name,
                    reasons: metrics.pressureReasons.join(",")
                });
                throw new Error(`RESOURCE_PRESSURE_DEFERRED: System busy (${metrics.pressureReasons.join(", ")})`);
            }
        }

        if (this.activeCount < this.getMaxConcurrency()) {
            return this.executeJob(name, fn, timeoutMs);
        }

        if (this.queue.length >= 25) {
            throw new Error("RESOURCE_QUEUE_FULL: Background task queue is saturated.");
        }

        return new Promise<T>((resolve, reject) => {
            this.queue.push({ name, fn, resolve, reject, timeoutMs });
        });
    }

    private async executeJob<T>(
        name: string,
        fn: (signal: AbortSignal) => Promise<T>,
        timeoutMs: number
    ): Promise<T> {
        this.activeCount++;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        timer.unref();

        try {
            const timeoutPromise = new Promise<never>((_res, rej) => {
                controller.signal.addEventListener("abort", () => {
                    rej(new Error(`TASK_TIMEOUT: "${name}" exceeded ${timeoutMs}ms`));
                });
            });
            return await Promise.race([fn(controller.signal), timeoutPromise]);
        } finally {
            clearTimeout(timer);
            this.activeCount = Math.max(0, this.activeCount - 1);
            this.drainNext();
        }
    }

    private drainNext(): void {
        if (this.shuttingDown) return;
        while (this.activeCount < this.getMaxConcurrency() && this.queue.length > 0) {
            const next = this.queue.shift();
            if (!next) break;
            this.executeJob(next.name, next.fn, next.timeoutMs).then(next.resolve, next.reject);
        }
    }

    async shutdown(): Promise<void> {
        this.shuttingDown = true;
        while (this.queue.length > 0) {
            const job = this.queue.shift();
            job?.reject(new Error("RESOURCE_SHUTTING_DOWN: Queued task cancelled."));
        }
        const deadline = Date.now() + 3000;
        while (this.activeCount > 0 && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 50));
        }
    }

    resetForTests(): void {
        this.shuttingDown = false;
        this.queue = [];
        this.activeCount = 0;
    }
}

export const ResourceManager = new LightweightResourceManager();
