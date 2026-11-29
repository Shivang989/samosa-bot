export interface NormalizedPhoneResult {
    valid: boolean;
    e164?: string;
    masked?: string;
    countryCode?: string;
    error?: string;
}

interface CountryDialRule {
    code: string;
    minNational: number;
    maxNational: number;
    stripTrunkZero: boolean;
}

const COUNTRY_RULES: CountryDialRule[] = [
    { code: "1", minNational: 10, maxNational: 10, stripTrunkZero: false },
    { code: "7", minNational: 10, maxNational: 10, stripTrunkZero: false },
    { code: "20", minNational: 9, maxNational: 10, stripTrunkZero: true },
    { code: "27", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "30", minNational: 10, maxNational: 10, stripTrunkZero: false },
    { code: "31", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "32", minNational: 8, maxNational: 9, stripTrunkZero: true },
    { code: "33", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "34", minNational: 9, maxNational: 9, stripTrunkZero: false },
    { code: "36", minNational: 8, maxNational: 9, stripTrunkZero: true },
    { code: "39", minNational: 9, maxNational: 11, stripTrunkZero: false },
    { code: "40", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "41", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "43", minNational: 7, maxNational: 13, stripTrunkZero: true },
    { code: "44", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "45", minNational: 8, maxNational: 8, stripTrunkZero: false },
    { code: "46", minNational: 7, maxNational: 10, stripTrunkZero: true },
    { code: "47", minNational: 8, maxNational: 8, stripTrunkZero: false },
    { code: "48", minNational: 9, maxNational: 9, stripTrunkZero: false },
    { code: "49", minNational: 7, maxNational: 12, stripTrunkZero: true },
    { code: "51", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "52", minNational: 10, maxNational: 10, stripTrunkZero: false },
    { code: "54", minNational: 10, maxNational: 11, stripTrunkZero: true },
    { code: "55", minNational: 10, maxNational: 11, stripTrunkZero: true },
    { code: "56", minNational: 9, maxNational: 9, stripTrunkZero: false },
    { code: "57", minNational: 10, maxNational: 10, stripTrunkZero: false },
    { code: "58", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "60", minNational: 9, maxNational: 10, stripTrunkZero: true },
    { code: "61", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "62", minNational: 9, maxNational: 12, stripTrunkZero: true },
    { code: "63", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "64", minNational: 8, maxNational: 10, stripTrunkZero: true },
    { code: "65", minNational: 8, maxNational: 8, stripTrunkZero: false },
    { code: "66", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "81", minNational: 9, maxNational: 10, stripTrunkZero: true },
    { code: "82", minNational: 9, maxNational: 10, stripTrunkZero: true },
    { code: "84", minNational: 9, maxNational: 10, stripTrunkZero: true },
    { code: "86", minNational: 11, maxNational: 11, stripTrunkZero: true },
    { code: "90", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "91", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "92", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "93", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "94", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "95", minNational: 8, maxNational: 10, stripTrunkZero: true },
    { code: "98", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "212", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "213", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "216", minNational: 8, maxNational: 8, stripTrunkZero: false },
    { code: "218", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "221", minNational: 9, maxNational: 9, stripTrunkZero: false },
    { code: "225", minNational: 10, maxNational: 10, stripTrunkZero: false },
    { code: "233", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "234", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "237", minNational: 9, maxNational: 9, stripTrunkZero: false },
    { code: "243", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "251", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "254", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "255", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "256", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "260", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "263", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "351", minNational: 9, maxNational: 9, stripTrunkZero: false },
    { code: "353", minNational: 7, maxNational: 9, stripTrunkZero: true },
    { code: "358", minNational: 6, maxNational: 10, stripTrunkZero: true },
    { code: "380", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "420", minNational: 9, maxNational: 9, stripTrunkZero: false },
    { code: "852", minNational: 8, maxNational: 8, stripTrunkZero: false },
    { code: "880", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "886", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "966", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "971", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "972", minNational: 9, maxNational: 9, stripTrunkZero: true },
    { code: "974", minNational: 8, maxNational: 8, stripTrunkZero: false },
    { code: "977", minNational: 10, maxNational: 10, stripTrunkZero: true },
    { code: "998", minNational: 9, maxNational: 9, stripTrunkZero: true }
];

const SORTED_COUNTRY_RULES = [...COUNTRY_RULES].sort((a, b) => b.code.length - a.code.length);

export function maskPhoneNumber(e164: string): string {
    const clean = String(e164 || "").trim();
    if (clean.length <= 6) return "***";
    const prefix = clean.slice(0, 4);
    const suffix = clean.slice(-4);
    const stars = "*".repeat(Math.max(3, clean.length - 8));
    return `${prefix}${stars}${suffix}`;
}

export function normalizeInternationalPhone(rawInput: string): NormalizedPhoneResult {
    const cleaned = String(rawInput || "")
        .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
        .replace(/[\s\-().]/g, "")
        .trim();

    if (!cleaned) {
        return { valid: false, error: "Phone number cannot be empty." };
    }

    if (!/^\+?\d+$/.test(cleaned)) {
        return {
            valid: false,
            error: "Send digits only with your country code (e.g., +2376XXXXXXXX or +919876543210)."
        };
    }

    let hasExplicitPlus = cleaned.startsWith("+");
    let digits = hasExplicitPlus ? cleaned.slice(1) : cleaned;

    if (!hasExplicitPlus) {
        if (digits.startsWith("00") && digits.length > 4) {
            digits = digits.slice(2);
            hasExplicitPlus = true;
        } else if (digits.startsWith("011") && digits.length > 5) {
            digits = digits.slice(3);
            hasExplicitPlus = true;
        } else if (digits.startsWith("0")) {
            return {
                valid: false,
                error: "Include your country code first (e.g., +237, +91, +1, +44)."
            };
        }
    }

    if (digits.startsWith("0")) {
        return {
            valid: false,
            error: "Remove leading zeros before the country code."
        };
    }

    const matchedRule = SORTED_COUNTRY_RULES.find((r) => digits.startsWith(r.code));
    if (matchedRule) {
        let nationalNumber = digits.slice(matchedRule.code.length);
        if (matchedRule.stripTrunkZero && nationalNumber.startsWith("0")) {
            nationalNumber = nationalNumber.replace(/^0+/, "");
        }

        if (
            nationalNumber.length < matchedRule.minNational ||
            nationalNumber.length > matchedRule.maxNational
        ) {
            return {
                valid: false,
                error: `Invalid length for +${matchedRule.code}. Expected ${matchedRule.minNational}–${matchedRule.maxNational} digits after +${matchedRule.code}.`
            };
        }

        const e164 = `+${matchedRule.code}${nationalNumber}`;
        return {
            valid: true,
            e164,
            masked: maskPhoneNumber(e164),
            countryCode: matchedRule.code
        };
    }

    if (digits.length >= 8 && digits.length <= 15) {
        const e164 = `+${digits}`;
        return {
            valid: true,
            e164,
            masked: maskPhoneNumber(e164)
        };
    }

    return {
        valid: false,
        error: "Invalid phone number length. Include your country code (e.g., +2376XXXXXXXX)."
    };
}
