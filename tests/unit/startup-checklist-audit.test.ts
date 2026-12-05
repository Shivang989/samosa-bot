import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { loadEnv } from "../../src/config/env";
import { runProductionStartupChecklist } from "../../src/config/startup-check";
import dns from "dns";
import { ensureResolvableDns, resolveMongoSrvUri } from "../../src/config/dns";
import { PostgresStore } from "../../src/data/postgres/client";

describe("Samosa Production Startup Checklist & Environment Audit Suite", () => {
    it("1. Supports both *_URL and *_URI aliases for PostgreSQL and Redis and rejects invalid URI schemes or short keys", () => {
        const snapshot = { ...process.env };
        try {
            delete process.env.POSTGRES_PRIMARY_URL;
            delete process.env.REDIS_CACHE_URL;
            process.env.POSTGRES_PRIMARY_URI = "postgresql://user:pass@localhost:5432/samosa";
            process.env.REDIS_CACHE_URI = "rediss://default:pass@redis.example.com:6379";

            const loaded = loadEnv();
            assert.equal(loaded.POSTGRES_PRIMARY_URL, "postgresql://user:pass@localhost:5432/samosa");
            assert.equal(loaded.REDIS_CACHE_URL, "rediss://default:pass@redis.example.com:6379");

            // Reject short encryption key at env load time
            process.env.ENCRYPTION_KEY = "too_short";
            assert.throws(() => loadEnv(), /ENCRYPTION_KEY.*at least 16 characters/i);
            process.env.ENCRYPTION_KEY = snapshot.ENCRYPTION_KEY;

            // Reject non-numeric OWNER_IDS
            process.env.OWNER_IDS = "not_a_number";
            assert.throws(() => loadEnv(), /OWNER_IDS.*valid numeric/i);
            process.env.OWNER_IDS = snapshot.OWNER_IDS;

            // Reject invalid MongoDB URI scheme
            process.env.MONGO_PRIMARY_URI = "http://not-mongo:27017";
            assert.throws(() => loadEnv(), /MONGO_PRIMARY_URI.*mongodb:\/\//i);
        } finally {
            for (const key of Object.keys(process.env)) {
                if (!(key in snapshot)) delete process.env[key];
            }
            Object.assign(process.env, snapshot);
        }
    });

    it("2. Evaluates production startup checklist critically vs warning-level optional tiers", () => {
        const base = loadEnv();
        const prodFull = runProductionStartupChecklist({
            ...base,
            NODE_ENV: "production",
            ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
            POSTGRES_PRIMARY_URL: "postgresql://user:pass@host:5432/samosa",
            REDIS_CACHE_URL: "redis://localhost:6379"
        });
        assert.equal(prodFull.ok, true);
        assert.equal(prodFull.errors.length, 0);
        assert.equal(prodFull.warnings.length, 0);

        // Placeholder ENCRYPTION_KEY in production fails critically
        const prodWeakKey = runProductionStartupChecklist({
            ...base,
            NODE_ENV: "production",
            ENCRYPTION_KEY: "replace_with_64_char_random_hex_secret_key"
        });
        assert.equal(prodWeakKey.ok, false);
        assert.ok(prodWeakKey.errors.some((e) => e.includes("ENCRYPTION_KEY")));
    });

    it("3. Cleans up PostgresStore pool cleanly if primary connection fails so isPrimaryReady() stays false", async () => {
        await assert.rejects(() =>
            PostgresStore.connectPrimary("postgresql://invalid:invalid@127.0.0.1:1/nonexistent")
        );
        assert.equal(PostgresStore.isPrimaryReady(), false);
    });

    it("4. Replaces loopback-only c-ares DNS servers and expands mongodb+srv:// URIs cleanly", async () => {
        const original = dns.getServers();
        try {
            dns.setServers(["127.0.0.1"]);
            const updated = ensureResolvableDns("");
            assert.ok(updated.includes("1.1.1.1"));
            assert.ok(updated.includes("8.8.8.8"));
        } finally {
            dns.setServers(original);
        }

        const expanded = await resolveMongoSrvUri(
            "mongodb+srv://alice:s3cr3t@cluster0.example.mongodb.net/samosa?retryWrites=true",
            async () => ({
                srvRecords: [
                    { name: "shard-00-00.example.mongodb.net", port: 27017 },
                    { name: "shard-00-01.example.mongodb.net", port: 27017 }
                ],
                txtParams: "authSource=admin&replicaSet=atlas-xyz-shard-0"
            })
        );
        assert.equal(
            expanded,
            "mongodb://alice:s3cr3t@shard-00-00.example.mongodb.net:27017,shard-00-01.example.mongodb.net:27017/samosa?authSource=admin&replicaSet=atlas-xyz-shard-0&retryWrites=true&tls=true"
        );
    });
});
