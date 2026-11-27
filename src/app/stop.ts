import { logger } from "../core/logger";
import { closeAllDatabases } from "../data";
import { BotClient } from "../telegram/bot/client";
import { UserAccounts } from "../telegram/user/accounts";
import { stopHealthServer } from "./health";

let isShuttingDown = false;

export async function stopApplication(signal: string, exitCode = 0): Promise<never> {
    if (isShuttingDown) {
        process.exit(exitCode);
    }
    isShuttingDown = true;

    logger.info("shutdown", "teardown_started", { signal });

    try {
        await BotClient.stop();
        await UserAccounts.disconnectAll();
        await stopHealthServer();
        await closeAllDatabases();
        logger.info("shutdown", "teardown_complete");
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error("shutdown", "teardown_error", { message });
    }

    process.exit(exitCode);
}

export function registerShutdownHandlers(): void {
    process.on("SIGTERM", () => {
        void stopApplication("SIGTERM", 0);
    });

    process.on("SIGINT", () => {
        void stopApplication("SIGINT", 0);
    });

    process.on("uncaughtException", (err: Error) => {
        logger.error("process", "uncaught_exception", { message: err.message });
        void stopApplication("UNCAUGHT_EXCEPTION", 1);
    });

    process.on("unhandledRejection", (reason: unknown) => {
        const message = reason instanceof Error ? reason.message : String(reason);
        logger.warn("process", "unhandled_rejection", { message });
    });
}
