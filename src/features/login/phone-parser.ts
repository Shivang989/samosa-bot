import {
    CountryCode,
    getCountryCallingCode,
    isSupportedCountry,
    parsePhoneNumberFromString
} from "libphonenumber-js/max";
import { getCountriesByCallingCode, getCountryByIso } from "./country";

export type PhoneParseStatus = "VALID" | "NEEDS_COUNTRY" | "INVALID";

export interface NormalizedPhoneResult {
    status: PhoneParseStatus;
    valid: boolean;
    e164?: string;
    masked?: string;
    countryCode?: string;
    countryIso?: CountryCode;
    countryName?: string;
    countryFlag?: string;
    rawDigits?: string;
    nationalDigits?: string;
    hadInternationalPrefix?: boolean;
    countryConflict?: boolean;
    sharedRegionOptions?: CountryCode[];
    error?: string;
}

const UNICODE_DIGIT_RANGES: Array<[number, number]> = [
    [0x0660, 0x0669],
    [0x06f0, 0x06f9],
    [0x07c0, 0x07c9],
    [0x0966, 0x096f],
    [0x09e6, 0x09ef],
    [0x0a66, 0x0a6f],
    [0x0ae6, 0x0aef],
    [0x0b66, 0x0b6f],
    [0x0be6, 0x0bef],
    [0x0c66, 0x0c6f],
    [0x0ce6, 0x0cef],
    [0x0d66, 0x0d6f],
    [0x0e50, 0x0e59],
    [0x0ed0, 0x0ed9],
    [0x0f20, 0x0f29],
    [0x1040, 0x1049],
    [0x17e0, 0x17e9],
    [0x1810, 0x1819],
    [0xff10, 0xff19]
];

export function normalizeUnicodeDigits(input: string): string {
    let out = "";
    for (const ch of String(input || "")) {
        const cp = ch.codePointAt(0);
        if (cp === undefined) continue;
        let mapped = ch;
        for (const [start, end] of UNICODE_DIGIT_RANGES) {
            if (cp >= start && cp <= end) {
                mapped = String(cp - start);
                break;
            }
        }
        out += mapped;
    }
    return out;
}

export function maskPhoneNumber(e164OrDigits: string): string {
    const clean = String(e164OrDigits || "").trim();
    if (!clean) return "••••";
    if (clean.length <= 5) {
        return `${clean.slice(0, 2)}${"•".repeat(Math.max(2, clean.length - 2))}`;
    }
    const prefixLen = clean.startsWith("+") ? 4 : 3;
    const suffixLen = clean.length >= 10 ? 4 : 2;
    const prefix = clean.slice(0, prefixLen);
    const suffix = clean.slice(-suffixLen);
    const hiddenCount = Math.max(4, clean.length - prefixLen - suffixLen);
    return `${prefix}${"•".repeat(hiddenCount)}${suffix}`;
}

export function normalizeInternationalPhone(
    rawInput: string,
    selectedCountry?: CountryCode
): NormalizedPhoneResult {
    const cleaned = normalizeUnicodeDigits(rawInput)
        .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
        .trim();

    if (!cleaned) {
        return {
            status: "INVALID",
            valid: false,
            error: "Phone number cannot be empty. Please send a valid phone number."
        };
    }

    if (/[a-zA-Z]/.test(cleaned)) {
        return {
            status: "INVALID",
            valid: false,
            error: "Invalid phone number. Send digits with your country code (e.g., +91 9876543210)."
        };
    }

    const stripped = cleaned.replace(/[\s\-().]/g, "");
    if (!/^\+?\d+$/.test(stripped)) {
        return {
            status: "INVALID",
            valid: false,
            error: "Invalid phone number. Use only digits, spaces, hyphens, or a leading +."
        };
    }

    let candidate = stripped;
    let hasExplicitInternationalPrefix = candidate.startsWith("+");

    if (!hasExplicitInternationalPrefix && candidate.startsWith("00") && candidate.length > 4) {
        candidate = `+${candidate.slice(2)}`;
        hasExplicitInternationalPrefix = true;
    }

    const digitsOnly = candidate.replace(/^\+/, "");
    if (digitsOnly.length < 6 || digitsOnly.length > 15) {
        return {
            status: "INVALID",
            valid: false,
            rawDigits: digitsOnly,
            error: "Invalid phone number length. Check the digits and try again."
        };
    }

    // 1. Explicit international prefix ("+" or "00")
    if (hasExplicitInternationalPrefix) {
        const parsed = parsePhoneNumberFromString(candidate);
        if (!parsed || !parsed.isValid()) {
            return {
                status: "INVALID",
                valid: false,
                rawDigits: digitsOnly,
                error: "Invalid phone number for that country code. Check the digits and try again."
            };
        }

        const e164 = parsed.number;
        const cc = parsed.countryCallingCode;
        const regionsForCode = getCountriesByCallingCode(cc);
        const sharedRegionOptions =
            regionsForCode.length > 1 ? regionsForCode.map((r) => r.iso) : undefined;

        let resolvedIso: CountryCode | undefined = parsed.country;
        if (
            selectedCountry &&
            isSupportedCountry(selectedCountry) &&
            getCountryCallingCode(selectedCountry) === cc &&
            sharedRegionOptions?.includes(selectedCountry)
        ) {
            resolvedIso = selectedCountry;
        } else if (!resolvedIso && regionsForCode.length === 1) {
            resolvedIso = regionsForCode[0].iso;
        }

        const countryConflict = Boolean(
            selectedCountry &&
                isSupportedCountry(selectedCountry) &&
                resolvedIso &&
                selectedCountry !== resolvedIso &&
                getCountryCallingCode(selectedCountry) !== cc
        );

        const meta = getCountryByIso(resolvedIso);
        return {
            status: "VALID",
            valid: true,
            e164,
            masked: maskPhoneNumber(e164),
            countryCode: cc,
            countryIso: resolvedIso,
            countryName: meta?.name,
            countryFlag: meta?.flag,
            rawDigits: digitsOnly,
            nationalDigits: String(parsed.nationalNumber || ""),
            hadInternationalPrefix: true,
            countryConflict,
            sharedRegionOptions
        };
    }

    // 2. National digits when user explicitly selected a country
    if (selectedCountry && isSupportedCountry(selectedCountry)) {
        const callingCode = getCountryCallingCode(selectedCountry);
        const meta = getCountryByIso(selectedCountry);

        // Parse as national number first (never duplicates country code; handles national trunk '0')
        const parsedNational = parsePhoneNumberFromString(digitsOnly, selectedCountry);
        if (parsedNational && parsedNational.isValid()) {
            const e164 = parsedNational.number;
            return {
                status: "VALID",
                valid: true,
                e164,
                masked: maskPhoneNumber(e164),
                countryCode: parsedNational.countryCallingCode,
                countryIso: selectedCountry,
                countryName: meta?.name,
                countryFlag: meta?.flag,
                rawDigits: digitsOnly,
                nationalDigits: String(parsedNational.nationalNumber || ""),
                hadInternationalPrefix: false
            };
        }

        // If user included the calling code without "+" (e.g., 919876543210 with IN selected)
        if (digitsOnly.startsWith(callingCode)) {
            const withoutCc = digitsOnly.slice(callingCode.length);
            const parsedStripped = parsePhoneNumberFromString(withoutCc, selectedCountry);
            if (parsedStripped && parsedStripped.isValid()) {
                const e164 = parsedStripped.number;
                return {
                    status: "VALID",
                    valid: true,
                    e164,
                    masked: maskPhoneNumber(e164),
                    countryCode: parsedStripped.countryCallingCode,
                    countryIso: selectedCountry,
                    countryName: meta?.name,
                    countryFlag: meta?.flag,
                    rawDigits: digitsOnly,
                    nationalDigits: String(parsedStripped.nationalNumber || ""),
                    hadInternationalPrefix: false
                };
            }
        }

        return {
            status: "INVALID",
            valid: false,
            rawDigits: digitsOnly,
            error: `Invalid phone number for ${meta ? `${meta.flag} ${meta.name} (+${callingCode})` : selectedCountry}.`
        };
    }

    // 3. No "+" or "00" prefix and no country selected -> never assume a country code
    return {
        status: "NEEDS_COUNTRY",
        valid: false,
        rawDigits: digitsOnly,
        nationalDigits: digitsOnly,
        masked: maskPhoneNumber(digitsOnly),
        hadInternationalPrefix: false,
        error: "No country code detected. Please select your country manually."
    };
}
