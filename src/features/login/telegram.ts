import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import { computeCheck } from "telegram/Password";
import { ENV } from "../../config/env";
import { logger } from "../../core/logger";

export type OtpDeliveryChannel =
    | "APP"
    | "SMS"
    | "CALL"
    | "FLASH_CALL"
    | "MISSED_CALL"
    | "EMAIL"
    | "EMAIL_SETUP_REQUIRED"
    | "FRAGMENT_SMS"
    | "FIREBASE_SMS"
    | "UNKNOWN";

export interface OtpDeliveryDetails {
    channel: OtpDeliveryChannel;
    label: string;
    instructions: string;
    nextChannelLabel?: string;
    timeoutSeconds?: number;
    canResend: boolean;
}

export interface SendOtpResult {
    phoneCodeHash: string;
    isCodeViaApp: boolean;
    delivery: OtpDeliveryDetails;
    alreadyAuthorized?: boolean;
}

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

export function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
        promise.then(
            (val) => {
                clearTimeout(timer);
                resolve(val);
            },
            (err) => {
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

export function formatRemainingTime(totalSeconds: number): string {
    const secs = Math.max(1, Math.ceil(totalSeconds));
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function validateTelegramApiCredentials(): { apiId: number; apiHash: string } {
    const apiId = Number(ENV.API_ID);
    const apiHash = String(ENV.API_HASH || "").trim();
    if (!Number.isInteger(apiId) || apiId <= 0 || !apiHash || apiHash.includes(":")) {
        throw new Error("API_ID_INVALID: Telegram user API credentials (API_ID / API_HASH) are invalid or misconfigured.");
    }
    return { apiId, apiHash };
}

function describeNextCodeType(nextType: any): string | undefined {
    if (!nextType) return undefined;
    const cls = String(nextType.className || "");
    if (nextType instanceof Api.auth.CodeTypeSms || cls.includes("CodeTypeSms")) return "SMS";
    if (nextType instanceof Api.auth.CodeTypeCall || cls.includes("CodeTypeCall")) return "Phone Call";
    if (nextType instanceof Api.auth.CodeTypeFlashCall || cls.includes("CodeTypeFlashCall")) return "Flash Call";
    if (nextType instanceof Api.auth.CodeTypeMissedCall || cls.includes("CodeTypeMissedCall")) return "Missed Call";
    if (nextType instanceof Api.auth.CodeTypeFragmentSms || cls.includes("CodeTypeFragmentSms")) return "Fragment SMS";
    return undefined;
}

export function inspectSentCodeDelivery(sentCode: any): OtpDeliveryDetails {
    const codeType = sentCode?.type;
    const cls = String(codeType?.className || "");
    const nextChannelLabel = describeNextCodeType(sentCode?.nextType);
    const timeoutSeconds =
        typeof sentCode?.timeout === "number" && sentCode.timeout > 0
            ? Math.floor(sentCode.timeout)
            : undefined;
    const canResend = Boolean(nextChannelLabel);

    if (codeType instanceof Api.auth.SentCodeTypeApp || cls === "auth.SentCodeTypeApp" || cls === "SentCodeTypeApp") {
        return {
            channel: "APP",
            label: "Telegram App (In-App Service Notification)",
            instructions:
                "Open the official **Telegram** app on a device where you are already logged in and copy the login code from the **Telegram** service chat.",
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (
        codeType instanceof Api.auth.SentCodeTypeSms ||
        codeType instanceof Api.auth.SentCodeTypeSmsWord ||
        codeType instanceof Api.auth.SentCodeTypeSmsPhrase ||
        cls.includes("SentCodeTypeSms")
    ) {
        return {
            channel: "SMS",
            label: "SMS Text Message",
            instructions: "Check your phone's **SMS inbox** for the verification code sent by Telegram.",
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeCall || cls.includes("SentCodeTypeCall")) {
        return {
            channel: "CALL",
            label: "Automated Voice Call",
            instructions: "Answer the incoming automated phone call from Telegram to hear your verification code.",
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (
        codeType instanceof Api.auth.SentCodeTypeFlashCall ||
        codeType instanceof Api.auth.SentCodeTypeMissedCall ||
        cls.includes("FlashCall") ||
        cls.includes("MissedCall")
    ) {
        return {
            channel: "MISSED_CALL",
            label: "Verification Phone Call",
            instructions: "Check your recent incoming call log for the Telegram verification call and enter the requested digits.",
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeEmailCode || cls.includes("SentCodeTypeEmailCode")) {
        const pattern = codeType?.emailPattern ? ` (${String(codeType.emailPattern)})` : "";
        return {
            channel: "EMAIL",
            label: `Login Email${pattern}`,
            instructions: `Check your registered **email inbox**${pattern} for the verification code from Telegram.`,
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (
        codeType instanceof Api.auth.SentCodeTypeSetUpEmailRequired ||
        cls.includes("SetUpEmailRequired")
    ) {
        return {
            channel: "EMAIL_SETUP_REQUIRED",
            label: "Login Email Setup Required",
            instructions:
                "Telegram requires you to configure a login email in the official Telegram app before signing in here.",
            nextChannelLabel,
            timeoutSeconds,
            canResend: false
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeFragmentSms || cls.includes("FragmentSms")) {
        const url = codeType?.url ? String(codeType.url) : "fragment.com";
        return {
            channel: "FRAGMENT_SMS",
            label: "Fragment Anonymous Number Verification",
            instructions: `This number uses Fragment verification. Retrieve your login code via **${url}**.`,
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeFirebaseSms || cls.includes("FirebaseSms")) {
        return {
            channel: "FIREBASE_SMS",
            label: "Official App Firebase Verification",
            instructions:
                "Telegram requires mobile app Firebase verification for this request. Log into the official Telegram mobile app first so future codes arrive in-app.",
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    return {
        channel: "UNKNOWN",
        label: "Telegram Verification",
        instructions: "Check your active Telegram app sessions or phone notifications for the verification code.",
        nextChannelLabel,
        timeoutSeconds,
        canResend
    };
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
    const rawObj = err as { errorMessage?: string; message?: string };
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
        return {
            category: "PHONE_NUMBER_FLOOD",
            isFlood: true,
            readableReason:
                "Telegram has temporarily restricted verification code requests for this phone number due to too many attempts. Please wait before trying again."
        };
    }

    const passwordFloodMatch = rawCode.match(/PHONE_PASSWORD_FLOOD(?:_(\d+))?/i);
    if (passwordFloodMatch) {
        return {
            category: "PHONE_PASSWORD_FLOOD",
            isFlood: true,
            waitSeconds: passwordFloodMatch[1] ? Number(passwordFloodMatch[1]) : undefined,
            readableReason:
                "Telegram has temporarily restricted two-step verification password attempts on this account. Please wait before trying again."
        };
    }

    const floodMatch = rawCode.match(/(?:FLOOD_WAIT_|PHONE_CODE_FLOOD_)(\d+)/i);
    if (floodMatch) {
        return {
            category: "PHONE_NUMBER_FLOOD",
            isFlood: true,
            waitSeconds: Number(floodMatch[1]),
            readableReason: "Too many verification attempts."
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

export async function createLoginClient(): Promise<TelegramClient> {
    const { apiId, apiHash } = validateTelegramApiCredentials();

    const client = new TelegramClient(
        new StringSession(""),
        apiId,
        apiHash,
        {
            connectionRetries: 3,
            autoReconnect: false,
            useWSS: false
        }
    );

    await withTimeout(
        client.connect(),
        20_000,
        "Connection to Telegram timed out. Please try again."
    );

    if (!client.connected) {
        throw new Error("Telegram user client failed to establish an active connection.");
    }

    return client;
}

export async function requestTelegramOtp(
    client: TelegramClient,
    e164Phone: string
): Promise<SendOtpResult> {
    const { apiId, apiHash } = validateTelegramApiCredentials();

    if (!client.connected) {
        await withTimeout(
            client.connect(),
            20_000,
            "Connection to Telegram timed out. Please try again."
        );
    }

    let dcMigrations = 0;
    let authRestarts = 0;

    while (true) {
        try {
            const res: any = await withTimeout(
                client.invoke(
                    new Api.auth.SendCode({
                        phoneNumber: e164Phone,
                        apiId,
                        apiHash,
                        settings: new Api.CodeSettings({
                            allowFlashcall: false,
                            currentNumber: false,
                            allowAppHash: false,
                            allowMissedCall: false,
                            allowFirebase: false
                        })
                    })
                ),
                20_000,
                "Telegram took too long to respond to code request."
            );

            if (res instanceof Api.auth.SentCodeSuccess || res?.className === "auth.SentCodeSuccess") {
                return {
                    phoneCodeHash: "",
                    isCodeViaApp: false,
                    alreadyAuthorized: true,
                    delivery: {
                        channel: "APP",
                        label: "Authorized",
                        instructions: "Account authorized immediately.",
                        canResend: false
                    }
                };
            }

            if (!res?.phoneCodeHash) {
                throw new Error("PHONE_CODE_HASH_EMPTY: Telegram did not return a verification hash.");
            }

            const delivery = inspectSentCodeDelivery(res);
            return {
                phoneCodeHash: String(res.phoneCodeHash),
                isCodeViaApp: delivery.channel === "APP",
                delivery
            };
        } catch (err: unknown) {
            const migrateDc = extractMigrateDc(err);
            if (migrateDc && dcMigrations < 2) {
                dcMigrations += 1;
                logger.info("login_telegram", "switching_dc_for_send_code", { newDc: migrateDc, attempt: dcMigrations });
                await withTimeout(
                    client._switchDC(migrateDc),
                    15_000,
                    `Data center migration to DC ${migrateDc} timed out.`
                );
                continue;
            }

            const rawMsg = String((err as any)?.errorMessage || (err as any)?.message || "");
            if (rawMsg.includes("AUTH_RESTART") && authRestarts < 1) {
                authRestarts += 1;
                logger.info("login_telegram", "retrying_send_code_after_auth_restart", { attempt: authRestarts });
                continue;
            }

            throw err;
        }
    }
}

export async function resendTelegramOtp(
    client: TelegramClient,
    e164Phone: string,
    phoneCodeHash: string
): Promise<{ phoneCodeHash?: string; delivery?: OtpDeliveryDetails; alreadyAuthorized?: boolean }> {
    const resent: any = await withTimeout(
        client.invoke(
            new Api.auth.ResendCode({
                phoneNumber: e164Phone,
                phoneCodeHash
            })
        ),
        20_000,
        "Telegram took too long to resend the verification code."
    );

    if (resent instanceof Api.auth.SentCodeSuccess || resent?.className === "auth.SentCodeSuccess") {
        return { alreadyAuthorized: true };
    }

    const delivery = inspectSentCodeDelivery(resent);
    return {
        phoneCodeHash: resent?.phoneCodeHash ? String(resent.phoneCodeHash) : undefined,
        delivery
    };
}

export async function verifyTelegramOtp(
    client: TelegramClient,
    e164Phone: string,
    phoneCodeHash: string,
    otpDigits: string
): Promise<void> {
    if (!phoneCodeHash || !phoneCodeHash.trim()) {
        throw new Error("PHONE_CODE_HASH_EMPTY");
    }

    await withTimeout(
        client.invoke(
            new Api.auth.SignIn({
                phoneNumber: e164Phone,
                phoneCodeHash,
                phoneCode: otpDigits
            })
        ),
        20_000,
        "Verification request to Telegram timed out."
    );
}

export async function fetchTwoFaHint(client: TelegramClient): Promise<string> {
    try {
        const info = await withTimeout(
            client.invoke(new Api.account.GetPassword()),
            15_000,
            "Fetching 2FA hint timed out."
        );
        return info?.hint ? String(info.hint) : "None";
    } catch {
        return "None";
    }
}

export async function verifyTelegramTwoFa(
    client: TelegramClient,
    password: string
): Promise<void> {
    const passwordInfo = await withTimeout(
        client.invoke(new Api.account.GetPassword()),
        15_000,
        "Fetching 2FA parameters timed out."
    );
    const srpCheck = await computeCheck(passwordInfo, password);
    await withTimeout(
        client.invoke(
            new Api.auth.CheckPassword({
                password: srpCheck
            })
        ),
        20_000,
        "Two-step verification timed out."
    );
}
