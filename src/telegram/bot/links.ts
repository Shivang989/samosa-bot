import { ENV } from "../../config/env";
import { logger } from "../../core/logger";

const TELEGRAM_BOT_USERNAME_REGEX = /^[A-Za-z][A-Za-z0-9_]{3,30}[A-Za-z0-9]$/;
const DEFAULT_FALLBACK_BOT_USERNAME = "TheSamosaBot";

let runtimeBotUsername = "";

export function isValidTelegramBotUsername(raw: string): boolean {
    const clean = String(raw || "").trim().replace(/^@+/, "");
    if (!clean) return false;
    return TELEGRAM_BOT_USERNAME_REGEX.test(clean);
}

export function setRuntimeBotUsername(raw: string): void {
    const clean = String(raw || "").trim().replace(/^@+/, "");
    if (isValidTelegramBotUsername(clean)) {
        runtimeBotUsername = clean;
    } else if (clean) {
        logger.warn("bot_links", "ignored_invalid_runtime_bot_username", { username: clean });
    }
}

export function resolveBotUsername(explicitUsername?: string): string {
    const candidates = [explicitUsername, runtimeBotUsername, ENV.BOT_USERNAME];
    for (const candidate of candidates) {
        const clean = String(candidate || "").trim().replace(/^@+/, "");
        if (clean && isValidTelegramBotUsername(clean)) {
            return clean;
        }
    }
    logger.warn("bot_links", "bot_username_fallback_used", {
        fallback: DEFAULT_FALLBACK_BOT_USERNAME
    });
    return DEFAULT_FALLBACK_BOT_USERNAME;
}

export function buildBotStartDeepLink(botUsername?: string, payload?: string): string {
    const cleanUsername = resolveBotUsername(botUsername);
    const cleanPayload = String(payload || "").trim();
    if (!cleanPayload) {
        return `https://t.me/${cleanUsername}`;
    }
    return `https://t.me/${cleanUsername}?start=${encodeURIComponent(cleanPayload)}`;
}

export function buildBotAddToGroupDeepLink(botUsername?: string, payload = "true"): string {
    const cleanUsername = resolveBotUsername(botUsername);
    const cleanPayload = String(payload || "").trim() || "true";
    return `https://t.me/${cleanUsername}?startgroup=${encodeURIComponent(cleanPayload)}`;
}
