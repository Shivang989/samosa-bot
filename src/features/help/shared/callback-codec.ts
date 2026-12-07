import crypto from "crypto";

const tokenStore = new Map<string, { prefix: string; parts: string[]; expiresAt: number }>();

export function sanitizeCallbackSegment(value: string): string {
    return String(value || "").replace(/:/g, "_").trim();
}

export function encodeSafeCallback(prefix: string, parts: Array<string | number>): string {
    const clean = parts.map((p) => sanitizeCallbackSegment(String(p)));
    const direct = `${prefix}${clean.join(":")}`;
    if (Buffer.byteLength(direct, "utf8") <= 64) return direct;
    const now = Date.now();
    for (const [k, v] of tokenStore.entries()) if (v.expiresAt <= now) tokenStore.delete(k);
    while (tokenStore.size >= 4096) {
        const oldest = tokenStore.keys().next().value;
        if (!oldest) break;
        tokenStore.delete(oldest);
    }
    const digest = crypto.createHash("sha256").update(`${prefix}\0${clean.join("\0")}`).digest("base64url").slice(0, 12);
    tokenStore.set(digest, { prefix, parts: clean, expiresAt: now + 86_400_000 });
    return `${prefix}~${digest}`;
}

export function decodeSafeCallback(prefix: string, data: string): string[] | null {
    if (!data.startsWith(prefix)) return null;
    const rest = data.slice(prefix.length);
    if (!rest.startsWith("~")) return rest.split(":");
    const entry = tokenStore.get(rest.slice(1));
    return entry && entry.prefix === prefix && entry.expiresAt > Date.now() ? entry.parts : null;
}

export function clearCallbackTokensForTests(): void {
    tokenStore.clear();
}
