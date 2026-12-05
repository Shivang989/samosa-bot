import { Button } from "telegram/tl/custom/button";
import { HelpAudit } from "../../help/audit/help-audit";
import { HelpPermissions, isRootOwner } from "../../help/permissions/help-permissions";
import { fetchDocumentationDashboardStats } from "../../help/shared/stats";
import { HelpPermission } from "../../help/shared/types";
import { formatLastConnectTimestamp } from "../../login/session-timestamp";
import { BotEvents } from "../../../telegram/bot/events";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { editMenuMessage } from "../../menus/screens";
import { buildCommandManagerMenuView } from "../../help/commands/command-panel";
import { buildCategoryManagerHomeView } from "../../help/categories/category-panel";
import { buildGuideEditorHomeView } from "../../help/guides/guide-panel";
import { buildMediaLibraryHomeView } from "../../help/media/media-panel";
import { buildLanguageManagerHomeView } from "../../help/translations/translation-panel";
import { buildSearchDiscoveryPanelView } from "../../help/search/search-panel";
import { buildTutorialManagerHomeView } from "../../help/tutorials/tutorial-panel";
import { seedDefaultDocumentation } from "../../help/seeder/default-docs-seeder";
import { seedHindiTranslations } from "../../help/seeder/hindi-docs-seeder";
import { buildPlatformVisibilityHomeView, buildPublishingAndPermissionsHomeView, buildRevisionHistoryHomeView } from "../../help/publishing/publishing-panel";

const AUDIT_PAGE_SIZE = 6;

const SECTION_PERMISSION_MAP: Record<string, HelpPermission | null> = {
    cmd: "help.command.edit",
    cat: "help.category.manage",
    guide: "help.guide.edit",
    media: "help.media.manage",
    lang: "help.translation.edit",
    tut: "help.tutorial.manage",
    search: null,
    vis: "help.publish",
    rev: "help.revision.restore",
    pubperm: "help.publish"
};

export async function canAccessDocumentationManager(userId: string): Promise<boolean> {
    if (isRootOwner(userId)) return true;
    return HelpPermissions.hasAnyDocAdminPermission(userId);
}

export async function buildDocManagerDashboardView(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const stats = await fetchDocumentationDashboardStats();

    const activityLines: string[] = [];
    if (stats.recentActivities.length === 0) {
        activityLines.push("• _No documentation activity recorded yet._");
    } else {
        for (const item of stats.recentActivities) {
            const ts = formatLastConnectTimestamp(new Date(item.createdAt));
            activityLines.push(
                `• **${item.action}** (\`${item.entityId}\`) — by ${item.actorName} (\`${item.actorId}\`) · ${ts}`
            );
        }
    }

    const text = [
        `📚 **Samosa Documentation Manager**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `📊 **Live Documentation Metrics:**`,
        `• **Total Commands:** \`${stats.totalCommands}\``,
        `• **Published Commands:** \`${stats.publishedCommands}\``,
        `• **Draft Commands:** \`${stats.draftCommands}\``,
        `• **Published Guides:** \`${stats.publishedGuides}\``,
        `• **Video Tutorials:** \`${stats.videoTutorials}\``,
        `• **Interactive Tutorials:** \`${stats.interactiveTutorials}\``,
        `• **Available Languages:** \`${stats.availableLanguages}\``,
        ``,
        `🕒 **Recent Documentation Activity:**`,
        ...activityLines,
        ``,
        `⚡ **Quick Actions & Management:**`
    ].join("\n");

    const buttons = [
        [
            Button.inline("➕ Add Command", Buffer.from("docmgr:cmd:add")),
            Button.inline("📝 Create Guide", Buffer.from("docmgr:guide:add"))
        ],
        [
            Button.inline("🎓 Add Tutorial", Buffer.from("docmgr:tut:add")),
            Button.inline("🖼️ Upload Media", Buffer.from("docmgr:media:add"))
        ],
        [
            Button.inline("🌐 Manage Translations", Buffer.from("docmgr:lang:home")),
            Button.inline("🚀 Publish Changes", Buffer.from("docmgr:publish:home"))
        ],
        [Button.inline("🌱 Seed Built-in Docs", Buffer.from("docmgr:seed:run"))],
        [Button.inline("🗂️ All 11 Management Sections", Buffer.from("docmgr:menu"))],
        [Button.inline("⬅️ Back to Owner Panel", Buffer.from("panel:home"))]
    ];

    return { text, buttons };
}

export function buildDocManagerMainMenuView(): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const text = [
        `🗂️ **Documentation Manager — Main Menu**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Select an independent documentation module below:`
    ].join("\n");

    const buttons = [
        [
            Button.inline("1️⃣ Command Manager", Buffer.from("docmgr:sec:cmd")),
            Button.inline("2️⃣ Category Manager", Buffer.from("docmgr:sec:cat"))
        ],
        [
            Button.inline("3️⃣ Guide Editor", Buffer.from("docmgr:sec:guide")),
            Button.inline("4️⃣ Media Library", Buffer.from("docmgr:sec:media"))
        ],
        [
            Button.inline("5️⃣ Language Manager", Buffer.from("docmgr:sec:lang")),
            Button.inline("6️⃣ Interactive Tutorials", Buffer.from("docmgr:sec:tut"))
        ],
        [
            Button.inline("7️⃣ Search & Discovery", Buffer.from("docmgr:sec:search")),
            Button.inline("8️⃣ Platform Visibility", Buffer.from("docmgr:sec:vis"))
        ],
        [
            Button.inline("9️⃣ Revision History", Buffer.from("docmgr:sec:rev")),
            Button.inline("🔟 Publishing & Permissions", Buffer.from("docmgr:sec:pubperm"))
        ],
        [Button.inline("1️⃣1️⃣ Activity Log", Buffer.from("docmgr:audit:home:0"))],
        [
            Button.inline("⬅️ Back", Buffer.from("docmgr:home")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function buildAuditLogView(page: number): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const safePage = Math.max(0, Math.floor(page));
    const offset = safePage * AUDIT_PAGE_SIZE;
    const entries = await HelpAudit.listRecent(AUDIT_PAGE_SIZE + 1, offset);
    const hasNext = entries.length > AUDIT_PAGE_SIZE;
    const visible = entries.slice(0, AUDIT_PAGE_SIZE);

    const lines: string[] = [
        `📜 **Documentation Activity Log (Page ${safePage + 1})**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    ];

    if (visible.length === 0) {
        lines.push("_No documentation activity entries found on this page._");
    } else {
        for (const item of visible) {
            const ts = formatLastConnectTimestamp(new Date(item.createdAt));
            lines.push(
                `• **${item.action}** [${item.entityType}:\`${item.entityId}\`]\n  _${item.summary}_ — ${item.actorName} (\`${item.actorId}\`) · ${ts}`
            );
        }
    }

    const navRow: ReturnType<typeof Button.inline>[] = [];
    if (safePage > 0) {
        navRow.push(Button.inline("⬅️ Prev", Buffer.from(`docmgr:audit:home:${safePage - 1}`)));
    }
    if (hasNext) {
        navRow.push(Button.inline("Next ➡️", Buffer.from(`docmgr:audit:home:${safePage + 1}`)));
    }

    const buttons: ReturnType<typeof Button.inline>[][] = [];
    if (navRow.length > 0) {
        buttons.push(navRow);
    }
    buttons.push([
        Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
        Button.inline("❌ Cancel", Buffer.from("panel:close"))
    ]);

    return { text: lines.join("\n"), buttons };
}

async function buildPublishingAndPermissionsView(userId: string): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const admins = await HelpPermissions.listAuthorizedAdmins();
    const userPerms = await HelpPermissions.getUserPermissions(userId);

    const adminLines = admins.map(
        (a) =>
            `• \`${a.userId}\`${isRootOwner(a.userId) ? " **(Root Owner)**" : ""}: \`${a.permissions.length}\` permissions`
    );

    const text = [
        `🔐 **Publishing & Admin Permissions**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Your Active Permissions:** \`${userPerms.length}\``,
        `• **Can Publish:** ${userPerms.includes("help.publish") ? "✅ Yes" : "❌ No"}`,
        `• **Can Manage Admins:** ${userPerms.includes("help.permission.manage") ? "✅ Yes" : "❌ No"}`,
        ``,
        `👥 **Authorized Documentation Operators:**`,
        ...adminLines
    ].join("\n");

    return {
        text,
        buttons: [
            [
                Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
                Button.inline("❌ Cancel", Buffer.from("panel:close"))
            ]
        ]
    };
}

function buildSectionShellView(sectionKey: string): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const titles: Record<string, string> = {
        cmd: "1️⃣ Command Manager",
        cat: "2️⃣ Category Manager",
        guide: "3️⃣ Guide Editor",
        media: "4️⃣ Media Library",
        lang: "5️⃣ Language Manager",
        tut: "6️⃣ Interactive Tutorials",
        search: "7️⃣ Search & Discovery",
        vis: "8️⃣ Platform Visibility",
        rev: "9️⃣ Revision History"
    };

    const title = titles[sectionKey] || "Documentation Module";
    const text = [
        `**${title}**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Module access verified. Select an action or return to the Documentation Manager menu.`
    ].join("\n");

    return {
        text,
        buttons: [
            [
                Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
                Button.inline("❌ Cancel", Buffer.from("panel:close"))
            ]
        ]
    };
}

export function registerDocManagerHandlers(): void {
    BotEvents.registerDmCommand("docs", async (ctx) => {
        if (!ctx.isPrivateChat) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "⚠️ Documentation Manager is available only in private DM.",
                replyTo: ctx.message?.id
            });
            return;
        }
        if (!(await canAccessDocumentationManager(ctx.senderId))) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "⛔ Permission denied. Documentation Manager requires Owner or Doc Admin access."
            });
            return;
        }
        const view = await buildDocManagerDashboardView();
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: view.text,
            buttons: view.buttons
        });
    });

    ButtonRouter.registerPrefix("docmgr:", async (ctx) => {
        if (!(await canAccessDocumentationManager(ctx.userId))) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "⛔ Permission denied.", alert: true }).catch(() => {});
            }
            return;
        }

        if (ctx.data === "docmgr:home") {
            const view = await buildDocManagerDashboardView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:menu") {
            const view = buildDocManagerMainMenuView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("docmgr:audit:home:")) {
            const page = Number(ctx.data.split(":")[3] || "0") || 0;
            const view = await buildAuditLogView(page);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:sec:pubperm" || ctx.data === "docmgr:publish:home") {
            const view = await buildPublishingAndPermissionsHomeView(ctx.userId);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("docmgr:sec:")) {
            const sectionKey = ctx.data.slice("docmgr:sec:".length);
            const requiredPerm = SECTION_PERMISSION_MAP[sectionKey];
            if (requiredPerm && !(await HelpPermissions.hasPermission(ctx.userId, requiredPerm))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event
                        .answer({ message: `⛔ Requires permission: ${requiredPerm}`, alert: true })
                        .catch(() => {});
                }
                return;
            }
            if (sectionKey === "cmd") {
                const view = buildCommandManagerMenuView();
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
            if (sectionKey === "cat") {
                const view = await buildCategoryManagerHomeView();
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
            if (sectionKey === "guide") {
                const view = await buildGuideEditorHomeView();
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
            if (sectionKey === "media") {
                const view = await buildMediaLibraryHomeView();
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
            if (sectionKey === "lang") {
                const view = await buildLanguageManagerHomeView();
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
            if (sectionKey === "search") {
                const view = await buildSearchDiscoveryPanelView();
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
            if (sectionKey === "tut") {
                const view = await buildTutorialManagerHomeView();
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
            if (sectionKey === "vis") {
                const view = await buildPlatformVisibilityHomeView();
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
            if (sectionKey === "rev") {
                const view = await buildRevisionHistoryHomeView(0);
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
            const view = buildSectionShellView(sectionKey);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        // Quick action routes from Documentation Manager dashboard
        if (ctx.data === "docmgr:cmd:add") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.command.create"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event.answer({ message: "⛔ Requires help.command.create", alert: true }).catch(() => {});
                }
                return;
            }
            const view = buildCommandManagerMenuView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:guide:add") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.guide.edit"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event.answer({ message: "⛔ Requires help.guide.edit", alert: true }).catch(() => {});
                }
                return;
            }
            const view = await buildGuideEditorHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:tut:add") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.tutorial.manage"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event.answer({ message: "⛔ Requires help.tutorial.manage", alert: true }).catch(() => {});
                }
                return;
            }
            const view = await buildTutorialManagerHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:media:add") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.media.manage"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event.answer({ message: "⛔ Requires help.media.manage", alert: true }).catch(() => {});
                }
                return;
            }
            const view = await buildMediaLibraryHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:seed:run") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.publish"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event.answer({ message: "⛔ Requires help.publish", alert: true }).catch(() => {});
                }
                return;
            }
            const rep = await seedDefaultDocumentation();
            const hiRep = await seedHindiTranslations();
            const unmappedLine =
                rep.unmappedRuntimeCommands.length > 0
                    ? `\n• **Unmapped Runtime Commands:** ${rep.unmappedRuntimeCommands.map((u) => `\`${u.commandKey}\``).join(", ")}`
                    : "";
            const dash = await buildDocManagerDashboardView();
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🌱 **Built-in Documentation Seeder Report**\n• **Seeded Commands:** \`${rep.seededCommands.length}\` | **Categories:** \`${rep.seededCategories.length}\`\n• **Hindi (hi) Seeded:** \`${hiRep.seededCommands.length}\` cmds, \`${hiRep.seededCategories.length}\` cats\n• **Preserved Owner-Edited:** \`${rep.skippedOwnerEditedCommands.length}\` | **Unchanged:** \`${rep.skippedUnchangedCommands.length}\`\n• **Runtime-Verified:** \`${rep.implementedRuntimeCommands.length}\` | **Doc-Only:** \`${rep.documentationOnlyCommands.length}\`${unmappedLine}\n\n${dash.text}`,
                dash.buttons
            );
            return;
        }

        if (ctx.data === "docmgr:lang:home") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.translation.edit"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event.answer({ message: "⛔ Requires help.translation.edit", alert: true }).catch(() => {});
                }
                return;
            }
            const view = await buildLanguageManagerHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
        }
    });
}
