import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "http";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";
process.env.OWNER_IDS = "8210345021";

import { registerAllFeatures } from "../../src/features/register";
import { setHelpDbForTests } from "../../src/features/help/shared/collections";
import { HelpCache } from "../../src/features/help/cache/help-cache";
import { seedDefaultDocumentation } from "../../src/features/help/seeder/default-docs-seeder";
import { setHealthProbe, startHealthServer, stopHealthServer } from "../../src/app/health";
import { runLiveSmokeTests } from "../../src/cli/smoke-test";

registerAllFeatures();

function createInMemoryHelpDb() {
    const stores = new Map<string, any[]>();
    const getList = (name: string) => {
        if (!stores.has(name)) stores.set(name, []);
        return stores.get(name)!;
    };

    const matches = (doc: any, filter: any): boolean => {
        if (!filter || Object.keys(filter).length === 0) return true;
        for (const [k, v] of Object.entries(filter)) {
            if (k.startsWith("visibility.")) {
                const sub = k.split(".")[1];
                if (Boolean(doc.visibility?.[sub]) !== Boolean(v)) return false;
                continue;
            }
            const val = doc[k];
            if (v && typeof v === "object" && !(v instanceof RegExp)) {
                const cond = v as any;
                if ("$ne" in cond && val === cond.$ne) return false;
                if ("$in" in cond && !cond.$in.includes(val)) return false;
            } else if (val !== v) {
                return false;
            }
        }
        return true;
    };

    return {
        db: {
            collection: (name: string) => ({
                findOne: async (filter: any) => getList(name).find((d) => matches(d, filter)) || null,
                insertOne: async (doc: any) => {
                    getList(name).push({ ...doc });
                    return { insertedId: "id" };
                },
                updateOne: async (filter: any, update: any) => {
                    const list = getList(name);
                    const idx = list.findIndex((d) => matches(d, filter));
                    if (idx >= 0) {
                        if (update.$set) list[idx] = { ...list[idx], ...update.$set };
                        return { modifiedCount: 1 };
                    }
                    return { modifiedCount: 0 };
                },
                countDocuments: async (filter: any) =>
                    getList(name).filter((d) => matches(d, filter)).length,
                find: (filter: any) => {
                    let rows = getList(name).filter((d) => matches(d, filter));
                    return {
                        sort: (sortSpec: Record<string, number>) => {
                            const keys = Object.keys(sortSpec);
                            rows = [...rows].sort((a, b) => {
                                for (const k of keys) {
                                    if (a[k] < b[k]) return -1 * sortSpec[k];
                                    if (a[k] > b[k]) return 1 * sortSpec[k];
                                }
                                return 0;
                            });
                            return {
                                limit: (l: number) => ({ toArray: async () => rows.slice(0, l) }),
                                toArray: async () => rows
                            };
                        },
                        limit: (l: number) => ({ toArray: async () => rows.slice(0, l) }),
                        toArray: async () => rows
                    };
                }
            })
        } as any
    };
}

describe("Samosa Live Smoke-Test CLI Suite", () => {
    let baseUrl = "";

    beforeEach(async () => {
        HelpCache.clearLocalForTests();
        const mem = createInMemoryHelpDb();
        setHelpDbForTests(mem.db);
        await seedDefaultDocumentation();

        setHealthProbe(async () => [
            { name: "mongo_primary", state: "HEALTHY", required: true, latencyMs: 2 },
            { name: "postgres_primary", state: "HEALTHY", required: false, latencyMs: 3 },
            { name: "redis_cache", state: "UNCONFIGURED", required: false }
        ]);

        const server: http.Server = await startHealthServer(0);
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterEach(async () => {
        await stopHealthServer();
    });

    it("1. Passes all HTTP, HEAD, database readiness, and seeded Help Center checks against a healthy Samosa server", async () => {
        const report = await runLiveSmokeTests({ baseUrl, requireRunning: true });
        assert.equal(report.ok, true, JSON.stringify(report.checks, null, 2));
        assert.equal(report.mode, "running_instance");
        assert.equal(report.failedChecks, 0);
        assert.equal(report.passedChecks, 7);
    });

    it("2. Fails with clear diagnostic details when a configured database tier reports DEGRADED or UNAVAILABLE", async () => {
        setHealthProbe(async () => [
            { name: "mongo_primary", state: "HEALTHY", required: true, latencyMs: 2 },
            { name: "postgres_primary", state: "DEGRADED", required: false }
        ]);

        const report = await runLiveSmokeTests({ baseUrl, requireRunning: true });
        assert.equal(report.ok, false);
        const healthCheck = report.checks.find((c) =>
            c.name.includes("Readiness & Database Health")
        );
        assert.equal(healthCheck?.passed, false);
        assert.match(healthCheck?.details || "", /postgres_primary=DEGRADED/);
    });
});
