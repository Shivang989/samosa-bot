import { SpeedEngine } from "../../../speed/engine";
import { BotEvents } from "../../../telegram/bot/events";
import { HelpTargetAudience } from "../shared/types";

export interface RuntimeAvailabilityReport {
    botImplemented: boolean;
    userbotImplemented: boolean;
    summaryLabel: string;
}

/**
 * Read-only runtime inspector.
 * Verifies whether a documented command actually exists in BotEvents or SpeedEngine.registry
 * without ever registering, altering, or deleting runtime command implementations.
 */
export function inspectCommandRuntimeAvailability(
    commandKey: string,
    _targetAudience?: HelpTargetAudience
): RuntimeAvailabilityReport {
    const cleanKey = String(commandKey || "")
        .toLowerCase()
        .replace(/^[/.#]+/, "")
        .trim();

    if (!cleanKey) {
        return {
            botImplemented: false,
            userbotImplemented: false,
            summaryLabel: "⚪ Not Registered in Runtime"
        };
    }

    const botImplemented = BotEvents.isCommandRegistered(cleanKey);
    const userbotImplemented = Boolean(SpeedEngine.registry.resolve(`.${cleanKey}`));

    if (botImplemented && userbotImplemented) {
        return {
            botImplemented: true,
            userbotImplemented: true,
            summaryLabel: "🟢 Implemented (Bot & Userbot)"
        };
    }

    if (botImplemented) {
        return {
            botImplemented: true,
            userbotImplemented: false,
            summaryLabel: "🟢 Implemented (Bot)"
        };
    }

    if (userbotImplemented) {
        return {
            botImplemented: false,
            userbotImplemented: true,
            summaryLabel: "🟢 Implemented (Userbot)"
        };
    }

    return {
        botImplemented: false,
        userbotImplemented: false,
        summaryLabel: "⚪ Not Registered in Runtime"
    };
}
