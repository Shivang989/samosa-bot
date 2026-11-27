import { ENV } from "../config/env";
import { getDatabaseEndpoints } from "../config/databases";
import { logger } from "../core/logger";
import { initializeDatabases, probeAllDatabases } from "../data";
import { setHealthProbe, startHealthServer } from "./health";

export async function bootApplication(): Promise<void> {
    logger.info("boot", "starting_samosa_runtime", {
        nodeEnv: ENV.NODE_ENV,
        ownerCount: ENV.OWNER_IDS.length
    });

    setHealthProbe(probeAllDatabases);
    await startHealthServer(ENV.PORT);
    await initializeDatabases();

    const configured = getDatabaseEndpoints(ENV)
        .filter((ep) => ep.configured)
        .map((ep) => ep.name);

    logger.info("boot", "databases_initialized", {
        port: ENV.PORT,
        configuredDatabases: configured
    });
}
