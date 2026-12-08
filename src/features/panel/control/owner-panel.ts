import { Button } from "telegram/tl/custom/button";
import { ENV } from "../../../config/env";
import { ResourceManager } from "../../../core/resources";
import { probeAllDatabases } from "../../../data";
import { SpeedEngine } from "../../../speed/engine";
import { BotEvents } from "../../../telegram/bot/events";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { UserAccounts } from "../../../telegram/user/accounts";
import { HelpPermissions, isRootOwner } from "../../help/permissions/help-permissions";
import { fetchDocumentationDashboardStats } from "../../help/shared/stats";
import { editMenuMessage } from "../../menus/screens";
import { getDmStartConfig } from "../dmui.storage";
import { seedDefaultDocumentation } from "../../help/seeder/default-docs-seeder";
import { seedHindiTranslations } from "../../help/seeder/hindi-docs-seeder";
import {
    buildDocManagerDashboardView,
    canAccessDocumentationManager
} from "../views/doc-manager";

export function buildOwnerPanelMainMenu(live?: {
    activeSessions: number;
    registeredCmds: number;
    publishedCommands: number;
    totalCommands: number;
    banner?: string;
}): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const activeSessions = live?.activeSessions ?? UserAccounts.getActiveUserIds().length;
    const registeredCmds = live?.registeredCmds ?? SpeedEngine.registry.listPrimaryCommands().length;
    const docSummary = live
        ? `\`${live.publishedCommands}\` published / \`${live.totalCommands}\` total`
        : `Ready`;

    const lines: string[] = [];
    if (live?.banner) {
        lines.push(live.banner, ``);
    }
    lines.push(
        `👑 **Samosa Owner Control Panel**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Active Userbots:** \`${activeSessions}\` | **Runtime Cmds:** \`${registeredCmds}\``,
        `• **Help Docs:** ${docSummary} | **TZ:** \`${ENV.TIMEZONE}\``,
        `• **Uptime:** \`${Math.floor(process.uptime())}s\` (` + `\`${ENV.NODE_ENV}\`)`,
        ``,
        `Select a control module or quick action below:`
    );

    const buttons = [
        [
            Button.inline("📊 Overview", Buffer.from("panel:overview")),
            Button.inline("⚙️ General Settings", Buffer.from("panel:general"))
        ],
        [
            Button.inline("👥 User Management", Buffer.from("panel:users")),
            Button.inline("🔐 Security & Access", Buffer.from("panel:security"))
        ],
        [Button.inline("📚 Documentation Manager", Buffer.from("panel:docs"))],
        [
            Button.inline("🛠️ DM /start Manager", Buffer.from("panel:open_dmui")),
            Button.inline("🌱 Sync Built-in Docs", Buffer.from("panel:seed_docs"))
        ],
        [
            Button.inline("🗄️ Database Management", Buffer.from("panel:database")),
            Button.inline("📈 Analytics & Logs", Buffer.from("panel:analytics"))
        ],
        [Button.inline("❌ Close Panel", Buffer.from("panel:close"))]
    ];

    return { text: lines.join("\n"), buttons };
}

export async function buildOwnerPanelLiveMenu(banner?: string): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const docStats = await fetchDocumentationDashboardStats().catch(() => ({
        publishedCommands: 0,
        totalCommands: 0
    }));
    return buildOwnerPanelMainMenu({
        activeSessions: UserAccounts.getActiveUserIds().length,
        registeredCmds: SpeedEngine.registry.listPrimaryCommands().length,
        publishedCommands: docStats.publishedCommands,
        totalCommands: docStats.totalCommands,
        banner
    });
}

async function buildOverviewScreen(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const res = ResourceManager.getMetrics();
    const activeSessions = UserAccounts.getActiveUserIds().length;
    const registeredCmds = SpeedEngine.registry.listPrimaryCommands().length;
    const docStats = await fetchDocumentationDashboardStats();

    const text = [
        `📊 **System Overview**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Environment:** \`${ENV.NODE_ENV}\``,
        `• **Uptime:** \`${Math.floor(process.uptime())}s\``,
        `• **Active User Sessions:** \`${activeSessions}\``,
        `• **Registered Runtime Commands:** \`${registeredCmds}\``,
        `• **Published Help Commands:** \`${docStats.publishedCommands}\` / \`${docStats.totalCommands}\``,
        `• **Memory (RSS / Heap):** \`${res.rssMb} MB\` / \`${res.heapUsedMb} MB\``
    ].join("\n");

    return {
        text,
        buttons: [[Button.inline("⬅️ Back to Owner Panel", Buffer.from("panel:home"))]]
    };
}

async function buildGeneralSettingsScreen(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const dmConfig = await getDmStartConfig().catch(() => ({ text: null, media: null }));
    const text = [
        `⚙️ **General Settings**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Configured Timezone:** \`${ENV.TIMEZONE}\``,
        `• **Userbot Prefixes:** \`.\` and \`#\``,
        `• **Custom DM /start Text:** ${dmConfig.text ? "✅ Configured" : "⚪ Default"}`,
        `• **Custom DM /start Media:** ${dmConfig.media ? `✅ ${dmConfig.media.mediaType}` : "⚪ None"}`,
        ``,
        `_Use \`/dmui\` in private DM to edit the DM \`/start\` greeting or media._`
    ].join("\n");

    return {
        text,
        buttons: [
            [Button.inline("🛠️ Open DM /start Manager", Buffer.from("panel:open_dmui"))],
            [Button.inline("⬅️ Back to Owner Panel", Buffer.from("panel:home"))]
        ]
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
        buttons: [[Button.inline("⬅️ Back to Owner Panel", Buffer.from("panel:home"))]]
    };
}

async function buildSecurityAccessScreen(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const admins = await HelpPermissions.listAuthorizedAdmins();
    const text = [
        `🔐 **Security & Access**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Root Owners:** \`${ENV.OWNER_IDS.join(", ")}\``,
        `• **Session Encryption:** AES-256-GCM (\`enc:v1:\`)`,
        `• **Authorized Documentation Admins:** \`${admins.length}\``,
        ``,
        ...admins.map((a) => `• \`${a.userId}\` — \`${a.permissions.length}\` permissions`)
    ].join("\n");

    return {
        text,
        buttons: [[Button.inline("⬅️ Back to Owner Panel", Buffer.from("panel:home"))]]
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
        buttons: [[Button.inline("⬅️ Back to Owner Panel", Buffer.from("panel:home"))]]
    };
}

function buildAnalyticsLogsScreen(): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const stats = SpeedEngine.getMetricsReport();
    const text = [
        `📈 **Analytics & Logs**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Total Executed Commands:** \`${stats.totalCommands}\``,
        `• **Total Command Errors:** \`${stats.totalErrors}\``,
        `• **L1 Cache Hit Rate:** \`${stats.cacheHitRatePct}%\` (\`${stats.cacheHits}\` hits / \`${stats.cacheMisses}\` misses)`
    ].join("\n");

    return {
        text,
        buttons: [
            [Button.inline("📜 Documentation Activity Log", Buffer.from("docmgr:audit:home:0"))],
            [Button.inline("⬅️ Back to Owner Panel", Buffer.from("panel:home"))]
        ]
    };
}

export function registerOwnerPanelHandlers(): void {
    const rejectNonPrivate = async (ctx: any) => {
        if (!(await canAccessDocumentationManager(ctx.senderId))) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "⛔ Permission denied. This control panel is restricted to authorized administrators.",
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
        if (!(await canAccessDocumentationManager(ctx.senderId))) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "⛔ Permission denied. Owner or Documentation Admin privileges are required."
            });
            return;
        }

        const menu = await buildOwnerPanelLiveMenu();
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: menu.text,
            buttons: menu.buttons
        });
    });

    ButtonRouter.registerPrefix("panel:", async (ctx) => {
        if (!(await canAccessDocumentationManager(ctx.userId))) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "⛔ Permission denied.", alert: true }).catch(() => {});
            }
            return;
        }

        if (ctx.data === "panel:home") {
            const menu = await buildOwnerPanelLiveMenu();
            await editMenuMessage(ctx.event, ctx.bot, menu.text, menu.buttons);
            return;
        }

        if (ctx.data === "panel:close") {
            await editMenuMessage(ctx.event, ctx.bot, "✅ Owner Control Panel closed.", []);
            return;
        }

        if (ctx.data === "panel:docs") {
            const view = await buildDocManagerDashboardView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (!isRootOwner(ctx.userId)) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({
                        message: "⛔ Sub-admins can only access Documentation Manager.",
                        alert: true
                    })
                    .catch(() => {});
            }
            return;
        }

        if (ctx.data === "panel:overview") {
            const view = await buildOverviewScreen();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "panel:general") {
            const view = await buildGeneralSettingsScreen();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "panel:seed_docs") {
            const rep = await seedDefaultDocumentation();
            const hiRep = await seedHindiTranslations();
            const banner = `✅ **Docs Synced:** \`${rep.implementedRuntimeCommands.length}\` runtime cmds verified (\`+${rep.seededCommands.length}\` EN, \`+${hiRep.seededCommands.length}\` HI).`;
            const menu = await buildOwnerPanelLiveMenu(banner);
            await editMenuMessage(ctx.event, ctx.bot, menu.text, menu.buttons);
            return;
        }

        if (ctx.data === "panel:open_dmui") {
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🛠️ **DM \`/start\` Message Manager**\n\nChoose what you want to configure for the bot's private \`/start\` response:`,
                [
                    [
                        Button.inline("Media", Buffer.from("dmui:media")),
                        Button.inline("Text", Buffer.from("dmui:text"))
                    ],
                    [Button.inline("⬅️ Back to Owner Panel", Buffer.from("panel:home"))]
                ]
            );
            return;
        }

        if (ctx.data === "panel:users") {
            const view = buildUserManagementScreen();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "panel:security") {
            const view = await buildSecurityAccessScreen();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "panel:database") {
            const view = await buildDatabaseManagementScreen();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "panel:analytics") {
            const view = buildAnalyticsLogsScreen();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
        }
    });
}
