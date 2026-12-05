import dotenv from "dotenv";

dotenv.config();

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface AppEnv {
    NODE_ENV: string;
    PORT: number;
    LOG_LEVEL: LogLevel;
    TIMEZONE: string;
    API_ID: number;
    API_HASH: string;
    BOT_TOKEN: string;
    ENCRYPTION_KEY: string;
    OWNER_IDS: string[];
    MONGO_PRIMARY_URI: string;
    MONGO_SECONDARY_URI: string;
    POSTGRES_PRIMARY_URL: string;
    POSTGRES_SECONDARY_URL: string;
    REDIS_CACHE_URL: string;
    REDIS_LIMIT_URL: string;
    REDIS_QUEUE_URL: string;
    REDIS_FLOW_URL: string;
    AI_PROVIDER_API_KEY: string;
    STRING_SESSION: string;
    TG_2FA_PASSWORD: string;
}

function readTrimmed(key: string): string {
    return (process.env[key] || "").trim();
}

function requireEnv(key: string): string {
    const value = readTrimmed(key);
    if (!value) {
        throw new Error(`CONFIG_ERROR: Required environment variable '${key}' is missing.`);
    }
    return value;
}

function parseLogLevel(raw: string): LogLevel {
    const normalized = raw.toLowerCase();
    if (normalized === "debug" || normalized === "info" || normalized === "warn" || normalized === "error") {
        return normalized;
    }
    return "info";
}

function parseOwnerIds(): string[] {
    const combined = readTrimmed("OWNER_IDS") || readTrimmed("OWNER_ID") || "8210345021";
    return combined
        .split(",")
        .map((id) => id.trim())
        .filter((id) => /^\d+$/.test(id));
}

function resolveConfiguredTimezone(): string {
    const candidate = readTrimmed("TIMEZONE") || readTrimmed("TZ") || "Asia/Kolkata";
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(new Date());
        return candidate;
    } catch {
        return "Asia/Kolkata";
    }
}

export function loadEnv(): AppEnv {
    const apiIdRaw = requireEnv("API_ID");
    const apiId = Number(apiIdRaw);
    if (!Number.isInteger(apiId) || apiId <= 0) {
        throw new Error("CONFIG_ERROR: 'API_ID' must be a positive integer.");
    }

    const portRaw = readTrimmed("PORT") || "7860";
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error("CONFIG_ERROR: 'PORT' must be a valid TCP port (1-65535).");
    }

    const mongoPrimary = readTrimmed("MONGO_PRIMARY_URI") || readTrimmed("MONGODB_URI") || readTrimmed("MONGO_URI");
    if (!mongoPrimary) {
        throw new Error("CONFIG_ERROR: 'MONGO_PRIMARY_URI' (or 'MONGODB_URI') is required.");
    }

    return {
        NODE_ENV: readTrimmed("NODE_ENV") || "production",
        PORT: port,
        LOG_LEVEL: parseLogLevel(readTrimmed("LOG_LEVEL")),
        TIMEZONE: resolveConfiguredTimezone(),
        API_ID: apiId,
        API_HASH: requireEnv("API_HASH"),
        BOT_TOKEN: requireEnv("BOT_TOKEN"),
        ENCRYPTION_KEY: requireEnv("ENCRYPTION_KEY"),
        OWNER_IDS: parseOwnerIds(),
        MONGO_PRIMARY_URI: mongoPrimary,
        MONGO_SECONDARY_URI: readTrimmed("MONGO_SECONDARY_URI"),
        POSTGRES_PRIMARY_URL: readTrimmed("POSTGRES_PRIMARY_URL"),
        POSTGRES_SECONDARY_URL: readTrimmed("POSTGRES_SECONDARY_URL"),
        REDIS_CACHE_URL: readTrimmed("REDIS_CACHE_URL"),
        REDIS_LIMIT_URL: readTrimmed("REDIS_LIMIT_URL"),
        REDIS_QUEUE_URL: readTrimmed("REDIS_QUEUE_URL"),
        REDIS_FLOW_URL: readTrimmed("REDIS_FLOW_URL"),
        AI_PROVIDER_API_KEY: readTrimmed("AI_PROVIDER_API_KEY") || readTrimmed("GEMINI_API_KEY"),
        STRING_SESSION: readTrimmed("STRING_SESSION"),
        TG_2FA_PASSWORD: readTrimmed("TG_2FA_PASSWORD")
    };
}

export const ENV: AppEnv = loadEnv();
