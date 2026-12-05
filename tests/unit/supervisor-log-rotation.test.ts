import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { RotatingLogWriter } from "../../src/cli/log-rotator";
import {
    computeRestartBackoffMs,
    detectExternalSupervisorConflict,
    resolveSupervisorPaths,
    runSupervisorRecoveryDrill
} from "../../src/cli/supervisor";

describe("Samosa Termux / PM2 Process Supervision & Log Rotation Suite", () => {
    it("1. Rotates log files automatically at maxBytes, enforces maxFiles retention, and redacts secrets", () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "samosa-logrot-"));
        try {
            const logFile = path.join(tmpDir, "samosa.out.log");
            const writer = new RotatingLogWriter({
                filePath: logFile,
                maxBytes: 1200,
                maxFiles: 3,
                redact: true
            });

            for (let i = 0; i < 80; i++) {
                writer.writeLine(
                    `entry=${i} uri=mongodb+srv://admin:secretpass@cluster0.mongodb.net/samosa token=123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ12345`
                );
            }

            const archives = writer.listArchives();
            assert.equal(archives.length, 3);
            assert.equal(fs.existsSync(`${logFile}.4`), false);

            const activeContent = fs.readFileSync(logFile, "utf8");
            assert.equal(activeContent.includes("secretpass"), false);
            assert.equal(activeContent.includes("ABCDEFGHIJKLMNOPQRSTUVWXYZ12345"), false);
            assert.match(activeContent, /\[REDACTED_URI\]/);
            assert.match(activeContent, /\[REDACTED_BOT_TOKEN\]/);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it("2. Computes bounded exponential restart backoff accurately", () => {
        assert.equal(computeRestartBackoffMs(1, 1000, 30000), 1000);
        assert.equal(computeRestartBackoffMs(2, 1000, 30000), 2000);
        assert.equal(computeRestartBackoffMs(3, 1000, 30000), 4000);
        assert.equal(computeRestartBackoffMs(10, 1000, 30000), 30000);
    });

    it("3. Executes live crash-recovery drill (SIGKILL -> automatic respawn -> HTTP /live recovery -> clean teardown)", async () => {
        const drill = await runSupervisorRecoveryDrill();
        assert.equal(drill.ok, true);
        assert.notEqual(drill.initialWorkerPid, drill.recoveredWorkerPid);
        assert.ok(drill.restartCount >= 1);
        assert.ok(drill.recoveryDurationMs < 6000);
    });

    it("4. Validates PM2 ecosystem.config.cjs and Termux:Boot installer script", () => {
        const ecoPath = path.resolve("ecosystem.config.cjs");
        assert.equal(fs.existsSync(ecoPath), true);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const eco = require(ecoPath);
        assert.equal(eco.apps[0].name, "samosa-bot");
        assert.equal(eco.apps[0].autorestart, true);
        assert.equal(eco.apps[0].max_memory_restart, "380M");

        assert.equal(eco.apps[0].env.SAMOSA_PM2_MANAGED, "1");

        const bootInstaller = path.resolve("scripts/install-termux-boot.sh");
        assert.equal(fs.existsSync(bootInstaller), true);

        const conflict = detectExternalSupervisorConflict(resolveSupervisorPaths(os.tmpdir()), 59999);
        assert.equal(conflict, null);
    });
});
