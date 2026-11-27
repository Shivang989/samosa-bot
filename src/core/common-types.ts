export type DependencyState = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNCONFIGURED";

export interface DependencyHealth {
    name: string;
    state: DependencyState;
    required: boolean;
    latencyMs?: number;
}

export interface SystemHealthSnapshot {
    service: "samosa";
    alive: boolean;
    ready: boolean;
    uptimeSeconds: number;
    timestamp: string;
    dependencies: DependencyHealth[];
}

export type ServiceResult<T> =
    | { ok: true; data: T }
    | { ok: false; code: string; message: string };
