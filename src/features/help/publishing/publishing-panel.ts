import { Button } from "telegram/tl/custom/button";
import { BotEvents } from "../../../telegram/bot/events";
import { DmFlowCoordinator } from "../../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { BotMessageContext } from "../../../telegram/types";
import { formatLastConnectTimestamp } from "../../login/session-timestamp";
import { editMenuMessage } from "../../menus/screens";
import { HelpPermissions, isRootOwner } from "../permissions/help-permissions";
import { getHelpCollections } from "../shared/collections";
import { ALL_HELP_PERMISSIONS, HelpPermission, RevisionEntityType } from "../shared/types";
import { RevisionService } from "./revision-service";

interface PublishingFlowState {
    userId: string;
    mode: "GRANT_ADMIN_ID" | "VIS_LOOKUP";
    draftTargetAdminId?: string;
    draftEntityType?: RevisionEntityType;
    expiresAt: number;
}

const publishingFlows = new Map<string, PublishingFlowState>();

export function clearPublishingFlowForTest(userId?: string): void {
    if (userId) publishingFlows.delete(userId);
    else publishingFlows.clear();
}

export async function buildPlatformVisibilityHomeView(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const cols = getHelpCollections();
    const [cmdCount, catCount, guideCount, tutCount] = await Promise.all([
        cols.commands.countDocuments({ status: { $ne: "ARCHIVED" } }).catch(() => 0),
        cols.categories.countDocuments({ status: { $ne: "ARCHIVED" } }).catch(() => 0),
        cols.guides.countDocuments({ status: { $ne: "ARCHIVED" } }).catch(() => 0),
        cols.tutorials.countDocuments({ status: { $ne: "ARCHIVED" } }).catch(() => 0)
    ]);

    const text = [
        `8️⃣ **Platform Visibility Control**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Control independently where each Command, Category, Guide, or Tutorial appears (**Telegram Bot**, **Telegram Userbot**, or **Help Website**):`,
        ``,
        `• **Commands:** \`${cmdCount}\` | **Categories:** \`${catCount}\``,
        `• **Guides:** \`${guideCount}\` | **Tutorials:** \`${tutCount}\``
    ].join("\n");

    const buttons = [
        [
            Button.inline("📘 Command Visibility", Buffer.from("vismgr:pick:command")),
            Button.inline("🗂 Category Visibility", Buffer.from("vismgr:pick:category"))
        ],
        [
            Button.inline("📖 Guide Visibility", Buffer.from("vismgr:pick:guide")),
            Button.inline("🎓 Tutorial Visibility", Buffer.from("vismgr:pick:tutorial"))
        ],
        [
            Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function buildEntityVisibilityView(
    entityType: RevisionEntityType,
    entityId: string
): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const cols = getHelpCollections();
    let doc: any = null;
    if (entityType === "command") doc = await cols.commands.findOne({ commandKey: entityId });
    else if (entityType === "category") doc = await cols.categories.findOne({ categoryId: entityId });
    else if (entityType === "guide") doc = await cols.guides.findOne({ guideId: entityId });
    else if (entityType === "tutorial") doc = await cols.tutorials.findOne({ tutorialId: entityId });

    if (!doc) {
        return {
            text: `⚠️ ${entityType} \`${entityId}\` not found.`,
            buttons: [[Button.inline("⬅️ Back", Buffer.from("vismgr:home"))]]
        };
    }

    const vis = doc.visibility || { bot: true, userbot: true, web: true };
    const text = [
        `🌐 **Visibility: ${entityType}:\`${entityId}\`**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Publication Status:** \`${doc.status}\``,
        `• **Telegram Bot:** ${vis.bot ? "🟢 Visible" : "⚪ Hidden"}`,
        `• **Telegram Userbot:** ${vis.userbot ? "🟢 Visible" : "⚪ Hidden"}`,
        `• **Help Center Website:** ${vis.web ? "🟢 Visible" : "⚪ Hidden"}`
    ].join("\n");

    const buttons = [
        [
            Button.inline(
                `${vis.bot ? "🟢" : "⚪"} Toggle Bot`,
                Buffer.from(`vismgr:toggle:${entityType}:${entityId}:bot`)
            ),
            Button.inline(
                `${vis.userbot ? "🟢" : "⚪"} Toggle Userbot`,
                Buffer.from(`vismgr:toggle:${entityType}:${entityId}:userbot`)
            )
        ],
        [
            Button.inline(
                `${vis.web ? "🟢" : "⚪"} Toggle Website`,
                Buffer.from(`vismgr:toggle:${entityType}:${entityId}:web`)
            )
        ],
        [
            Button.inline("⬅️ Visibility Home", Buffer.from("vismgr:home")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function buildRevisionHistoryHomeView(page = 0): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const res = await RevisionService.listRevisions({ page, pageSize: 6 });
    const lines: string[] = [
        `9️⃣ **Revision History & Safe Rollback (Page ${page + 1})**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Total Recorded Snapshots:** \`${res.total}\``,
        ``
    ];

    if (res.items.length === 0) {
        lines.push("_No revision snapshots recorded yet._");
    } else {
        for (const r of res.items) {
            const ts = formatLastConnectTimestamp(new Date(r.createdAt));
            lines.push(
                `• **v${r.version}** [${r.entityType}:\`${r.entityId}\`] — _${r.changeDescription}_ (${ts})`
            );
        }
    }

    const buttons: ReturnType<typeof Button.inline>[][] = res.items.map((r) => [
        Button.inline(
            `⏪ Restore ${r.entityType}:${r.entityId} (v${r.version})`,
            Buffer.from(`revmgr:inspect:${r.revisionId}`)
        )
    ]);

    const nav: ReturnType<typeof Button.inline>[] = [];
    if (page > 0) nav.push(Button.inline("⬅️ Prev", Buffer.from(`revmgr:page:${page - 1}`)));
    if ((page + 1) * 6 < res.total) {
        nav.push(Button.inline("Next ➡️", Buffer.from(`revmgr:page:${page + 1}`)));
    }
    if (nav.length > 0) buttons.push(nav);

    buttons.push([
        Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
        Button.inline("❌ Cancel", Buffer.from("panel:close"))
    ]);

    return { text: lines.join("\n"), buttons };
}

export async function buildPublishingAndPermissionsHomeView(userId: string): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const admins = await HelpPermissions.listAuthorizedAdmins();
    const userPerms = await HelpPermissions.getUserPermissions(userId);
    const cols = getHelpCollections();

    const [draftCmds, draftGuides, draftTuts] = await Promise.all([
        cols.commands.countDocuments({ status: "DRAFT" }).catch(() => 0),
        cols.guides.countDocuments({ status: "DRAFT" }).catch(() => 0),
        cols.tutorials.countDocuments({ status: "DRAFT" }).catch(() => 0)
    ]);

    const adminLines = admins.map(
        (a) =>
            `• \`${a.userId}\`${isRootOwner(a.userId) ? " **(Root Owner)**" : ""}: \`${a.permissions.length}\` permissions`
    );

    const text = [
        `🔟 **Publishing & Admin Permissions**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Pending Drafts:** \`${draftCmds}\` commands, \`${draftGuides}\` guides, \`${draftTuts}\` tutorials`,
        `• **Your Active Permissions:** \`${userPerms.length}\``,
        `• **Can Publish:** ${userPerms.includes("help.publish") ? "✅ Yes" : "❌ No"}`,
        `• **Can Delegate Permissions:** ${userPerms.includes("help.permission.manage") ? "✅ Yes" : "❌ No"}`,
        ``,
        `👥 **Authorized Documentation Operators:**`,
        ...adminLines
    ].join("\n");

    const buttons: ReturnType<typeof Button.inline>[][] = [
        [Button.inline("🚀 Publish All Ready Drafts", Buffer.from("pubmgr:bulkpublish"))]
    ];

    if (userPerms.includes("help.permission.manage")) {
        buttons.push([
            Button.inline("➕ Grant Sub-Admin Role", Buffer.from("pubmgr:grant")),
            Button.inline("👥 Manage Sub-Admins", Buffer.from("pubmgr:admins"))
        ]);
    }

    buttons.push([
        Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
        Button.inline("❌ Cancel", Buffer.from("panel:close"))
    ]);

    return { text, buttons };
}

export async function handlePublishingInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const flow = publishingFlows.get(ctx.senderId);
    if (!flow) return false;
    if (Date.now() > flow.expiresAt) {
        publishingFlows.delete(ctx.senderId);
        return false;
    }

    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        publishingFlows.delete(ctx.senderId);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "❌ Action cancelled." });
        return true;
    }

    try {
        if (flow.mode === "VIS_LOOKUP" && flow.draftEntityType) {
            const entityType = flow.draftEntityType;
            publishingFlows.delete(ctx.senderId);
            const view = await buildEntityVisibilityView(entityType, raw.toLowerCase());
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: view.text,
                buttons: view.buttons
            });
            return true;
        }

        if (flow.mode === "GRANT_ADMIN_ID") {
            if (!/^\d+$/.test(raw)) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Please send a valid numeric Telegram User ID (e.g., `123456789`)."
                });
                return true;
            }
            publishingFlows.delete(ctx.senderId);
            // Grant standard Documentation Editor bundle (excluding help.permission.manage & help.publish by default)
            const editorPerms: HelpPermission[] = [
                "help.command.create",
                "help.command.edit",
                "help.category.manage",
                "help.guide.edit",
                "help.translation.edit",
                "help.media.manage",
                "help.tutorial.manage"
            ];
            for (const perm of editorPerms) {
                await HelpPermissions.grantPermission(ctx.senderId, raw, perm);
            }
            const view = await buildPublishingAndPermissionsHomeView(ctx.senderId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Delegated Documentation Editor Permissions to \`${raw}\`!**\n\n${view.text}`,
                buttons: view.buttons
            });
            return true;
        }
    } catch (err: unknown) {
        publishingFlows.delete(ctx.senderId);
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: `❌ ${msg}` });
        return true;
    }

    return false;
}

export function registerPublishingAndRevisionHandlers(): void {
    DmFlowCoordinator.register("publishing_panel", clearPublishingFlowForTest);
    BotEvents.registerInterceptor(handlePublishingInput);

    // Platform Visibility routes
    ButtonRouter.registerPrefix("vismgr:", async (ctx) => {
        if (!(await HelpPermissions.hasPermission(ctx.userId, "help.publish"))) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({ message: "⛔ Requires help.publish", alert: true })
                    .catch(() => {});
            }
            return;
        }

        if (ctx.data === "vismgr:home") {
            publishingFlows.delete(ctx.userId);
            const view = await buildPlatformVisibilityHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("vismgr:pick:")) {
            const entityType = ctx.data.slice("vismgr:pick:".length) as RevisionEntityType;
            await DmFlowCoordinator.activate(ctx.userId, "publishing_panel");
            publishingFlows.set(ctx.userId, {
                userId: ctx.userId,
                mode: "VIS_LOOKUP",
                draftEntityType: entityType,
                expiresAt: Date.now() + 5 * 60 * 1000
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🌐 Send the **${entityType} ID / Key** to configure its Bot, Userbot, and Website visibility:`,
                [[Button.inline("❌ Cancel", Buffer.from("vismgr:home"))]]
            );
            return;
        }

        if (ctx.data.startsWith("vismgr:toggle:")) {
            const parts = ctx.data.split(":");
            const entityType = parts[2] as RevisionEntityType;
            const entityId = parts[3];
            const platform = parts[4] as "bot" | "userbot" | "web";

            const cols = getHelpCollections();
            let doc: any = null;
            if (entityType === "command") doc = await cols.commands.findOne({ commandKey: entityId });
            else if (entityType === "category") doc = await cols.categories.findOne({ categoryId: entityId });
            else if (entityType === "guide") doc = await cols.guides.findOne({ guideId: entityId });
            else if (entityType === "tutorial") doc = await cols.tutorials.findOne({ tutorialId: entityId });

            if (!doc) return;
            const current = doc.visibility || { bot: true, userbot: true, web: true };
            await RevisionService.setEntityPlatformVisibility(
                { userId: ctx.userId, name: ctx.firstName },
                entityType,
                entityId,
                {
                    ...current,
                    [platform]: !current[platform]
                }
            );
            const view = await buildEntityVisibilityView(entityType, entityId);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
        }
    });

    // Revision History & Rollback routes
    ButtonRouter.registerPrefix("revmgr:", async (ctx) => {
        if (!(await HelpPermissions.hasPermission(ctx.userId, "help.revision.restore"))) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({ message: "⛔ Requires help.revision.restore", alert: true })
                    .catch(() => {});
            }
            return;
        }

        if (ctx.data.startsWith("revmgr:page:")) {
            const page = Number(ctx.data.split(":")[2] || "0") || 0;
            const view = await buildRevisionHistoryHomeView(page);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("revmgr:inspect:")) {
            const revId = ctx.data.slice("revmgr:inspect:".length);
            const rev = await RevisionService.getRevision(revId);
            if (!rev) {
                await editMenuMessage(ctx.event, ctx.bot, "⚠️ Revision snapshot not found.", [
                    [Button.inline("⬅️ Back", Buffer.from("revmgr:page:0"))]
                ]);
                return;
            }
            const ts = formatLastConnectTimestamp(new Date(rev.createdAt));
            const text = [
                `⏪ **Confirm Revision Rollback**`,
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                `• **Entity:** \`${rev.entityType}:${rev.entityId}\``,
                `• **Snapshot Version:** \`v${rev.version}\``,
                `• **Recorded At:** \`${ts}\` by \`${rev.updatedBy}\``,
                `• **Change Note:** _${rev.changeDescription}_`,
                ``,
                `Restoring creates a new version snapshot and refreshes all Help Center caches.`
            ].join("\n");

            await editMenuMessage(ctx.event, ctx.bot, text, [
                [Button.inline("✅ Confirm Restore", Buffer.from(`revmgr:restore:${rev.revisionId}`))],
                [Button.inline("❌ Cancel", Buffer.from("revmgr:page:0"))]
            ]);
            return;
        }

        if (ctx.data.startsWith("revmgr:restore:")) {
            const revId = ctx.data.slice("revmgr:restore:".length);
            const restored = await RevisionService.restoreRevision(
                { userId: ctx.userId, name: ctx.firstName },
                revId
            );
            const view = await buildRevisionHistoryHomeView(0);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✅ **Restored \`${restored.newRevision.entityType}:${restored.newRevision.entityId}\` to v${restored.newRevision.version}!**\n\n${view.text}`,
                view.buttons
            );
        }
    });

    // Publishing & Permissions routes
    ButtonRouter.registerPrefix("pubmgr:", async (ctx) => {
        if (ctx.data === "pubmgr:bulkpublish") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.publish"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event
                        .answer({ message: "⛔ Requires help.publish", alert: true })
                        .catch(() => {});
                }
                return;
            }
            const res = await RevisionService.publishAllReadyDrafts({
                userId: ctx.userId,
                name: ctx.firstName
            });
            const view = await buildPublishingAndPermissionsHomeView(ctx.userId);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🚀 **Bulk Publish Complete:** \`${res.publishedCount}\` published, \`${res.skipped.length}\` skipped.\n\n${view.text}`,
                view.buttons
            );
            return;
        }

        if (ctx.data === "pubmgr:grant") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.permission.manage"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event
                        .answer({ message: "⛔ Requires help.permission.manage", alert: true })
                        .catch(() => {});
                }
                return;
            }
            publishingFlows.set(ctx.userId, {
                userId: ctx.userId,
                mode: "GRANT_ADMIN_ID",
                expiresAt: Date.now() + 5 * 60 * 1000
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `➕ **Delegate Sub-Admin Access**\n\nSend the numeric **Telegram User ID** to grant Documentation Editor permissions:`,
                [[Button.inline("❌ Cancel", Buffer.from("docmgr:sec:pubperm"))]]
            );
            return;
        }

        if (ctx.data === "pubmgr:admins") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.permission.manage"))) {
                return;
            }
            const admins = await HelpPermissions.listAuthorizedAdmins();
            const subAdmins = admins.filter((a) => !isRootOwner(a.userId));
            const buttons = subAdmins.map((a) => [
                Button.inline(
                    `🗑 Revoke ${a.userId} (${a.permissions.length} perms)`,
                    Buffer.from(`pubmgr:revoke:${a.userId}`)
                )
            ]);
            buttons.push([Button.inline("⬅️ Back", Buffer.from("docmgr:sec:pubperm"))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `👥 **Delegated Documentation Sub-Admins (${subAdmins.length})**`,
                buttons
            );
            return;
        }

        if (ctx.data.startsWith("pubmgr:revoke:")) {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.permission.manage"))) {
                return;
            }
            const targetUserId = ctx.data.slice("pubmgr:revoke:".length);
            for (const perm of ALL_HELP_PERMISSIONS) {
                await HelpPermissions.revokePermission(ctx.userId, targetUserId, perm).catch(() => {});
            }
            const view = await buildPublishingAndPermissionsHomeView(ctx.userId);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✅ **Revoked sub-admin permissions for \`${targetUserId}\`.**\n\n${view.text}`,
                view.buttons
            );
        }
    });
}
