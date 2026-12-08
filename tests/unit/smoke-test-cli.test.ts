import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";
process.env.OWNER_IDS = "8210345021";

import { setHealthProbe } from "../../src/app/health";
import { runSmokeTest } from "../../src/cli/smoke-test";
import { setHelpDbForTests } from "../../src/features/help/help.collections";

describe("Samosa Smoke Test CLI", () => {
    afterEach(() => {
        setHelpDbForTests(null);
    });

    it("1. Passes all HTTP, HEAD, readiness, and Help Center v2 checks in offline mode", async () => {
        const report = await runSmokeTest({ offline: true });
        assert.equal(report.ok, true, `Failed checks: ${JSON.stringify(report.checks.filter((c) => !c.passed))}`);
        assert.equal(report.failedChecks, 0);
        assert.ok(report.totalChecks >= 6);

        const healthCheck = report.checks.find((c) => c.name.includes("/ready"));
        assert.ok(healthCheck?.passed);

        const helpHtmlCheck = report.checks.find((c) => c.name.includes("HEAD & GET /help"));
        assert.ok(helpHtmlCheck?.passed);

        const helpLandingCheck = report.checks.find((c) => c.name.includes("/api/help/landing"));
        assert.ok(helpLandingCheck?.passed);
    });

    it("2. Reports failed check cleanly when target server URL is unreachable", async () => {
        setHealthProbe(async () => []);
        const report = await runSmokeTest({ baseUrl: "http://127.0.0.1:59999", offline: true });
        assert.equal(report.ok, false);
        assert.ok(report.failedChecks > 0);
    });
});
