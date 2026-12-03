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
    wasInferred?: boolean;
    countryConflict?: boolean;
    sharedRegionOptions?: CountryCode[];
    error?: string;
}

const UNICODE_DIGIT_RANGES: Array<[number, number]> = [
    [0x0660, 0x0669], // Arabic-Indic
    [0x06f0, 0x06f9], // Extended Arabic-Indic
    [0x07c0, 0x07c9], // NKo
    [0x0966, 0x096f], // Devanagari
    [0x09e6, 0x09ef], // Bengali
    [0x0a66, 0x0a6f], // Gurmukhi
    [0x0ae6, 0x0aef], // Gujarati
    [0x0b66, 0x0b6f], // Oriya
    [0x0be6, 0x0bef], // Tamil
    [0x0c66, 0x0c6f], // Telugu
    [0x0ce6, 0x0cef], // Kannada
    [0x0d66, 0x0d6f], // Malayalam
    [0x0e50, 0x0e59], // Thai
    [0x0ed0, 0x0ed9], // Lao
    [0x0f20, 0x0f29], // Tibetan
    [0x1040, 0x1049], // Myanmar
    [0x17e0, 0x17e9], // Khmer
    [0x1810, 0x1819], // Mongolian
    [0xff10, 0xff19]  // Fullwidth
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
            error: "Phone number cannot be empty."
        };
    }

    if (/[a-zA-Z]/.test(cleaned)) {
        return {
            status: "INVALID",
            valid: false,
            error: "Phone number must contain only digits and standard symbols (+, spaces, hyphens, parentheses)."
        };
    }

    const stripped = cleaned.replace(/[\s\-().]/g, "");
    if (!/^\+?\d+$/.test(stripped)) {
        return {
            status: "INVALID",
            valid: false,
            error: "Invalid characters in phone number. Send digits with your country code (e.g., +91 98765 43210)."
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
            error: "Phone number length is invalid or incomplete. Include your country code (e.g., +44 7911 123456)."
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
                error: "That phone number is not valid for the specified country code. Please check the digits and try again."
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
            wasInferred: false,
            countryConflict,
            sharedRegionOptions
        };
    }

    // 2. National format when user explicitly selected a country
    if (selectedCountry && isSupportedCountry(selectedCountry)) {
        const callingCode = getCountryCallingCode(selectedCountry);
        const meta = getCountryByIso(selectedCountry);

        // Parse as national number in the selected country first (preserves national trunk prefixes like 07911 -> +447911)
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
                wasInferred: false
            };
        }

        // If the user typed the selected country's calling code without '+' (e.g., 919876543210 with IN selected)
        if (digitsOnly.startsWith(callingCode)) {
            const parsedWithCc = parsePhoneNumberFromString(`+${digitsOnly}`);
            if (parsedWithCc && parsedWithCc.isValid()) {
                const e164 = parsedWithCc.number;
                return {
                    status: "VALID",
                    valid: true,
                    e164,
                    masked: maskPhoneNumber(e164),
                    countryCode: parsedWithCc.countryCallingCode,
                    countryIso: selectedCountry,
                    countryName: meta?.name,
                    countryFlag: meta?.flag,
                    rawDigits: digitsOnly,
                    wasInferred: true
                };
            }
        }

        return {
            status: "INVALID",
            valid: false,
            rawDigits: digitsOnly,
            error: `That number is not valid for ${meta ? `${meta.flag} ${meta.name}` : selectedCountry} (+${callingCode}). Check the digits or enter a full international number starting with +.`
        };
    }

    // 3. No "+" or "00" prefix and no country selected -> NEVER guess!
    return {
        status: "NEEDS_COUNTRY",
        valid: false,
        rawDigits: digitsOnly,
        masked: maskPhoneNumber(digitsOnly),
        error: "Please select your country first or include your international calling code (e.g., +91 98765 43210)."
    };
}
