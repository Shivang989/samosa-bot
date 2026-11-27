import { describe, it } from "node:test";
import assert from "node:assert/strict";

// Provide safe test defaults before importing config modules
process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { loadEnv } from "../../src/config/env";
import { getDatabaseEndpoints } from "../../src/config/databases";
import { redactSensitiveText } from "../../src/core/logger";
import { encryptField, decryptField } from "../../src/security/encrypt";
import { buildHealthSnapshot, setHealthProbe } from "../../src/app/health";

describe("Samosa Foundation Suite", () => {
    it("validates environment configuration and parses owner IDs", () => {
        const env = loadEnv();
        assert.equal(env.API_ID, 123456);
        assert.equal(env.PORT, 7860);
        assert.ok(env.OWNER_IDS.length >= 1);
    });

    it("configures only enabled database endpoints without blind connections", () => {
        const env = loadEnv();
        const endpoints = getDatabaseEndpoints(env);
        assert.equal(endpoints.length, 8);

        const mongoPrimary = endpoints.find((e) => e.name === "mongo_primary");
        assert.equal(mongoPrimary?.configured, true);
        assert.equal(mongoPrimary?.required, true);

        const pgSecondary = endpoints.find((e) => e.name === "postgres_secondary");
        assert.equal(pgSecondary?.role, "secondary_backup");
        assert.equal(pgSecondary?.required, false);
    });

    it("redacts sensitive URIs, tokens, phone numbers, and ciphertexts", () => {
        const raw = "Failed connecting mongodb+srv://admin:secret@host/db for +919876543210 with enc:v1:abc123def";
        const redacted = redactSensitiveText(raw);
        assert.ok(!redacted.includes("secret"));
        assert.ok(!redacted.includes("9876543210"));
        assert.ok(!redacted.includes("abc123def"));
        assert.ok(redacted.includes("[REDACTED_URI]"));
        assert.ok(redacted.includes("[REDACTED_PHONE]"));
        assert.ok(redacted.includes("[REDACTED_CIPHERTEXT]"));
    });

    it("preserves AES-256-GCM enc:v1: encryption and decryption round-trip", () => {
        const secret = "sample_telegram_session_payload_12345";
        const encrypted = encryptField(secret);
        assert.ok(encrypted.startsWith("enc:v1:"));
        const decrypted = decryptField(encrypted);
        assert.equal(decrypted.success, true);
        assert.equal(decrypted.data, secret);
    });

    it("reports readiness false when a required dependency is unavailable", async () => {
        setHealthProbe(async () => [
            { name: "mongo_primary", state: "UNAVAILABLE", required: true },
            { name: "redis_cache", state: "UNCONFIGURED", required: false }
        ]);

        const snapshot = await buildHealthSnapshot();
        assert.equal(snapshot.service, "samosa");
        assert.equal(snapshot.alive, true);
        assert.equal(snapshot.ready, false);
    });
});
