import { ENV } from "../config/env";
import { getDatabaseEndpoints } from "../config/databases";
import { DependencyHealth } from "../core/common-types";
import { logger } from "../core/logger";
import { setHealthProbe, startHealthServer } from "./health";

export async function bootApplication(): Promise<void> {
    logger.info("boot", "starting_samosa_foundation", {
        nodeEnv: ENV.NODE_ENV,
        ownerCount: ENV.OWNER_IDS.length
    });

    setHealthProbe(async (): Promise<DependencyHealth[]> => {
        return getDatabaseEndpoints(ENV).map((ep) => ({
            name: ep.name,
            required: ep.required,
            state: ep.configured ? "HEALTHY" : "UNCONFIGURED"
        }));
    });

    await startHealthServer(ENV.PORT);

    const configured = getDatabaseEndpoints(ENV)
        .filter((ep) => ep.configured)
        .map((ep) => ep.name);

    logger.info("boot", "foundation_ready", {
        port: ENV.PORT,
        configuredDatabases: configured
    });
}
