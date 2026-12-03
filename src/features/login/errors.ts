export type AuthErrorCategory =
    | "PHONE_NUMBER_INVALID"
    | "PHONE_NUMBER_FLOOD"
    | "PHONE_PASSWORD_FLOOD"
    | "API_ID_INVALID"
    | "API_ID_PUBLISHED_FLOOD"
    | "PHONE_CODE_INVALID"
    | "PHONE_CODE_EXPIRED"
    | "PHONE_CODE_HASH_EMPTY"
    | "SESSION_PASSWORD_NEEDED"
    | "AUTH_RESTART"
    | "UPDATE_APP_TO_LOGIN"
    | "DC_MIGRATE"
    | "PASSWORD_HASH_INVALID"
    | "NETWORK_TIMEOUT"
    | "SERVER_ERROR"
    | "OTHER";

export interface MappedAuthError {
    category: AuthErrorCategory;
    isFlood: boolean;
    waitSeconds?: number;
    migrateDc?: number;
    readableReason: string;
    notifyOwner?: boolean;
}

export function formatRemainingTime(totalSeconds: number): string {
    const secs = Math.max(1, Math.ceil(totalSeconds));
    if (secs < 60) return `${secs} second${secs === 1 ? "" : "s"}`;
    const mins = Math.ceil(secs / 60);
    return `${mins} minute${mins === 1 ? "" : "s"}`;
}

export function extractMigrateDc(err: unknown): number | undefined {
    const anyErr = err as { newDc?: number; errorMessage?: string; message?: string };
    if (typeof anyErr?.newDc === "number" && anyErr.newDc > 0) {
        return anyErr.newDc;
    }
    const raw = String(anyErr?.errorMessage || anyErr?.message || "");
    const match = raw.match(/(?:PHONE|NETWORK|USER)_MIGRATE_(\d+)/i);
    if (match) {
        return Number(match[1]);
    }
    return undefined;
}

export function mapTelegramAuthError(err: unknown): MappedAuthError {
    const rawObj = err as { errorMessage?: string; message?: string; seconds?: number };
    const rawCode = String(rawObj?.errorMessage || rawObj?.message || "UNKNOWN_ERROR").trim();

    if (rawCode.includes("API_ID_PUBLISHED_FLOOD")) {
        return {
            category: "API_ID_PUBLISHED_FLOOD",
            isFlood: true,
            notifyOwner: true,
            readableReason:
                "Server Telegram API credentials are rate-limited (API_ID_PUBLISHED_FLOOD). The bot owner must configure private API_ID and API_HASH credentials."
        };
    }

    if (rawCode.includes("API_ID_INVALID")) {
        return {
            category: "API_ID_INVALID",
            isFlood: false,
            notifyOwner: true,
            readableReason:
                "Server Telegram API credentials are invalid (API_ID_INVALID). Please notify the bot owner to verify API_ID and API_HASH."
        };
    }

    if (rawCode.includes("PHONE_NUMBER_FLOOD")) {
        const waitSec = typeof rawObj?.seconds === "number" && rawObj.seconds > 0 ? rawObj.seconds : undefined;
        return {
            category: "PHONE_NUMBER_FLOOD",
            isFlood: true,
            waitSeconds: waitSec,
            readableReason:
                "Telegram has temporarily restricted verification code requests for this phone number due to too many attempts."
        };
    }

    const passwordFloodMatch = rawCode.match(/PHONE_PASSWORD_FLOOD(?:_(\d+))?/i);
    if (passwordFloodMatch) {
        return {
            category: "PHONE_PASSWORD_FLOOD",
            isFlood: true,
            waitSeconds: passwordFloodMatch[1] ? Number(passwordFloodMatch[1]) : undefined,
            readableReason:
                "Telegram has temporarily restricted two-step verification password attempts on this account."
        };
    }

    const floodMatch = rawCode.match(/(?:FLOOD_WAIT_|PHONE_CODE_FLOOD_)(\d+)/i);
    if (floodMatch) {
        return {
            category: "PHONE_NUMBER_FLOOD",
            isFlood: true,
            waitSeconds: Number(floodMatch[1]),
            readableReason: "Telegram temporarily rate-limited verification attempts on this account."
        };
    }

    if (rawCode.includes("PHONE_NUMBER_INVALID")) {
        return {
            category: "PHONE_NUMBER_INVALID",
            isFlood: false,
            readableReason: "Telegram rejected this phone number as invalid (PHONE_NUMBER_INVALID). Check the country code and digits."
        };
    }

    if (rawCode.includes("PHONE_CODE_INVALID")) {
        return {
            category: "PHONE_CODE_INVALID",
            isFlood: false,
            readableReason: "The verification code you entered is incorrect (PHONE_CODE_INVALID)."
        };
    }

    if (rawCode.includes("PHONE_CODE_EXPIRED")) {
        return {
            category: "PHONE_CODE_EXPIRED",
            isFlood: false,
            readableReason: "This verification code has expired (PHONE_CODE_EXPIRED)."
        };
    }

    if (rawCode.includes("PHONE_CODE_HASH_EMPTY")) {
        return {
            category: "PHONE_CODE_HASH_EMPTY",
            isFlood: false,
            readableReason: "The verification session state expired or was incomplete (PHONE_CODE_HASH_EMPTY)."
        };
    }

    if (rawCode.includes("SESSION_PASSWORD_NEEDED")) {
        return {
            category: "SESSION_PASSWORD_NEEDED",
            isFlood: false,
            readableReason: "Two-step verification password is required for this account."
        };
    }

    if (rawCode.includes("PASSWORD_HASH_INVALID")) {
        return {
            category: "PASSWORD_HASH_INVALID",
            isFlood: false,
            readableReason: "Incorrect two-step verification password."
        };
    }

    if (rawCode.includes("AUTH_RESTART")) {
        return {
            category: "AUTH_RESTART",
            isFlood: false,
            readableReason: "Telegram requested an authentication restart (AUTH_RESTART)."
        };
    }

    if (rawCode.includes("UPDATE_APP_TO_LOGIN")) {
        return {
            category: "UPDATE_APP_TO_LOGIN",
            isFlood: false,
            readableReason:
                "Telegram requires logging in via an updated official Telegram client for this account (UPDATE_APP_TO_LOGIN)."
        };
    }

    const migrateDc = extractMigrateDc(err);
    if (migrateDc) {
        return {
            category: "DC_MIGRATE",
            isFlood: false,
            migrateDc,
            readableReason: `Telegram data center migration to DC ${migrateDc} failed.`
        };
    }

    if (rawCode.includes("PHONE_NUMBER_BANNED")) {
        return {
            category: "OTHER",
            isFlood: false,
            readableReason: "This phone number is banned by Telegram."
        };
    }

    if (rawCode.includes("PHONE_NUMBER_UNOCCUPIED")) {
        return {
            category: "OTHER",
            isFlood: false,
            readableReason: "No Telegram account is registered on this phone number."
        };
    }

    if (rawCode.includes("PHONE_NUMBER_APP_SIGNUP_REQUIRED")) {
        return {
            category: "OTHER",
            isFlood: false,
            readableReason: "Please sign up or verify this number in the official Telegram app first."
        };
    }

    if (rawCode.includes("SMS_CODE_CREATE_FAILED")) {
        return {
            category: "OTHER",
            isFlood: false,
            readableReason: "Telegram could not deliver an SMS to this carrier right now."
        };
    }

    if (/timed out|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN/i.test(rawCode)) {
        return {
            category: "NETWORK_TIMEOUT",
            isFlood: false,
            readableReason: "Network connection to Telegram timed out. Please try again."
        };
    }

    if (/RPC_CALL_FAIL|INTERNAL|502|503|504/i.test(rawCode)) {
        return {
            category: "SERVER_ERROR",
            isFlood: false,
            readableReason: "Telegram servers are temporarily unavailable. Please try again shortly."
        };
    }

    return {
        category: "OTHER",
        isFlood: false,
        readableReason: rawCode
    };
}
