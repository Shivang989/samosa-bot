import { Button } from "telegram/tl/custom/button";
import { OtpDeliveryDetails } from "./code-delivery";
import { formatRemainingTime } from "./errors";

export interface OtpScreenOutput {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}

export function formatMaskedKeypadInput(buffer: string, expectedLength?: number): string {
    const entered = buffer.length;
    if (expectedLength && expectedLength > 0) {
        const filled = "•".repeat(Math.min(entered, expectedLength));
        const empty = "▫".repeat(Math.max(0, expectedLength - entered));
        return `${filled}${empty} (${entered}/${expectedLength})`;
    }
    if (entered === 0) {
        return "None entered";
    }
    return `${"•".repeat(entered)} (${entered} digit${entered === 1 ? "" : "s"})`;
}

export function buildOtpVerificationScreen(params: {
    maskedPhone: string;
    delivery: OtpDeliveryDetails;
    keypadBuffer: string;
    nonce: string;
    resendAvailableAt?: number;
    resent?: boolean;
    statusBanner?: string;
}): OtpScreenOutput {
    const {
        maskedPhone,
        delivery,
        keypadBuffer,
        nonce,
        resendAvailableAt,
        resent,
        statusBanner
    } = params;

    const header = resent
        ? "✅ **Login Code Resent**\nCheck your Telegram and enter your code."
        : "Check your Telegram and enter your code.";

    const lines = [
        header,
        "━━━━━━━━━━━━━━━━━━━━━━",
        `• **Account:** \`${maskedPhone}\``,
        `• **Delivery:** ${delivery.label}`,
        "",
        delivery.instructions
    ];

    if (delivery.codeLength) {
        lines.push("", `• **Expected Length:** ${delivery.codeLength} digits`);
    }

    if (delivery.canResend && delivery.nextChannelLabel) {
        const remainingSec =
            resendAvailableAt && resendAvailableAt > Date.now()
                ? Math.ceil((resendAvailableAt - Date.now()) / 1000)
                : delivery.timeoutSeconds;
        const timing =
            remainingSec && remainingSec > 0
                ? ` (available in ${formatRemainingTime(remainingSec)})`
                : " (ready now)";
        lines.push(`• **Alternate Delivery:** ${delivery.nextChannelLabel}${timing}`);
    }

    if (statusBanner) {
        lines.push("", `⚠️ ${statusBanner}`);
    }

    if (delivery.isNumeric) {
        lines.push(
            "",
            `🔢 **Entered Code:** \`${formatMaskedKeypadInput(keypadBuffer, delivery.codeLength)}\``,
            "_Use the keypad below or send the code directly in this chat._"
        );
    } else {
        lines.push("", "_Send the verification word or phrase in this chat._");
    }

    const buttons: ReturnType<typeof Button.inline>[][] = [];

    if (delivery.isNumeric) {
        buttons.push([
            Button.inline("1", Buffer.from(`auth_kp:${nonce}:1`)),
            Button.inline("2", Buffer.from(`auth_kp:${nonce}:2`)),
            Button.inline("3", Buffer.from(`auth_kp:${nonce}:3`))
        ]);
        buttons.push([
            Button.inline("4", Buffer.from(`auth_kp:${nonce}:4`)),
            Button.inline("5", Buffer.from(`auth_kp:${nonce}:5`)),
            Button.inline("6", Buffer.from(`auth_kp:${nonce}:6`))
        ]);
        buttons.push([
            Button.inline("7", Buffer.from(`auth_kp:${nonce}:7`)),
            Button.inline("8", Buffer.from(`auth_kp:${nonce}:8`)),
            Button.inline("9", Buffer.from(`auth_kp:${nonce}:9`))
        ]);
        buttons.push([
            Button.inline("Delete Last", Buffer.from(`auth_kp:${nonce}:back`)),
            Button.inline("0", Buffer.from(`auth_kp:${nonce}:0`)),
            Button.inline("Clear", Buffer.from(`auth_kp:${nonce}:clear`))
        ]);
        buttons.push([
            Button.inline("Submit", Buffer.from(`auth_kp:${nonce}:submit`)),
            Button.inline("Cancel", Buffer.from("auth_cancel"))
        ]);
    } else {
        buttons.push([Button.inline("Cancel", Buffer.from("auth_cancel"))]);
    }

    if (delivery.canResend) {
        buttons.push([Button.inline("🔄 Resend Code", Buffer.from(`auth_resend:${nonce}`))]);
    }

    return {
        text: lines.join("\n"),
        buttons
    };
}

export function applyKeypadAction(
    currentBuffer: string,
    action: string,
    maxLength?: number
): { buffer: string; submitted: boolean } {
    const limit = maxLength && maxLength > 0 ? maxLength : 8;
    if (/^\d$/.test(action)) {
        if (currentBuffer.length >= limit) {
            return { buffer: currentBuffer, submitted: false };
        }
        return { buffer: `${currentBuffer}${action}`, submitted: false };
    }
    if (action === "back") {
        return { buffer: currentBuffer.slice(0, -1), submitted: false };
    }
    if (action === "clear") {
        return { buffer: "", submitted: false };
    }
    if (action === "submit") {
        return { buffer: currentBuffer, submitted: true };
    }
    return { buffer: currentBuffer, submitted: false };
}
