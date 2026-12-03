import { Api } from "telegram";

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
    | "SMS_WORD"
    | "SMS_PHRASE"
    | "UNKNOWN";

export interface OtpDeliveryDetails {
    channel: OtpDeliveryChannel;
    label: string;
    instructions: string;
    isNumeric: boolean;
    codeLength?: number;
    beginningHint?: string;
    emailPattern?: string;
    fragmentUrl?: string;
    nextChannelLabel?: string;
    timeoutSeconds?: number;
    canResend: boolean;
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

function extractValidCodeLength(rawLength: unknown): number | undefined {
    const n = Number(rawLength);
    if (Number.isInteger(n) && n >= 3 && n <= 12) {
        return n;
    }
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
    const codeLength = extractValidCodeLength(codeType?.length);

    if (codeType instanceof Api.auth.SentCodeTypeApp || cls === "auth.SentCodeTypeApp" || cls === "SentCodeTypeApp") {
        return {
            channel: "APP",
            label: "Telegram App (Service Notification)",
            instructions:
                "Telegram has sent your verification code to your **Telegram app** on another logged-in device.\n\nPlease open Telegram and check your service messages.",
            isNumeric: true,
            codeLength,
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeSmsWord || cls.includes("SentCodeTypeSmsWord")) {
        const beginningHint = codeType?.beginning ? String(codeType.beginning) : undefined;
        return {
            channel: "SMS_WORD",
            label: "SMS Secret Word",
            instructions: beginningHint
                ? `Telegram sent a verification **word** via SMS starting with \`${beginningHint}\`. Send that word as a text reply.`
                : "Telegram sent a verification **word** via SMS. Send that word as a text reply.",
            isNumeric: false,
            beginningHint,
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeSmsPhrase || cls.includes("SentCodeTypeSmsPhrase")) {
        const beginningHint = codeType?.beginning ? String(codeType.beginning) : undefined;
        return {
            channel: "SMS_PHRASE",
            label: "SMS Secret Phrase",
            instructions: beginningHint
                ? `Telegram sent a verification **phrase** via SMS starting with \`${beginningHint}\`. Send that phrase as a text reply.`
                : "Telegram sent a verification **phrase** via SMS. Send that phrase as a text reply.",
            isNumeric: false,
            beginningHint,
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeSms || cls.includes("SentCodeTypeSms")) {
        return {
            channel: "SMS",
            label: "SMS Text Message",
            instructions:
                "Telegram indicates that your verification code was sent by **SMS**.\n\nPlease check the SMS inbox associated with your phone number.",
            isNumeric: true,
            codeLength,
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeCall || cls.includes("SentCodeTypeCall")) {
        return {
            channel: "CALL",
            label: "Automated Voice Call",
            instructions:
                "Telegram is placing an **automated voice call** to your phone number. Answer it to hear your verification code.",
            isNumeric: true,
            codeLength,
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
            instructions:
                "Check your recent incoming call log for the Telegram verification call and enter the requested digits.",
            isNumeric: true,
            codeLength,
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeEmailCode || cls.includes("SentCodeTypeEmailCode")) {
        const emailPattern = codeType?.emailPattern ? String(codeType.emailPattern) : undefined;
        const patternDisplay = emailPattern ? `\`${emailPattern}\`` : "your registered login email";
        return {
            channel: "EMAIL",
            label: emailPattern ? `Email Verification (${emailPattern})` : "Email Verification",
            instructions: `Telegram has selected **email verification**.\n\nCheck the email address shown by Telegram: ${patternDisplay}`,
            isNumeric: true,
            codeLength,
            emailPattern,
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
            isNumeric: false,
            nextChannelLabel,
            timeoutSeconds,
            canResend: false
        };
    }

    if (codeType instanceof Api.auth.SentCodeTypeFragmentSms || cls.includes("FragmentSms")) {
        const fragmentUrl = codeType?.url ? String(codeType.url) : "https://fragment.com";
        return {
            channel: "FRAGMENT_SMS",
            label: "Fragment Anonymous Number Verification",
            instructions: `This number uses **Fragment** verification. Retrieve your login code via **${fragmentUrl}**.`,
            isNumeric: true,
            codeLength,
            fragmentUrl,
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
                "Telegram requires official mobile app verification for this number. Log into the official Telegram mobile app first so future codes arrive in-app.",
            isNumeric: true,
            codeLength,
            nextChannelLabel,
            timeoutSeconds,
            canResend
        };
    }

    return {
        channel: "UNKNOWN",
        label: "Telegram Verification",
        instructions:
            "Telegram has initiated verification for your account. Check your active Telegram app sessions or phone notifications for the verification code.",
        isNumeric: true,
        codeLength,
        nextChannelLabel,
        timeoutSeconds,
        canResend
    };
}
