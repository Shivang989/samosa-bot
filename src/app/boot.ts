import { ENV } from "../config/env";
import { runProductionStartupChecklist } from "../config/startup-check";
import { getDatabaseEndpoints } from "../config/databases";
import { DependencyHealth } from "../core/common-types";
import { logger } from "../core/logger";
import { initializeDatabases, probeAllDatabases } from "../data";
import { Archiver } from "../features/archive/watcher";
import { registerAllFeatures } from "../features/register";
import { seedDefaultDocumentation } from "../features/help/seeder/default-docs-seeder";
import { seedHindiTranslations } from "../features/help/seeder/hindi-docs-seeder";
import { startTaskWorker } from "../features/tasks/worker";
import { BotClient } from "../telegram/bot/client";
import { UserAccounts } from "../telegram/user/accounts";
import { isProcessAlive, resolveSupervisorPaths } from "../cli/supervisor";
import fs from "fs";
import { setHealthProbe, startHealthServer } from "./health";

export async function bootApplication(): Promise<void> {
    if (process.env.SAMOSA_PM2_MANAGED === "1") {
        try {
            const supPaths = resolveSupervisorPaths();
            if (fs.existsSync(supPaths.stateFile)) {
                const raw = JSON.parse(fs.readFileSync(supPaths.stateFile, "utf8"));
                if (raw && isProcessAlive(raw.supervisorPid)) {
                    throw new Error(
                        `SUPERVISOR_CONFLICT: Native Samosa supervisor (PID ${raw.supervisorPid}) is already running. Run "npm run service:stop" before starting under PM2.`
                    );
                }
            }
        } catch (err: unknown) {
            if (err instanceof Error && err.message.startsWith("SUPERVISOR_CONFLICT:")) {
                throw err;
            }
        }
    }

    const preflight = runProductionStartupChecklist(ENV);
    if (!preflight.ok) {
        throw new Error(`STARTUP_PREFLIGHT_FAILED: ${preflight.errors.join("; ")}`);
    }
    if (preflight.warnings.length > 0) {
        logger.warn("boot", "startup_preflight_warnings", {
            warnings: preflight.warnings.join(" | ")
        });
    }

    logger.info("boot", "starting_samosa_runtime", {
        nodeEnv: ENV.NODE_ENV,
        ownerCount: ENV.OWNER_IDS.length,
        timezone: ENV.TIMEZONE
    });

    registerAllFeatures();

    setHealthProbe(async (): Promise<DependencyHealth[]> => {
        const dbHealth = await probeAllDatabases();
        return [...dbHealth, BotClient.probeHealth(), UserAccounts.probeHealth()];
    });

    await initializeDatabases();
    await seedDefaultDocumentation().catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn("boot", "default_help_seed_warning", { message });
    });
    await seedHindiTranslations().catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn("boot", "hindi_help_seed_warning", { message });
    });
    await startHealthServer(ENV.PORT);
    await Archiver.initWatchers();

    const restoredSessions = await UserAccounts.restoreAllSessions();
    startTaskWorker();
    void BotClient.start();

    const configured = getDatabaseEndpoints(ENV).filter((ep) => ep.configured).map((ep) => ep.name);
    logger.info("boot", "runtime_operational", { port: ENV.PORT, configuredDatabases: configured, restoredSessions });
}
