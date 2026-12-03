import { TelegramClient } from "telegram";
import { logger } from "../../core/logger";
import { inspectSentCodeDelivery, OtpDeliveryDetails } from "./code-delivery";
import { extractMigrateDc } from "./errors";
import { getAuthProvider, validateApiCredentials } from "./provider";

export interface SendOtpResult {
    phoneCodeHash: string;
    isCodeViaApp: boolean;
    delivery: OtpDeliveryDetails;
    alreadyAuthorized?: boolean;
}

export async function createLoginClient(): Promise<TelegramClient> {
    return getAuthProvider().createClient();
}

export async function requestTelegramOtp(
    client: TelegramClient,
    e164Phone: string
): Promise<SendOtpResult> {
    const provider = getAuthProvider();
    const { apiId, apiHash } = validateApiCredentials();

    let dcMigrations = 0;
    let authRestarts = 0;

    while (true) {
        try {
            const res = await provider.sendCode(client, {
                phoneNumber: e164Phone,
                apiId,
                apiHash
            });

            if (res?.className === "auth.SentCodeSuccess") {
                return {
                    phoneCodeHash: "",
                    isCodeViaApp: false,
                    alreadyAuthorized: true,
                    delivery: {
                        channel: "APP",
                        label: "Authorized",
                        instructions: "Account authorized immediately.",
                        isNumeric: true,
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
                logger.info("login_code_request", "switching_dc_for_send_code", {
                    newDc: migrateDc,
                    attempt: dcMigrations
                });
                await provider.switchDc(client, migrateDc);
                continue;
            }

            const rawMsg = String((err as any)?.errorMessage || (err as any)?.message || "");
            if (rawMsg.includes("AUTH_RESTART") && authRestarts < 1) {
                authRestarts += 1;
                logger.info("login_code_request", "retrying_send_code_after_auth_restart", {
                    attempt: authRestarts
                });
                continue;
            }

            throw err;
        }
    }
}

export async function verifyTelegramOtp(
    client: TelegramClient,
    e164Phone: string,
    phoneCodeHash: string,
    otpCode: string
): Promise<void> {
    if (!phoneCodeHash || !phoneCodeHash.trim()) {
        throw new Error("PHONE_CODE_HASH_EMPTY");
    }
    await getAuthProvider().signIn(client, {
        phoneNumber: e164Phone,
        phoneCodeHash,
        phoneCode: otpCode
    });
}
