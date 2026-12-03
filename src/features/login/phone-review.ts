import { Button } from "telegram/tl/custom/button";
import { getCountryByIso } from "./country";
import { NormalizedPhoneResult } from "./phone-parser";

export interface PhoneReviewCard {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}

export function buildPhoneReviewCard(
    parsed: NormalizedPhoneResult,
    nonce: string
): PhoneReviewCard {
    const meta = getCountryByIso(parsed.countryIso);
    const countryLine = meta
        ? `${meta.flag} ${meta.name} (+${meta.callingCode})`
        : parsed.countryCode
          ? `🌍 International (+${parsed.countryCode})`
          : "🌍 International";

    const lines = [
        "📱 **CONFIRM YOUR PHONE NUMBER**",
        "━━━━━━━━━━━━━━━━━━━━━━",
        `• **Country:** ${countryLine}`,
        `• **Phone number:** \`${parsed.masked || "••••"}\``
    ];

    if (parsed.countryConflict && meta) {
        lines.push(
            "",
            `ℹ️ _Detected international prefix for ${meta.flag} ${meta.name} (+${meta.callingCode})._`
        );
    }

    if (parsed.sharedRegionOptions && parsed.sharedRegionOptions.length > 1 && parsed.countryCode) {
        lines.push(
            "",
            `ℹ️ _Calling code +${parsed.countryCode} is shared across multiple regions. Tap **Change Country** if you want to pick a different region._`
        );
    }

    lines.push("", "Is this the correct number?");

    const buttons = [
        [Button.inline("✅ Continue", Buffer.from(`auth_confirm:${nonce}`))],
        [
            Button.inline("✏️ Change Number", Buffer.from(`auth_change_num:${nonce}`)),
            Button.inline("🌍 Change Country", Buffer.from(`auth_change_country:${nonce}`))
        ],
        [Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]
    ];

    return {
        text: lines.join("\n"),
        buttons
    };
}
