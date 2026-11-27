import { bootApplication } from "./app/boot";
import { registerShutdownHandlers, stopApplication } from "./app/stop";
import { logger } from "./core/logger";

registerShutdownHandlers();

bootApplication().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("boot", "fatal_startup_failure", { message });
    void stopApplication("BOOT_FAILURE", 1);
});
