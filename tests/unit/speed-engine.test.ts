import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ResponseSpeedEngine } from "../../src/speed/engine";
import { AuthorizationError } from "../../src/core/errors";

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("Samosa Phase 5 Step 1 — Response Speed Engine & Benchmark Suite", () => {
    it("enforces server-side permissions without bypassing authorization", async () => {
        const engine = new ResponseSpeedEngine();
        engine.registerCommand({
            name: ".owner",
            mode: "INSTANT",
            requiredRole: "OWNER",
            description: "Owner diagnostics",
            handler: async () => {}
        });

        const denied = await engine.execute({
            command: ".owner",
            args: [".owner"],
            rawText: ".owner",
            userId: "99999",
            chatId: "99999",
            role: "USER",
            receivedAtNs: engine.telemetry.nowNs()
        });

        assert.equal(denied.handled, true);
        assert.ok(denied.error instanceof AuthorizationError);
    });

    it("invalidates L1 micro-cache entries immediately on state mutation", async () => {
        const engine = new ResponseSpeedEngine();
        engine.cache.set("session:123", { afk: true }, 3000);
        assert.deepEqual(engine.cache.get("session:123"), { afk: true });

        engine.cache.invalidate("session:123");
        assert.equal(engine.cache.get("session:123"), undefined);

        engine.cache.set("dm:123:alice", "111", 3000);
        engine.cache.set("dm:123:bob", "222", 3000);
        const cleared = engine.cache.invalidatePrefix("dm:123:");
        assert.equal(cleared, 2);
        assert.equal(engine.cache.size(), 0);
    });

    it("measures real p50/p95/p99 latency improvements for parallel I/O + L1 cache vs sequential uncached I/O", async () => {
        const engine = new ResponseSpeedEngine();
        let dbQueryCount = 0;

        engine.registerCommand({
            name: ".check_seq",
            mode: "INSTANT",
            requiredRole: "USER",
            description: "Sequential uncached baseline",
            handler: async (ctx) => {
                await ctx.timeDb(async () => {
                    dbQueryCount++;
                    await sleep(20);
                });
                await ctx.timeTelegram(async () => {
                    await sleep(20);
                });
            }
        });

        engine.registerCommand({
            name: ".check_fast",
            mode: "PARALLEL_IO",
            requiredRole: "USER",
            description: "Parallel + cached execution",
            handler: async (ctx) => {
                const cached = ctx.getCached<boolean>("check:target_1");
                if (cached !== undefined) {
                    return;
                }
                await ctx.parallel([
                    ctx.timeDb(async () => {
                        dbQueryCount++;
                        await sleep(20);
                    }),
                    ctx.timeTelegram(async () => {
                        await sleep(20);
                    })
                ]);
                ctx.setCached("check:target_1", true, 2000);
            }
        });

        const iterations = 15;
        for (let i = 0; i < iterations; i++) {
            await engine.execute({
                command: ".check_seq",
                args: [".check_seq"],
                rawText: ".check_seq",
                userId: "1001",
                chatId: "2002",
                role: "USER",
                receivedAtNs: engine.telemetry.nowNs()
            });
            await engine.execute({
                command: ".check_fast",
                args: [".check_fast"],
                rawText: ".check_fast",
                userId: "1001",
                chatId: "2002",
                role: "USER",
                receivedAtNs: engine.telemetry.nowNs()
            });
        }

        const report = engine.getMetricsReport();
        const seqStats = report.commands.find((c) => c.command === ".check_seq")!;
        const fastStats = report.commands.find((c) => c.command === ".check_fast")!;

        assert.equal(seqStats.count, iterations);
        assert.equal(fastStats.count, iterations);
        assert.ok(fastStats.p50Ms < seqStats.p50Ms, `Expected fast p50 (${fastStats.p50Ms}ms) < seq p50 (${seqStats.p50Ms}ms)`);
        assert.ok(report.cacheHitRatePct > 85, `Expected cache hit rate > 85%, got ${report.cacheHitRatePct}%`);
        assert.equal(dbQueryCount, iterations + 1);
    });
});
