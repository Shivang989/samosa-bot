import { BotEvents } from "../telegram/bot/events";
import { registerAssistCommands } from "./ai/assist";
import { registerOwnershipCommands } from "./ai/ownership";
import { registerAssistPackCommands } from "./ai/packs";
import { registerArchiveHandlers } from "./archive/watcher";
import { registerCleanupCommands } from "./cleanup/delete";
import { registerContactCommands } from "./contacts/quick-dm";
import { registerGroupCommands } from "./groups/moderation";
import { registerBotHelpCenterHandlers } from "./help/adapters/bot/bot-help-adapter";
import { registerUserbotHelpCenterHandlers } from "./help/adapters/userbot/userbot-help-adapter";
import { registerLoginFlowHandlers } from "./login/flow";
import { registerSessionManageHandlers } from "./login/manage";
import { registerMediaFunCommands } from "./media/fun";
import { registerMediaStickerCommands } from "./media/stickers";
import { registerMenuHandlers } from "./menus/screens";
import { registerStartHandlers } from "./menus/start";
import { registerOwnerPanelHandlers } from "./panel/control/owner-panel";
import { registerDmuiHandlers } from "./panel/dmui";
import { registerDocManagerHandlers } from "./panel/views/doc-manager";
import { registerPresenceCommands } from "./presence/status";
import { registerProfileCommands } from "./profile/clone";
import { registerSupportHandlers } from "./support/feedback";
import { registerSystemCommands } from "./system/info";
import { registerTaskCommands } from "./tasks/scheduler";
import { registerVaultCommands } from "./vault/items";

let registered = false;

export function registerAllFeatures(): void {
    if (registered) return;
    registered = true;

    registerSystemCommands();
    registerStartHandlers();
    registerMenuHandlers();
    registerLoginFlowHandlers();
    registerSessionManageHandlers();
    registerSupportHandlers();

    registerCleanupCommands();
    registerPresenceCommands();
    registerProfileCommands();
    registerContactCommands();
    registerVaultCommands();
    registerMediaStickerCommands();
    registerMediaFunCommands();

    registerGroupCommands();
    registerTaskCommands();
    registerArchiveHandlers();
    registerDmuiHandlers();
    registerOwnerPanelHandlers();
    registerDocManagerHandlers();
    registerBotHelpCenterHandlers();
    registerUserbotHelpCenterHandlers();

    registerAssistPackCommands();
    registerAssistCommands();
    registerOwnershipCommands();

    BotEvents.registerDmCommand("cancel", async (ctx) => {
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "ℹ️ No active operation to cancel." });
    });
}

