import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { ENV } from "../../src/config/env";
import { loadInitialMigrationSql, PostgresStore } from "../../src/data/postgres/client";
import { RedisPool } from "../../src/data/redis/clients";
import { redisCache } from "../../src/data/redis/cache";
import { redisLocks } from "../../src/data/redis/locks";
import { redisQueue } from "../../src/data/redis/queue";
import { redisFlow } from "../../src/data/redis/flow";

describe("Samosa Phase 4 Database Layer Suite", () => {
    it("loads the versioned PostgreSQL initial schema migration SQL", () => {
        const sql = loadInitialMigrationSql();
        assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS schema_migrations"));
        assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS users"));
        assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS sessions"));
        assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS settings"));
        assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS quick_dm_contacts"));
        assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS scheduled_tasks"));
        assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS job_records"));
    });

    it("prevents split-brain writes on secondary PostgreSQL backup pool", async () => {
        await assert.rejects(
            () => PostgresStore.queryReadOnlyBackup("DELETE FROM users"),
            /SPLIT_BRAIN_GUARD/
        );
    });

    it("degrades safely when optional Redis cache, queue, and flow endpoints are unconfigured", async () => {
        const prevCache = ENV.REDIS_CACHE_URL;
        const prevQueue = ENV.REDIS_QUEUE_URL;
        const prevFlow = ENV.REDIS_FLOW_URL;
        ENV.REDIS_CACHE_URL = "";
        ENV.REDIS_QUEUE_URL = "";
        ENV.REDIS_FLOW_URL = "";

        try {
            const health = await RedisPool.probeHealth();
            assert.equal(health.length, 4);

            const cached = await redisCache.getJson("missing_key");
            assert.equal(cached, null);

            const pushed = await redisQueue.push("tasks", {
                jobId: "job_1",
                userId: "123",
                jobType: "TEST",
                enqueuedAt: Date.now()
            });
            assert.equal(pushed, false);

            const flowSaved = await redisFlow.setFlowState("login:123", { step: "OTP" }, 60);
            assert.equal(flowSaved, false);
        } finally {
            ENV.REDIS_CACHE_URL = prevCache;
            ENV.REDIS_QUEUE_URL = prevQueue;
            ENV.REDIS_FLOW_URL = prevFlow;
        }
    });

    it("allows locks when limit Redis is unconfigured, and fails closed if configured but disconnected", async () => {
        const prevLimit = ENV.REDIS_LIMIT_URL;

        try {
            // Case 1: Unconfigured limit Redis degrades gracefully
            ENV.REDIS_LIMIT_URL = "";
            assert.equal(await redisLocks.acquireLock("update:100", 10), true);
            assert.equal(await redisLocks.checkRateLimit("assist:100", 3, 120), true);

            // Case 2: Configured limit Redis that is disconnected fails closed for safety
            ENV.REDIS_LIMIT_URL = "redis://localhost:6379";
            assert.equal(await redisLocks.acquireLock("update:100", 10), false);
            assert.equal(await redisLocks.checkRateLimit("assist:100", 3, 120), false);
        } finally {
            ENV.REDIS_LIMIT_URL = prevLimit;
        }
    });
});
