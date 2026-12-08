import { Button } from "telegram/tl/custom/button";
import { ENV } from "../../../config/env";
import { ResourceManager } from "../../../core/resources";
import { probeAllDatabases } from "../../../data";
import { SpeedEngine } from "../../../speed/engine";
import { BotEvents } from "../../../telegram/bot/events";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { UserAccounts } from "../../../telegram/user/accounts";
import { HelpDocRepo } from "../../help/help.doc-repo";
import { FaqRepo } from "../../help/help.faq-repo";
import { HelpFlowStore } from "../../help/help.flow-store";
import { editMenuMessage } from "../../menus/screens";
import { buildDocManagerMenuView } from "../views/doc-manager";

export function isPanelOwner(userId: string): boolean {
    return Boolean(userId && ENV.OWNER_IDS.includes(String(userId)));
}

export function buildOwnerPanelMainMenu(): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const text = [
        `👑 **Samosa Owner Control Panel**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Select a control module below:`
    ].join("\n");

    const buttons = [
        [
            Button.inline("📊 Overview", Buffer.from("panel:overview")),
            Button.inline("👥 User Management", Buffer.from("panel:users"))
        ],
        [Button.inline("📚 Documentation Manager", Buffer.from("panel:docs"))],
        [
            Button.inline("🗄️ Database Management", Buffer.from("panel:database")),
            Button.inline("❌ Close Panel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

async function buildOverviewScreen(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const res = ResourceManager.getMetrics();
    const activeSessions = UserAccounts.getActiveUserIds().length;
    const registeredCmds = SpeedEngine.registry.listPrimaryCommands().length;
    const [botDocs, userbotDocs, faqs] = await Promise.all([
        HelpDocRepo.listSectionDocs("bot", true).catch(() => []),
        HelpDocRepo.listSectionDocs("userbot", true).catch(() => []),
        FaqRepo.listAllOrdered().catch(() => [])
    ]);

    const text = [
        `📊 **System Overview**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Environment:** \`${ENV.NODE_ENV}\``,
        `• **Uptime:** \`${Math.floor(process.uptime())}s\``,
        `• **Active User Sessions:** \`${activeSessions}\``,
        `• **Registered Runtime Commands:** \`${registeredCmds}\``,
        `• **Bot Docs:** \`${botDocs.length}\` | **Userbot Docs:** \`${userbotDocs.length}\` | **FAQs:** \`${faqs.length}\``,
        `• **Memory (RSS / Heap):** \`${res.rssMb} MB\` / \`${res.heapUsedMb} MB\``
    ].join("\n");

    return {
        text,
        buttons: [[Button.inline("🔙 Back", Buffer.from("panel:home"))]]
    };
}

function buildUserManagementScreen(): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const activeIds = UserAccounts.getActiveUserIds();
    const lines =
        activeIds.length === 0
            ? ["• _No active userbot sessions connected right now._"]
            : activeIds.slice(0, 15).map((uid) => {
                  const idInfo = UserAccounts.getIdentity(uid);
                  return `• \`${uid}\` — ${idInfo?.firstName || "User"} (${idInfo?.role || "USER"})`;
              });

    const text = [
        `👥 **User Management**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Connected Sessions:** \`${activeIds.length}\``,
        ``,
        ...lines
    ].join("\n");

    return {
        text,
        buttons: [[Button.inline("🔙 Back", Buffer.from("panel:home"))]]
    };
}

async function buildDatabaseManagementScreen(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const healthList = await probeAllDatabases().catch(() => []);
    const lines =
        healthList.length === 0
            ? ["• _No database health metrics available._"]
            : healthList.map((d) => {
                  const icon =
                      d.state === "HEALTHY"
                          ? "🟢"
                          : d.state === "UNCONFIGURED"
                          ? "⚪"
                          : "🔴";
                  const lat = typeof d.latencyMs === "number" ? ` (${d.latencyMs}ms)` : "";
                  return `• ${icon} **${d.name}:** \`${d.state}\`${lat}`;
              });

    const text = [
        `🗄️ **Database Management**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        ...lines
    ].join("\n");

    return {
        text,
        buttons: [[Button.inline("🔙 Back", Buffer.from("panel:home"))]]
    };
}

export function registerOwnerPanelHandlers(): void {
    const rejectNonPrivate = async (ctx: any) => {
        if (!isPanelOwner(ctx.senderId)) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "⛔ Permission denied. Owner access is required.",
                replyTo: ctx.message?.id
            });
            return;
        }
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: "⚠️ `/panel` is available only in private DM with the bot.",
            replyTo: ctx.message?.id
        });
    };

    BotEvents.registerGroupCommand("panel", rejectNonPrivate);
    BotEvents.registerChannelCommand("panel", rejectNonPrivate);

    BotEvents.registerDmCommand("panel", async (ctx) => {
        if (!ctx.isPrivateChat) {
            await rejectNonPrivate(ctx);
            return;
        }
        if (!isPanelOwner(ctx.senderId)) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "⛔ Permission denied. Owner access is required."
            });
            return;
        }
        await HelpFlowStore.clear(ctx.senderId);
        const menu = buildOwnerPanelMainMenu();
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: menu.text,
            buttons: menu.buttons
        });
    });

    ButtonRouter.registerPrefix("panel:", async (ctx) => {
        if (!isPanelOwner(ctx.userId)) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "⛔ Permission denied.", alert: true }).catch(() => {});
            }
            return;
        }

        await HelpFlowStore.clear(ctx.userId);

        if (ctx.data === "panel:home") {
            const menu = buildOwnerPanelMainMenu();
            await editMenuMessage(ctx.event, ctx.bot, menu.text, menu.buttons);
            return;
        }

        if (ctx.data === "panel:close") {
            await editMenuMessage(ctx.event, ctx.bot, "✅ Owner Control Panel closed.", []);
            return;
        }

        if (ctx.data === "panel:docs") {
            const view = buildDocManagerMenuView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "panel:overview") {
            const view = await buildOverviewScreen();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "panel:users") {
            const view = buildUserManagementScreen();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "panel:database") {
            const view = await buildDatabaseManagementScreen();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
        }
    });
}

