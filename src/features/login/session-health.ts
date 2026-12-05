import { ResourceManager, ResourceMetrics } from "../../core/resources";
import { UserAccounts } from "../../telegram/user/accounts";
import { SessionLatencyMonitor } from "./session-latency";

export type SessionHealthGrade = "Great" | "Good" | "Bad";

export interface SessionHealthThresholds {
    rollingWindowMs: number;
    latencyWarnMs: number;
    latencyCritMs: number;
    eluWarnRatio: number;
    eluCritRatio: number;
    heapWarnRatio: number;
    heapCritRatio: number;
    queueWarnDepth: number;
    queueCritDepth: number;
    recoverableErrorWarnCount: number;
    recoverableErrorCritCount: number;
    consecutiveHeartbeatCritCount: number;
}

export const DEFAULT_SESSION_HEALTH_THRESHOLDS: SessionHealthThresholds = {
    rollingWindowMs: 5 * 60 * 1000, // 5-minute rolling window
    latencyWarnMs: 350,
    latencyCritMs: 1200,
    eluWarnRatio: 0.72,
    eluCritRatio: 0.92,
    heapWarnRatio: 0.82,
    heapCritRatio: 0.94,
    queueWarnDepth: 6,
    queueCritDepth: 16,
    recoverableErrorWarnCount: 2,
    recoverableErrorCritCount: 5,
    consecutiveHeartbeatCritCount: 2
};

export interface SessionHealthAssessment {
    grade: SessionHealthGrade;
    emoji: "💚" | "💛" | "❤️";
    label: string;
    diagnosticHint?: string;
    reasons: string[];
}

interface SessionEventRecord {
    ts: number;
    kind: "HEARTBEAT_OK" | "HEARTBEAT_FAIL" | "OP_OK" | "OP_FAIL" | "AUTH_ERROR";
}

interface UserHealthBucket {
    events: SessionEventRecord[];
    eluSamples: Array<{ ts: number; elu: number }>;
    consecutiveHeartbeatFailures: number;
    authInvalid: boolean;
}

export class SessionHealthCalculator {
    private buckets = new Map<string, UserHealthBucket>();
    private thresholds: SessionHealthThresholds;

    constructor(thresholds: Partial<SessionHealthThresholds> = {}) {
        this.thresholds = { ...DEFAULT_SESSION_HEALTH_THRESHOLDS, ...thresholds };
    }

    public getThresholds(): SessionHealthThresholds {
        return { ...this.thresholds };
    }

    public setThresholds(patch: Partial<SessionHealthThresholds>): void {
        this.thresholds = { ...this.thresholds, ...patch };
    }

    private getOrCreateBucket(userId: string): UserHealthBucket {
        const cleanId = String(userId || "").trim();
        let bucket = this.buckets.get(cleanId);
        if (!bucket) {
            bucket = {
                events: [],
                eluSamples: [],
                consecutiveHeartbeatFailures: 0,
                authInvalid: false
            };
            this.buckets.set(cleanId, bucket);
        }
        return bucket;
    }

    private pruneOldEvents(bucket: UserHealthBucket, nowMs: number): void {
        const cutoff = nowMs - this.thresholds.rollingWindowMs;
        bucket.events = bucket.events.filter((e) => e.ts >= cutoff);
        bucket.eluSamples = bucket.eluSamples.filter((s) => s.ts >= cutoff);
    }

    public recordConnectionSuccess(userId: string, nowMs = Date.now()): void {
        const bucket = this.getOrCreateBucket(userId);
        bucket.consecutiveHeartbeatFailures = 0;
        bucket.authInvalid = false;
        bucket.events.push({ ts: nowMs, kind: "HEARTBEAT_OK" });
        this.pruneOldEvents(bucket, nowMs);
    }

    public recordHeartbeatSuccess(userId: string, nowMs = Date.now()): void {
        const bucket = this.getOrCreateBucket(userId);
        bucket.consecutiveHeartbeatFailures = 0;
        bucket.events.push({ ts: nowMs, kind: "HEARTBEAT_OK" });
        this.pruneOldEvents(bucket, nowMs);
    }

    public recordHeartbeatFailure(userId: string, isAuthError = false, nowMs = Date.now()): void {
        const bucket = this.getOrCreateBucket(userId);
        bucket.consecutiveHeartbeatFailures += 1;
        if (isAuthError) {
            bucket.authInvalid = true;
            bucket.events.push({ ts: nowMs, kind: "AUTH_ERROR" });
        } else {
            bucket.events.push({ ts: nowMs, kind: "HEARTBEAT_FAIL" });
        }
        this.pruneOldEvents(bucket, nowMs);
    }

    public recordOperationSuccess(userId: string, nowMs = Date.now()): void {
        const bucket = this.getOrCreateBucket(userId);
        bucket.events.push({ ts: nowMs, kind: "OP_OK" });
        this.pruneOldEvents(bucket, nowMs);
    }

    public recordOperationFailure(userId: string, isAuthError = false, nowMs = Date.now()): void {
        const bucket = this.getOrCreateBucket(userId);
        if (isAuthError) {
            bucket.authInvalid = true;
            bucket.events.push({ ts: nowMs, kind: "AUTH_ERROR" });
        } else {
            bucket.events.push({ ts: nowMs, kind: "OP_FAIL" });
        }
        this.pruneOldEvents(bucket, nowMs);
    }

    public clearUser(userId: string): void {
        this.buckets.delete(String(userId || "").trim());
    }

    public resetAllForTests(): void {
        this.buckets.clear();
    }

    public evaluate(
        userId: string,
        overrides?: {
            isConnected?: boolean;
            resourceMetrics?: ResourceMetrics;
            nowMs?: number;
        }
    ): SessionHealthAssessment {
        const cleanId = String(userId || "").trim();
        const nowMs = overrides?.nowMs ?? Date.now();
        const isConnected = overrides?.isConnected ?? UserAccounts.isUserConnected(cleanId);
        const bucket = this.getOrCreateBucket(cleanId);
        this.pruneOldEvents(bucket, nowMs);

        // Priority 1: Connection & Authorization state
        if (!isConnected) {
            return {
                grade: "Bad",
                emoji: "❤️",
                label: "Health: Bad",
                diagnosticHint: "Session is disconnected. Tap Restart or reconnect your account.",
                reasons: ["SESSION_DISCONNECTED"]
            };
        }

        if (bucket.authInvalid) {
            return {
                grade: "Bad",
                emoji: "❤️",
                label: "Health: Bad",
                diagnosticHint: "Telegram session authorization expired. Please reconnect your account.",
                reasons: ["AUTH_INVALID"]
            };
        }

        if (bucket.consecutiveHeartbeatFailures >= this.thresholds.consecutiveHeartbeatCritCount) {
            return {
                grade: "Bad",
                emoji: "❤️",
                label: "Health: Bad",
                diagnosticHint: "Repeated Telegram heartbeat failures detected. Try Restart.",
                reasons: ["HEARTBEAT_FAILURES_CRITICAL"]
            };
        }

        const recentErrors = bucket.events.filter(
            (e) => e.kind === "OP_FAIL" || e.kind === "HEARTBEAT_FAIL" || e.kind === "AUTH_ERROR"
        ).length;

        if (recentErrors >= this.thresholds.recoverableErrorCritCount) {
            return {
                grade: "Bad",
                emoji: "❤️",
                label: "Health: Bad",
                diagnosticHint: "Multiple Telegram request errors occurred recently.",
                reasons: ["ROLLING_ERRORS_CRITICAL"]
            };
        }

        // Priority 2: Rolling latency samples (do not mark Bad from one isolated spike)
        const samples = SessionLatencyMonitor.getRecentSamples(
            cleanId,
            this.thresholds.rollingWindowMs,
            nowMs
        );
        const latestSample = samples[samples.length - 1];
        const avgPing =
            samples.length > 0
                ? samples.reduce((sum, s) => sum + s.pingMs, 0) / samples.length
                : undefined;
        const consecutiveHighCritSamples =
            samples.length >= 2 &&
            samples.slice(-2).every((s) => s.pingMs >= this.thresholds.latencyCritMs);

        if (consecutiveHighCritSamples || (avgPing !== undefined && avgPing >= this.thresholds.latencyCritMs)) {
            return {
                grade: "Bad",
                emoji: "❤️",
                label: "Health: Bad",
                diagnosticHint: "Telegram round-trip latency is critically elevated.",
                reasons: ["LATENCY_CRITICAL"]
            };
        }

        // Priority 3: Resource pressure & queue backlog (compare against configured heap ceiling & rolling ELU window)
        const resources = overrides?.resourceMetrics ?? ResourceManager.getMetrics();
        const configuredMaxHeapMb = Math.max(128, Number(process.env.RESOURCE_MAX_HEAP_MB || "1024") || 1024);
        const heapRatio = resources.heapUsedMb / configuredMaxHeapMb;

        const lastEluSample = bucket.eluSamples[bucket.eluSamples.length - 1];
        if (!lastEluSample || nowMs - lastEluSample.ts >= 1500) {
            bucket.eluSamples.push({ ts: nowMs, elu: resources.eventLoopUtilization });
            if (bucket.eluSamples.length > 6) {
                bucket.eluSamples.splice(0, bucket.eluSamples.length - 6);
            }
        }
        const sustainedEluCrit =
            bucket.eluSamples.length >= 3 &&
            bucket.eluSamples.slice(-3).every((s) => s.elu >= this.thresholds.eluCritRatio);
        const sustainedEluWarn =
            bucket.eluSamples.length >= 3 &&
            bucket.eluSamples.slice(-3).every((s) => s.elu >= this.thresholds.eluWarnRatio);

        if (
            sustainedEluCrit ||
            heapRatio >= this.thresholds.heapCritRatio ||
            resources.queuedBackground >= this.thresholds.queueCritDepth
        ) {
            return {
                grade: "Bad",
                emoji: "❤️",
                label: "Health: Bad",
                diagnosticHint: "High server memory or task queue pressure is slowing responses.",
                reasons: ["RESOURCE_PRESSURE_CRITICAL"]
            };
        }

        // Warning checks -> "Good"
        const warningReasons: string[] = [];
        if (bucket.consecutiveHeartbeatFailures > 0) {
            warningReasons.push("SINGLE_HEARTBEAT_RETRY");
        }
        if (recentErrors >= this.thresholds.recoverableErrorWarnCount) {
            warningReasons.push("RECOVERABLE_ERRORS_ELEVATED");
        }
        if (
            (latestSample && latestSample.pingMs >= this.thresholds.latencyWarnMs) ||
            (avgPing !== undefined && avgPing >= this.thresholds.latencyWarnMs)
        ) {
            warningReasons.push("LATENCY_ELEVATED");
        }
        if (
            sustainedEluWarn ||
            heapRatio >= this.thresholds.heapWarnRatio ||
            resources.queuedBackground >= this.thresholds.queueWarnDepth
        ) {
            warningReasons.push("RESOURCE_PRESSURE_MODERATE");
        }

        if (warningReasons.length > 0) {
            return {
                grade: "Good",
                emoji: "💛",
                label: "Health: Good",
                reasons: warningReasons
            };
        }

        return {
            grade: "Great",
            emoji: "💚",
            label: "Health: Great",
            reasons: ["ALL_METRICS_OPTIMAL"]
        };
    }
}

export const SessionHealthMonitor = new SessionHealthCalculator();
