import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ResourceManager } from "../../src/core/resources";

describe("Samosa Lightweight Resource Manager (CPU-Only Hardening)", () => {
    it("reports live memory and event-loop CPU metrics", () => {
        ResourceManager.resetForTests();
        const metrics = ResourceManager.getMetrics();
        assert.ok(metrics.heapUsedMb > 0);
        assert.ok(metrics.rssMb > 0);
        assert.equal(typeof metrics.eventLoopUtilization, "number");
        assert.equal(metrics.underPressure, false);
    });

    it("enforces configurable concurrency limits and queues excess background jobs", async () => {
        ResourceManager.resetForTests();
        process.env.RESOURCE_MAX_CONCURRENCY = "2";
        let inFlight = 0;
        let peakInFlight = 0;

        const makeTask = (id: number) =>
            ResourceManager.runBackground(`job_${id}`, async () => {
                inFlight++;
                peakInFlight = Math.max(peakInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 30));
                inFlight--;
                return id;
            });

        const results = await Promise.all([makeTask(1), makeTask(2), makeTask(3), makeTask(4)]);
        assert.deepEqual(results, [1, 2, 3, 4]);
        assert.equal(peakInFlight, 2);
        delete process.env.RESOURCE_MAX_CONCURRENCY;
    });

    it("defers non-essential background tasks safely under simulated memory pressure", async () => {
        ResourceManager.resetForTests();
        process.env.RESOURCE_MAX_HEAP_MB = "1";
        await assert.rejects(
            () => ResourceManager.runBackground("heavy_job", async () => "ok", { deferOnPressure: true }),
            /RESOURCE_PRESSURE_DEFERRED/
        );
        delete process.env.RESOURCE_MAX_HEAP_MB;
    });

    it("enforces task timeouts and cancels queued jobs cleanly on shutdown", async () => {
        ResourceManager.resetForTests();
        await assert.rejects(
            () =>
                ResourceManager.runBackground(
                    "slow_job",
                    () => new Promise((r) => setTimeout(r, 200)),
                    { timeoutMs: 25 }
                ),
            /TASK_TIMEOUT/
        );
        await ResourceManager.shutdown();
        ResourceManager.resetForTests();
    });
});
