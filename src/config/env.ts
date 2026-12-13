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
    BOT_USERNAME: string;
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
    USERBOT_PREFIXES: string;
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
    const explicit = readTrimmed("OWNER_IDS") || readTrimmed("OWNER_ID");
    if (!explicit) {
        return ["8210345021"];
    }
    const ids = explicit
        .split(",")
        .map((id) => id.trim())
        .filter((id) => /^\d+$/.test(id));
    if (ids.length === 0) {
        throw new Error("CONFIG_ERROR: 'OWNER_IDS' must contain at least one valid numeric Telegram user ID.");
    }
    return Array.from(new Set(ids));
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

function validateUriScheme(name: string, value: string, allowedPrefixes: string[]): string {
    if (!value) return "";
    const ok = allowedPrefixes.some((prefix) => value.startsWith(prefix));
    if (!ok) {
        throw new Error(
            `CONFIG_ERROR: '${name}' must start with ${allowedPrefixes.join(" or ")}.`
        );
    }
    return value;
}

export function loadEnv(): AppEnv {
    const apiIdRaw = requireEnv("API_ID");
    const apiId = Number(apiIdRaw);
    if (!Number.isInteger(apiId) || apiId <= 0) {
        throw new Error("CONFIG_ERROR: 'API_ID' must be a positive integer.");
    }

    const apiHash = requireEnv("API_HASH");
    if (apiHash.length < 8) {
        throw new Error("CONFIG_ERROR: 'API_HASH' appears invalid (too short).");
    }

    const rawBotUsername = readTrimmed("BOT_USERNAME").replace(/^@+/, "");
    if (rawBotUsername && !/^[A-Za-z][A-Za-z0-9_]{3,30}[A-Za-z0-9]$/.test(rawBotUsername)) {
        throw new Error(
            "CONFIG_ERROR: 'BOT_USERNAME' must be a valid Telegram bot username (5-32 alphanumeric/underscore characters, starting with a letter)."
        );
    }

    const botToken = requireEnv("BOT_TOKEN");
    if (!/^\d+:[A-Za-z0-9_-]{10,}$/.test(botToken)) {
        throw new Error("CONFIG_ERROR: 'BOT_TOKEN' must follow '<bot_id>:<secret>' format.");
    }

    const encryptionKey = requireEnv("ENCRYPTION_KEY");
    if (encryptionKey.length < 16) {
        throw new Error(
            "CONFIG_ERROR: 'ENCRYPTION_KEY' must be at least 16 characters long for AES-256-GCM."
        );
    }

    const portRaw = readTrimmed("PORT") || "7860";
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error("CONFIG_ERROR: 'PORT' must be a valid TCP port (1-65535).");
    }

    const mongoPrimaryRaw =
        readTrimmed("MONGO_PRIMARY_URI") ||
        readTrimmed("MONGODB_URI") ||
        readTrimmed("MONGO_URI");
    if (!mongoPrimaryRaw) {
        throw new Error("CONFIG_ERROR: 'MONGO_PRIMARY_URI' (or 'MONGODB_URI') is required.");
    }
    const mongoPrimary = validateUriScheme("MONGO_PRIMARY_URI", mongoPrimaryRaw, [
        "mongodb://",
        "mongodb+srv://"
    ]);

    const mongoSecondary = validateUriScheme(
        "MONGO_SECONDARY_URI",
        readTrimmed("MONGO_SECONDARY_URI"),
        ["mongodb://", "mongodb+srv://"]
    );

    const postgresPrimary = validateUriScheme(
        "POSTGRES_PRIMARY_URL",
        readTrimmed("POSTGRES_PRIMARY_URL") || readTrimmed("POSTGRES_PRIMARY_URI") || readTrimmed("DATABASE_URL"),
        ["postgres://", "postgresql://"]
    );

    const postgresSecondary = validateUriScheme(
        "POSTGRES_SECONDARY_URL",
        readTrimmed("POSTGRES_SECONDARY_URL") || readTrimmed("POSTGRES_SECONDARY_URI"),
        ["postgres://", "postgresql://"]
    );

    const redisCache = validateUriScheme(
        "REDIS_CACHE_URL",
        readTrimmed("REDIS_CACHE_URL") || readTrimmed("REDIS_CACHE_URI"),
        ["redis://", "rediss://"]
    );

    const redisLimit = validateUriScheme(
        "REDIS_LIMIT_URL",
        readTrimmed("REDIS_LIMIT_URL") || readTrimmed("REDIS_LIMIT_URI"),
        ["redis://", "rediss://"]
    );

    const redisQueue = validateUriScheme(
        "REDIS_QUEUE_URL",
        readTrimmed("REDIS_QUEUE_URL") || readTrimmed("REDIS_QUEUE_URI"),
        ["redis://", "rediss://"]
    );

    const redisFlow = validateUriScheme(
        "REDIS_FLOW_URL",
        readTrimmed("REDIS_FLOW_URL") || readTrimmed("REDIS_FLOW_URI"),
        ["redis://", "rediss://"]
    );

    return {
        NODE_ENV: readTrimmed("NODE_ENV") || "production",
        PORT: port,
        LOG_LEVEL: parseLogLevel(readTrimmed("LOG_LEVEL")),
        TIMEZONE: resolveConfiguredTimezone(),
        API_ID: apiId,
        API_HASH: apiHash,
        BOT_TOKEN: botToken,
        BOT_USERNAME: rawBotUsername,
        ENCRYPTION_KEY: encryptionKey,
        OWNER_IDS: parseOwnerIds(),
        MONGO_PRIMARY_URI: mongoPrimary,
        MONGO_SECONDARY_URI: mongoSecondary,
        POSTGRES_PRIMARY_URL: postgresPrimary,
        POSTGRES_SECONDARY_URL: postgresSecondary,
        REDIS_CACHE_URL: redisCache,
        REDIS_LIMIT_URL: redisLimit,
        REDIS_QUEUE_URL: redisQueue,
        REDIS_FLOW_URL: redisFlow,
        AI_PROVIDER_API_KEY: readTrimmed("AI_PROVIDER_API_KEY") || readTrimmed("GEMINI_API_KEY"),
        STRING_SESSION: readTrimmed("STRING_SESSION"),
        TG_2FA_PASSWORD: readTrimmed("TG_2FA_PASSWORD"),
        USERBOT_PREFIXES: readTrimmed("USERBOT_PREFIXES")
    };
}

export const ENV: AppEnv = loadEnv();
