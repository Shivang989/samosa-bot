import { ENV } from "../config/env";
import { getDatabaseEndpoints } from "../config/databases";
import { DependencyHealth } from "../core/common-types";
import { logger } from "../core/logger";
import { initializeDatabases, probeAllDatabases } from "../data";
import { Archiver } from "../features/archive/watcher";
import { registerAllFeatures } from "../features/register";
import { startTaskWorker } from "../features/tasks/worker";
import { BotClient } from "../telegram/bot/client";
import { UserAccounts } from "../telegram/user/accounts";
import { setHealthProbe, startHealthServer } from "./health";

export async function bootApplication(): Promise<void> {
    logger.info("boot", "starting_samosa_runtime", {
        nodeEnv: ENV.NODE_ENV,
        ownerCount: ENV.OWNER_IDS.length
    });

    registerAllFeatures();

    setHealthProbe(async (): Promise<DependencyHealth[]> => {
        const dbHealth = await probeAllDatabases();
        return [...dbHealth, BotClient.probeHealth(), UserAccounts.probeHealth()];
    });

    await startHealthServer(ENV.PORT);
    await initializeDatabases();
    await Archiver.initWatchers();

    const restoredSessions = await UserAccounts.restoreAllSessions();
    startTaskWorker();
    void BotClient.start();

    const configured = getDatabaseEndpoints(ENV).filter((ep) => ep.configured).map((ep) => ep.name);
    logger.info("boot", "runtime_operational", { port: ENV.PORT, configuredDatabases: configured, restoredSessions });
}
