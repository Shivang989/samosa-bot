import { getDatabaseEndpoints } from "./databases";
import { AppEnv, ENV } from "./env";

export interface StartupCheckItem {
    id: string;
    category: "credentials" | "security" | "database" | "runtime";
    passed: boolean;
    severity: "critical" | "warning";
    message: string;
}

export interface StartupChecklistReport {
    ok: boolean;
    warnings: string[];
    errors: string[];
    items: StartupCheckItem[];
}

const PLACEHOLDER_SECRETS = new Set([
    "replace_with_64_char_random_hex_secret_key",
    "your_telegram_api_hash",
    "123456789:your_bot_token",
    "changeme",
    "secret"
]);

export function runProductionStartupChecklist(env: AppEnv = ENV): StartupChecklistReport {
    const items: StartupCheckItem[] = [];

    // 1. Credentials check
    items.push({
        id: "telegram_api_credentials",
        category: "credentials",
        passed: Number.isInteger(env.API_ID) && env.API_ID > 0 && env.API_HASH.length >= 8,
        severity: "critical",
        message: "Telegram API_ID and API_HASH are configured."
    });

    items.push({
        id: "telegram_bot_token",
        category: "credentials",
        passed: /^\d+:[A-Za-z0-9_-]{10,}$/.test(env.BOT_TOKEN),
        severity: "critical",
        message: "Telegram BOT_TOKEN matches expected token structure."
    });

    // 2. Security & ownership check
    const keyIsStrong =
        env.ENCRYPTION_KEY.length >= 16 &&
        !PLACEHOLDER_SECRETS.has(env.ENCRYPTION_KEY.toLowerCase());
    items.push({
        id: "aes_encryption_key",
        category: "security",
        passed: keyIsStrong,
        severity: env.NODE_ENV === "production" ? "critical" : "warning",
        message: keyIsStrong
            ? "ENCRYPTION_KEY satisfies AES-256-GCM minimum length and is non-placeholder."
            : "ENCRYPTION_KEY is weak or uses a placeholder value."
    });

    items.push({
        id: "root_owner_ids",
        category: "security",
        passed: env.OWNER_IDS.length > 0 && env.OWNER_IDS.every((id) => /^\d+$/.test(id)),
        severity: "critical",
        message: `Root OWNER_IDS configured (${env.OWNER_IDS.length} owner ID(s)).`
    });

    // 3. Database endpoints check
    const endpoints = getDatabaseEndpoints(env);
    const mongoPrimary = endpoints.find((e) => e.name === "mongo_primary");
    items.push({
        id: "mongo_primary_configured",
        category: "database",
        passed: Boolean(mongoPrimary?.configured),
        severity: "critical",
        message: "Primary MongoDB URI is configured."
    });

    const pgPrimary = endpoints.find((e) => e.name === "postgres_primary");
    items.push({
        id: "postgres_primary_status",
        category: "database",
        passed: Boolean(pgPrimary?.configured),
        severity: "warning",
        message: pgPrimary?.configured
            ? "Primary PostgreSQL URL is configured (persistent RBAC, tasks, and encrypted sessions enabled)."
            : "Primary PostgreSQL URL is unconfigured (running in degraded/in-memory fallback mode for RBAC & tasks)."
    });

    const redisCache = endpoints.find((e) => e.name === "redis_cache");
    items.push({
        id: "redis_cache_status",
        category: "database",
        passed: Boolean(redisCache?.configured),
        severity: "warning",
        message: redisCache?.configured
            ? "Redis L2 cache is configured."
            : "Redis L2 cache is unconfigured (using L1 in-process micro-cache only)."
    });

    // 4. Runtime check
    items.push({
        id: "http_port_valid",
        category: "runtime",
        passed: Number.isInteger(env.PORT) && env.PORT >= 1 && env.PORT <= 65535,
        severity: "critical",
        message: `HTTP Health & Help Center server port is valid (${env.PORT}).`
    });

    const errors = items
        .filter((i) => !i.passed && i.severity === "critical")
        .map((i) => i.message);
    const warnings = items
        .filter((i) => !i.passed && i.severity === "warning")
        .map((i) => i.message);

    return {
        ok: errors.length === 0,
        warnings,
        errors,
        items
    };
}
