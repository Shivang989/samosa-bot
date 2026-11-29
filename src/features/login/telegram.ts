import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import { computeCheck } from "telegram/Password";
import { ENV } from "../../config/env";

export interface MappedAuthError {
    isFlood: boolean;
    waitSeconds?: number;
    readableReason: string;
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

export function mapTelegramAuthError(err: unknown): MappedAuthError {
    const rawObj = err as { errorMessage?: string; message?: string };
    const rawCode = String(rawObj?.errorMessage || rawObj?.message || "UNKNOWN_ERROR").trim();

    const floodMatch = rawCode.match(/(?:FLOOD_WAIT_|PHONE_CODE_FLOOD_|PHONE_PASSWORD_FLOOD_)(\d+)/i);
    if (floodMatch) {
        return {
            isFlood: true,
            waitSeconds: Number(floodMatch[1]),
            readableReason: "Too many verification attempts."
        };
    }

    if (rawCode.includes("PHONE_NUMBER_INVALID")) {
        return { isFlood: false, readableReason: "Invalid phone number (PHONE_NUMBER_INVALID)." };
    }
    if (rawCode.includes("PHONE_NUMBER_BANNED")) {
        return { isFlood: false, readableReason: "This phone number is banned by Telegram." };
    }
    if (rawCode.includes("PHONE_NUMBER_UNOCCUPIED")) {
        return { isFlood: false, readableReason: "No Telegram account is registered on this number." };
    }
    if (rawCode.includes("PHONE_NUMBER_APP_SIGNUP_REQUIRED")) {
        return { isFlood: false, readableReason: "Verify this number in the official Telegram app first." };
    }
    if (rawCode.includes("SMS_CODE_CREATE_FAILED")) {
        return { isFlood: false, readableReason: "Telegram could not send SMS to this carrier right now." };
    }

    return { isFlood: false, readableReason: rawCode };
}

export async function createLoginClient(): Promise<TelegramClient> {
    const client = new TelegramClient(
        new StringSession(""),
        ENV.API_ID,
        ENV.API_HASH,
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
    return client;
}

export async function requestTelegramOtp(
    client: TelegramClient,
    e164Phone: string
): Promise<{ phoneCodeHash: string; isCodeViaApp: boolean }> {
    const res = await withTimeout(
        client.sendCode({ apiId: ENV.API_ID, apiHash: ENV.API_HASH }, e164Phone),
        20_000,
        "Telegram took too long to respond to code request."
    );

    if (!res?.phoneCodeHash) {
        throw new Error("Telegram did not return a verification hash.");
    }

    return {
        phoneCodeHash: res.phoneCodeHash,
        isCodeViaApp: Boolean(res.isCodeViaApp)
    };
}

export async function resendTelegramOtp(
    client: TelegramClient,
    e164Phone: string,
    phoneCodeHash: string
): Promise<{ phoneCodeHash?: string; timeoutSeconds?: number }> {
    const resent: any = await client.invoke(
        new Api.auth.ResendCode({
            phoneNumber: e164Phone,
            phoneCodeHash
        })
    );

    return {
        phoneCodeHash: resent?.phoneCodeHash ? String(resent.phoneCodeHash) : undefined,
        timeoutSeconds: resent?.timeout ? Number(resent.timeout) : undefined
    };
}

export async function verifyTelegramOtp(
    client: TelegramClient,
    e164Phone: string,
    phoneCodeHash: string,
    otpDigits: string
): Promise<void> {
    await client.invoke(
        new Api.auth.SignIn({
            phoneNumber: e164Phone,
            phoneCodeHash,
            phoneCode: otpDigits
        })
    );
}

export async function fetchTwoFaHint(client: TelegramClient): Promise<string> {
    try {
        const info = await client.invoke(new Api.account.GetPassword());
        return info?.hint ? String(info.hint) : "None";
    } catch {
        return "None";
    }
}

export async function verifyTelegramTwoFa(
    client: TelegramClient,
    password: string
): Promise<void> {
    const passwordInfo = await client.invoke(new Api.account.GetPassword());
    const srpCheck = await computeCheck(passwordInfo, password);
    await client.invoke(
        new Api.auth.CheckPassword({
            password: srpCheck
        })
    );
}
