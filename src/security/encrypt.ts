import crypto from "crypto";
import { ENV } from "../config/env";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const ENVELOPE_PREFIX = "enc:v1:";

function getDerivedKey(): Buffer {
    const rawKey = ENV.ENCRYPTION_KEY;
    if (!rawKey || rawKey.length < 16) {
        throw new Error("SECURITY_VIOLATION: ENCRYPTION_KEY must be configured with at least 16 characters.");
    }
    return crypto.createHash("sha256").update(rawKey).digest();
}

/**
 * Encrypts sensitive text using AES-256-GCM.
 * Never falls back to plaintext.
 */
export function encryptField(plainText: string): string {
    if (!plainText) return plainText;
    
    // Guard against double encryption
    if (plainText.startsWith(ENVELOPE_PREFIX)) {
        return plainText;
    }

    const key = getDerivedKey();
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

    const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();

    return `${ENVELOPE_PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export interface DecryptResult {
    success: boolean;
    data: string;
    isPlaintextLegacy: boolean;
    error?: string;
}

/**
 * Decrypts AES-256-GCM encrypted field.
 * Safely differentiates legacy plaintext from encrypted payloads.
 */
export function decryptField(payload: string): DecryptResult {
    if (!payload) {
        return { success: true, data: "", isPlaintextLegacy: false };
    }

    // Transparent backward-compatibility for legacy plaintext
    if (!payload.startsWith(ENVELOPE_PREFIX)) {
        return { success: true, data: payload, isPlaintextLegacy: true };
    }

    const key = getDerivedKey();
    const parts = payload.split(":");
    if (parts.length !== 5) {
        return {
            success: false,
            data: "",
            isPlaintextLegacy: false,
            error: "CORRUPTED_CIPHERTEXT: Invalid envelope structure."
        };
    }

    try {
        const iv = Buffer.from(parts[2], "hex");
        const tag = Buffer.from(parts[3], "hex");
        const ciphertext = Buffer.from(parts[4], "hex");

        if (iv.length !== IV_LENGTH || tag.length !== AUTH_TAG_LENGTH) {
            return {
                success: false,
                data: "",
                isPlaintextLegacy: false,
                error: "CORRUPTED_CIPHERTEXT: Authentication tag or IV length mismatch."
            };
        }

        const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
        decipher.setAuthTag(tag);

        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return { success: true, data: decrypted.toString("utf8"), isPlaintextLegacy: false };
    } catch (err: any) {
        return {
            success: false,
            data: "",
            isPlaintextLegacy: false,
            error: `DECRYPTION_FAILED: ${err.message || "Authentication tag mismatch or invalid key."}`
        };
    }
}
