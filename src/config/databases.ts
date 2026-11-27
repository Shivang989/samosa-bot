import { AppEnv, ENV } from "./env";

export type DatabaseEngine = "postgres" | "mongo" | "redis";
export type DatabaseRole =
    | "primary"
    | "secondary_backup"
    | "cache"
    | "limit"
    | "queue"
    | "flow";

export interface DatabaseEndpointConfig {
    name: string;
    engine: DatabaseEngine;
    role: DatabaseRole;
    configured: boolean;
    required: boolean;
    connectTimeoutMs: number;
    operationTimeoutMs: number;
}

export function getDatabaseEndpoints(env: AppEnv = ENV): DatabaseEndpointConfig[] {
    return [
        {
            name: "mongo_primary",
            engine: "mongo",
            role: "primary",
            configured: Boolean(env.MONGO_PRIMARY_URI),
            required: true,
            connectTimeoutMs: 10_000,
            operationTimeoutMs: 5_000
        },
        {
            name: "mongo_secondary",
            engine: "mongo",
            role: "secondary_backup",
            configured: Boolean(env.MONGO_SECONDARY_URI),
            required: false,
            connectTimeoutMs: 10_000,
            operationTimeoutMs: 5_000
        },
        {
            name: "postgres_primary",
            engine: "postgres",
            role: "primary",
            configured: Boolean(env.POSTGRES_PRIMARY_URL),
            required: false,
            connectTimeoutMs: 5_000,
            operationTimeoutMs: 3_000
        },
        {
            name: "postgres_secondary",
            engine: "postgres",
            role: "secondary_backup",
            configured: Boolean(env.POSTGRES_SECONDARY_URL),
            required: false,
            connectTimeoutMs: 5_000,
            operationTimeoutMs: 3_000
        },
        {
            name: "redis_cache",
            engine: "redis",
            role: "cache",
            configured: Boolean(env.REDIS_CACHE_URL),
            required: false,
            connectTimeoutMs: 3_000,
            operationTimeoutMs: 1_500
        },
        {
            name: "redis_limit",
            engine: "redis",
            role: "limit",
            configured: Boolean(env.REDIS_LIMIT_URL),
            required: false,
            connectTimeoutMs: 3_000,
            operationTimeoutMs: 1_500
        },
        {
            name: "redis_queue",
            engine: "redis",
            role: "queue",
            configured: Boolean(env.REDIS_QUEUE_URL),
            required: false,
            connectTimeoutMs: 3_000,
            operationTimeoutMs: 2_000
        },
        {
            name: "redis_flow",
            engine: "redis",
            role: "flow",
            configured: Boolean(env.REDIS_FLOW_URL),
            required: false,
            connectTimeoutMs: 3_000,
            operationTimeoutMs: 1_500
        }
    ];
}
