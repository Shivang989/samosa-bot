import { ENV, LogLevel } from "../config/env";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40
};

const SENSITIVE_KEY_PATTERN = /(token|secret|password|session|hash|uri|url|key|otp|code|phone)/i;

export function redactSensitiveText(input: string): string {
    return input
        .replace(/enc:v1:[A-Za-z0-9+/=:_.-]+/g, "[REDACTED_CIPHERTEXT]")
        .replace(/(mongodb(\+srv)?|postgres(ql)?|rediss?):\/\/[^\s"'`]+/gi, "$1://[REDACTED_URI]")
        .replace(/\b\d{8,12}:[A-Za-z0-9_-]{25,}\b/g, "[REDACTED_BOT_TOKEN]")
        .replace(/\+\d{7,15}\b/g, "[REDACTED_PHONE]");
}

function sanitizeMeta(value: unknown, depth = 0): unknown {
    if (depth > 3 || value === null || value === undefined) {
        return value;
    }
    if (typeof value === "string") {
        return redactSensitiveText(value);
    }
    if (typeof value === "number" || typeof value === "boolean") {
        return value;
    }
    if (Array.isArray(value)) {
        return value.slice(0, 20).map((item) => sanitizeMeta(item, depth + 1));
    }
    if (typeof value === "object") {
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (SENSITIVE_KEY_PATTERN.test(k)) {
                clean[k] = "[REDACTED]";
            } else {
                clean[k] = sanitizeMeta(v, depth + 1);
            }
        }
        return clean;
    }
    return String(value);
}

function writeLog(level: LogLevel, component: string, operation: string, meta?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[ENV.LOG_LEVEL]) {
        return;
    }

    const entry: Record<string, unknown> = {
        ts: new Date().toISOString(),
        level,
        service: "samosa",
        component,
        operation
    };

    if (meta) {
        entry.meta = sanitizeMeta(meta);
    }

    const line = JSON.stringify(entry);
    if (level === "error") {
        console.error(line);
    } else if (level === "warn") {
        console.warn(line);
    } else {
        console.log(line);
    }
}

export const logger = {
    debug: (component: string, operation: string, meta?: Record<string, unknown>) =>
        writeLog("debug", component, operation, meta),
    info: (component: string, operation: string, meta?: Record<string, unknown>) =>
        writeLog("info", component, operation, meta),
    warn: (component: string, operation: string, meta?: Record<string, unknown>) =>
        writeLog("warn", component, operation, meta),
    error: (component: string, operation: string, meta?: Record<string, unknown>) =>
        writeLog("error", component, operation, meta)
};
