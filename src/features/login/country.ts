import {
    CountryCode,
    getCountries,
    getCountryCallingCode,
    isSupportedCountry
} from "libphonenumber-js/max";

export interface CountryMetadata {
    iso: CountryCode;
    name: string;
    callingCode: string;
    flag: string;
    sharedCallingCode: boolean;
}

const REGION_DISPLAY_NAMES =
    typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function"
        ? new Intl.DisplayNames(["en"], { type: "region" })
        : null;

const POPULAR_ISO_ORDER: CountryCode[] = [
    "IN",
    "US",
    "GB",
    "CM",
    "AE",
    "RU",
    "BR",
    "ID",
    "DE",
    "CA",
    "SA",
    "PK",
    "BD",
    "NG",
    "ZA",
    "FR",
    "IT",
    "ES",
    "TR",
    "JP",
    "KR",
    "AU",
    "SG",
    "MY",
    "PH",
    "VN",
    "TH",
    "EG",
    "KE",
    "UA"
];

export function isoToFlagEmoji(iso: string): string {
    const upper = String(iso || "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(upper)) return "🌍";
    const first = 0x1f1e6 + (upper.charCodeAt(0) - 65);
    const second = 0x1f1e6 + (upper.charCodeAt(1) - 65);
    return String.fromCodePoint(first, second);
}

function buildGlobalCountryCatalog(): CountryMetadata[] {
    const allIsoCodes = getCountries();
    const callingCodeCounts = new Map<string, number>();

    for (const iso of allIsoCodes) {
        const cc = getCountryCallingCode(iso);
        callingCodeCounts.set(cc, (callingCodeCounts.get(cc) || 0) + 1);
    }

    const entries: CountryMetadata[] = allIsoCodes.map((iso) => {
        const callingCode = getCountryCallingCode(iso);
        let name = String(iso);
        try {
            const resolved = REGION_DISPLAY_NAMES?.of(iso);
            if (resolved && resolved !== iso) {
                name = resolved;
            }
        } catch {}

        return {
            iso,
            name,
            callingCode,
            flag: isoToFlagEmoji(iso),
            sharedCallingCode: (callingCodeCounts.get(callingCode) || 0) > 1
        };
    });

    const popularRank = new Map<string, number>();
    POPULAR_ISO_ORDER.forEach((iso, idx) => popularRank.set(iso, idx));

    entries.sort((a, b) => {
        const rankA = popularRank.has(a.iso) ? popularRank.get(a.iso)! : 9999;
        const rankB = popularRank.has(b.iso) ? popularRank.get(b.iso)! : 9999;
        if (rankA !== rankB) return rankA - rankB;
        return a.name.localeCompare(b.name);
    });

    return entries;
}

const GLOBAL_COUNTRIES: CountryMetadata[] = buildGlobalCountryCatalog();
const COUNTRY_BY_ISO = new Map<CountryCode, CountryMetadata>(
    GLOBAL_COUNTRIES.map((c) => [c.iso, c])
);
const COUNTRIES_BY_CALLING_CODE = new Map<string, CountryMetadata[]>();
for (const c of GLOBAL_COUNTRIES) {
    const list = COUNTRIES_BY_CALLING_CODE.get(c.callingCode) || [];
    list.push(c);
    COUNTRIES_BY_CALLING_CODE.set(c.callingCode, list);
}

export function getAllCountries(): CountryMetadata[] {
    return GLOBAL_COUNTRIES;
}

export function getCountryByIso(iso: string | undefined): CountryMetadata | undefined {
    if (!iso) return undefined;
    const upper = String(iso).trim().toUpperCase();
    if (!isSupportedCountry(upper)) return undefined;
    return COUNTRY_BY_ISO.get(upper as CountryCode);
}

export function getCountriesByCallingCode(callingCode: string): CountryMetadata[] {
    const clean = String(callingCode || "").replace(/^\+/, "").trim();
    return COUNTRIES_BY_CALLING_CODE.get(clean) || [];
}

export function isCallingCodeShared(callingCode: string): boolean {
    return getCountriesByCallingCode(callingCode).length > 1;
}

export function searchCountries(query: string): CountryMetadata[] {
    const q = String(query || "").trim();
    if (!q) return GLOBAL_COUNTRIES;

    const lower = q.toLowerCase();
    const upper = q.toUpperCase();
    const numericPrefix = q.replace(/^\+/, "");

    const exactIso: CountryMetadata[] = [];
    const exactCode: CountryMetadata[] = [];
    const nameStartsWith: CountryMetadata[] = [];
    const nameContains: CountryMetadata[] = [];
    const codeStartsWith: CountryMetadata[] = [];

    for (const country of GLOBAL_COUNTRIES) {
        if (country.iso === upper) {
            exactIso.push(country);
            continue;
        }
        if (/^\d+$/.test(numericPrefix) && country.callingCode === numericPrefix) {
            exactCode.push(country);
            continue;
        }
        const lowerName = country.name.toLowerCase();
        if (lowerName.startsWith(lower)) {
            nameStartsWith.push(country);
            continue;
        }
        if (lowerName.includes(lower)) {
            nameContains.push(country);
            continue;
        }
        if (/^\d+$/.test(numericPrefix) && country.callingCode.startsWith(numericPrefix)) {
            codeStartsWith.push(country);
        }
    }

    return [...exactIso, ...exactCode, ...nameStartsWith, ...nameContains, ...codeStartsWith];
}

export interface PaginatedCountries {
    items: CountryMetadata[];
    page: number;
    totalPages: number;
    totalItems: number;
    query: string;
}

export const COUNTRY_MATRIX_ROWS = 5;
export const COUNTRY_MATRIX_COLS = 2;
export const COUNTRY_PAGE_SIZE = COUNTRY_MATRIX_ROWS * COUNTRY_MATRIX_COLS; // 10 per page

export function paginateCountries(
    query: string,
    page = 0,
    pageSize = COUNTRY_PAGE_SIZE
): PaginatedCountries {
    const matches = searchCountries(query);
    const totalItems = matches.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const safePage = Math.min(Math.max(0, Math.floor(page)), totalPages - 1);
    const start = safePage * pageSize;
    return {
        items: matches.slice(start, start + pageSize),
        page: safePage,
        totalPages,
        totalItems,
        query: String(query || "").trim()
    };
}

export function formatCountryLabel(country: CountryMetadata): string {
    return `${country.flag} ${country.name} (+${country.callingCode})`;
}
