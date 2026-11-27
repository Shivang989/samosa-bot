export interface PaginationOptions {
    limit?: number;
    offset?: number;
}

export interface HealthCheckableStore {
    checkHealth(): Promise<{ healthy: boolean; latencyMs?: number }>;
    close(): Promise<void>;
}
