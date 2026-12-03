import { TelegramClient } from "telegram";
import { inspectSentCodeDelivery, OtpDeliveryDetails } from "./code-delivery";
import { formatRemainingTime } from "./errors";
import { getAuthProvider } from "./provider";
import { ActiveLoginSession } from "./state";

export interface ResendAttemptOutcome {
    status: "RESENT" | "ALREADY_AUTHORIZED" | "WAIT_TIMEOUT" | "NOT_PERMITTED";
    waitSeconds?: number;
    message: string;
    phoneCodeHash?: string;
    delivery?: OtpDeliveryDetails;
}

export async function attemptResendVerificationCode(
    session: ActiveLoginSession,
    client: TelegramClient
): Promise<ResendAttemptOutcome> {
    if (!session.delivery?.canResend || !session.delivery.nextChannelLabel) {
        return {
            status: "NOT_PERMITTED",
            message:
                "Telegram does not permit switching to an alternate delivery method for this request. Please check your active Telegram app session or wait and restart login."
        };
    }

    if (session.resendAvailableAt && Date.now() < session.resendAvailableAt) {
        const remaining = Math.ceil((session.resendAvailableAt - Date.now()) / 1000);
        return {
            status: "WAIT_TIMEOUT",
            waitSeconds: remaining,
            message: `Please wait ${formatRemainingTime(remaining)} before requesting ${session.delivery.nextChannelLabel}.`
        };
    }

    if (!session.e164Phone || !session.phoneCodeHash) {
        return {
            status: "NOT_PERMITTED",
            message: "Verification session details are incomplete. Please restart login."
        };
    }

    const resent = await getAuthProvider().resendCode(client, {
        phoneNumber: session.e164Phone,
        phoneCodeHash: session.phoneCodeHash
    });

    if (resent?.className === "auth.SentCodeSuccess") {
        return {
            status: "ALREADY_AUTHORIZED",
            message: "Authorized immediately."
        };
    }

    const newDelivery = inspectSentCodeDelivery(resent);
    return {
        status: "RESENT",
        message: `Verification code resent via ${newDelivery.label}.`,
        phoneCodeHash: resent?.phoneCodeHash ? String(resent.phoneCodeHash) : session.phoneCodeHash,
        delivery: newDelivery
    };
}
