import { BotEvents } from "../telegram/bot/events";
import { registerAssistCommands } from "./ai/assist";
import { registerOwnershipCommands } from "./ai/ownership";
import { registerAssistPackCommands } from "./ai/packs";
import { registerArchiveHandlers } from "./archive/watcher";
import { registerCleanupCommands } from "./cleanup/delete";
import { registerContactCommands } from "./contacts/quick-dm";
import { registerGroupCommands } from "./groups/moderation";
import { registerLoginFlowHandlers } from "./login/flow";
import { registerSessionManageHandlers } from "./login/manage";
import { registerMediaFunCommands } from "./media/fun";
import { registerMediaStickerCommands } from "./media/stickers";
import { registerMenuHandlers } from "./menus/screens";
import { registerStartHandlers } from "./menus/start";
import { registerDmuiHandlers } from "./panel/dmui";
import { registerOwnerPanelHandlers } from "./panel/control/owner-panel";
import { registerDocManagerHandlers } from "./panel/views/doc-manager";
import { registerCommandManagerHandlers } from "./help/commands/command-panel";
import { registerCategoryManagerHandlers } from "./help/categories/category-panel";
import { registerGuideEditorHandlers } from "./help/guides/guide-panel";
import { registerMediaLibraryHandlers } from "./help/media/media-panel";
import { registerLanguageManagerHandlers } from "./help/translations/translation-panel";
import { registerSearchPanelHandlers } from "./help/search/search-panel";
import { registerBotHelpCenterHandlers } from "./help/adapters/bot/bot-help-adapter";
import { registerUserbotHelpCenterHandlers } from "./help/adapters/userbot/userbot-help-adapter";
import { registerTutorialManagerHandlers } from "./help/tutorials/tutorial-panel";
import { registerBotTutorialRunnerHandlers } from "./help/tutorials/tutorial-runner";
import { registerPublishingAndRevisionHandlers } from "./help/publishing/publishing-panel";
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

    // Batch 1: Diagnostics, Menus, Start, Login & Support
    registerSystemCommands();
    registerStartHandlers();
    registerMenuHandlers();
    registerLoginFlowHandlers();
    registerSessionManageHandlers();
    registerSupportHandlers();

    // Batch 2: Cleanup, Presence, Profile Cloning, Contacts, Vault & Media/Stickers
    registerCleanupCommands();
    registerPresenceCommands();
    registerProfileCommands();
    registerContactCommands();
    registerVaultCommands();
    registerMediaStickerCommands();
    registerMediaFunCommands();

    // Batch 3: Group Moderation, Scheduled Tasks, Archiver & DMUI Panel
    registerGroupCommands();
    registerTaskCommands();
    registerArchiveHandlers();
    registerDmuiHandlers();
    registerOwnerPanelHandlers();
    registerDocManagerHandlers();
    registerCommandManagerHandlers();
    registerCategoryManagerHandlers();
    registerGuideEditorHandlers();
    registerMediaLibraryHandlers();
    registerLanguageManagerHandlers();
    registerSearchPanelHandlers();
    registerBotHelpCenterHandlers();
    registerUserbotHelpCenterHandlers();
    registerTutorialManagerHandlers();
    registerBotTutorialRunnerHandlers();
    registerPublishingAndRevisionHandlers();

    // Batch 4: AI Assistant, Autonomous Away Proxy, Sticker Packs & Ownership
    registerAssistPackCommands();
    registerAssistCommands();
    registerOwnershipCommands();

    BotEvents.registerDmCommand("cancel", async (ctx) => {
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "ℹ️ No active operation to cancel." });
    });
}
