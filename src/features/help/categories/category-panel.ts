import { Button } from "telegram/tl/custom/button";
import { BotEvents } from "../../../telegram/bot/events";
import { DmFlowCoordinator } from "../../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { BotMessageContext } from "../../../telegram/types";
import { editMenuMessage } from "../../menus/screens";
import { HelpPermissions } from "../permissions/help-permissions";
import { CategoryService, normalizeCategoryId } from "./category-service";

interface CategoryFlowState {
    userId: string;
    mode:
        | "CREATE_ID"
        | "CREATE_NAME"
        | "CREATE_DESC"
        | "CREATE_ICON"
        | "EDIT_NAME"
        | "EDIT_DESC"
        | "EDIT_ICON"
        | "EDIT_ORDER"
        | "EDIT_LOCALE";
    targetCategoryId?: string;
    draftId?: string;
    draftName?: string;
    draftDesc?: string;
    expiresAt: number;
}

const categoryFlows = new Map<string, CategoryFlowState>();

export function clearCategoryFlowForTest(userId?: string): void {
    if (userId) categoryFlows.delete(userId);
    else categoryFlows.clear();
}

function setCategoryFlow(state: Omit<CategoryFlowState, "expiresAt">): void {
    void DmFlowCoordinator.activate(state.userId, "category_panel");
    categoryFlows.set(state.userId, {
        ...state,
        expiresAt: Date.now() + 10 * 60 * 1000
    });
}

function getCategoryFlow(userId: string): CategoryFlowState | null {
    const entry = categoryFlows.get(userId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        categoryFlows.delete(userId);
        return null;
    }
    return entry;
}

export async function buildCategoryManagerHomeView(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const categories = await CategoryService.listCategories({ includeDrafts: true });
    const lines: string[] = [
        `2️⃣ **Category Manager**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Active Categories:** \`${categories.length}\``,
        ``
    ];

    if (categories.length === 0) {
        lines.push("_No categories configured yet. Tap Create Category below._");
    } else {
        for (const cat of categories.slice(0, 10)) {
            const vis = [
                cat.visibility.bot ? "Bot" : null,
                cat.visibility.userbot ? "Userbot" : null,
                cat.visibility.web ? "Web" : null
            ]
                .filter(Boolean)
                .join("/") || "Hidden";
            lines.push(`• ${cat.icon} **${cat.name}** (\`${cat.categoryId}\`) · Order \`${cat.order}\` · [${vis}]`);
        }
    }

    const buttons: ReturnType<typeof Button.inline>[][] = [
        [
            Button.inline("➕ Create Category", Buffer.from("catmgr:create")),
            Button.inline("✏️ Edit / Manage", Buffer.from("catmgr:list:0"))
        ],
        [
            Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text: lines.join("\n"), buttons };
}

async function buildCategoryListView(page: number): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const categories = await CategoryService.listCategories({ includeDrafts: true });
    const pageSize = 5;
    const safePage = Math.max(0, page);
    const slice = categories.slice(safePage * pageSize, (safePage + 1) * pageSize);

    const buttons: ReturnType<typeof Button.inline>[][] = slice.map((c) => [
        Button.inline(`${c.icon} ${c.name} (${c.categoryId})`, Buffer.from(`catmgr:inspect:${c.categoryId}`))
    ]);

    const nav: ReturnType<typeof Button.inline>[] = [];
    if (safePage > 0) nav.push(Button.inline("⬅️ Prev", Buffer.from(`catmgr:list:${safePage - 1}`)));
    if ((safePage + 1) * pageSize < categories.length) {
        nav.push(Button.inline("Next ➡️", Buffer.from(`catmgr:list:${safePage + 1}`)));
    }
    if (nav.length > 0) buttons.push(nav);

    buttons.push([
        Button.inline("⬅️ Back", Buffer.from("catmgr:home")),
        Button.inline("❌ Cancel", Buffer.from("panel:close"))
    ]);

    return {
        text: `🗂️ **Select a Category to Edit, Reorder, Hide, or Archive:**`,
        buttons
    };
}

async function buildCategoryInspectView(categoryId: string): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const cat = await CategoryService.getCategory(categoryId);
    if (!cat) {
        return {
            text: `⚠️ Category \`${categoryId}\` not found.`,
            buttons: [[Button.inline("⬅️ Back", Buffer.from("catmgr:home"))]]
        };
    }

    const refs = await CategoryService.getCategoryReferences(cat.categoryId);
    const text = [
        `${cat.icon} **Category: ${cat.name}**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **ID:** \`${cat.categoryId}\``,
        `• **Description:** ${cat.description}`,
        `• **Display Order:** \`${cat.order}\``,
        `• **Status:** \`${cat.status}\``,
        `• **Visibility:** Bot ${cat.visibility.bot ? "✅" : "❌"} | Userbot ${cat.visibility.userbot ? "✅" : "❌"} | Web ${cat.visibility.web ? "✅" : "❌"}`,
        `• **Referenced By:** \`${refs.commandCount}\` commands, \`${refs.guideCount}\` guides`
    ].join("\n");

    const buttons = [
        [
            Button.inline("✏️ Name", Buffer.from(`catmgr:edit:name:${cat.categoryId}`)),
            Button.inline("📝 Description", Buffer.from(`catmgr:edit:desc:${cat.categoryId}`))
        ],
        [
            Button.inline("🎨 Icon", Buffer.from(`catmgr:edit:icon:${cat.categoryId}`)),
            Button.inline("🔢 Order", Buffer.from(`catmgr:edit:order:${cat.categoryId}`))
        ],
        [
            Button.inline("🌐 Add Translation", Buffer.from(`catmgr:edit:locale:${cat.categoryId}`)),
            Button.inline("👁 Toggle Visibility", Buffer.from(`catmgr:toggle:${cat.categoryId}`))
        ],
        [Button.inline("🗑 Delete / Archive", Buffer.from(`catmgr:delconfirm:${cat.categoryId}`))],
        [
            Button.inline("⬅️ Back", Buffer.from("catmgr:list:0")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function handleCategoryInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const flow = getCategoryFlow(ctx.senderId);
    if (!flow) return false;

    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        categoryFlows.delete(ctx.senderId);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "❌ Category operation cancelled." });
        return true;
    }

    try {
        if (flow.mode === "CREATE_ID") {
            const cleanId = normalizeCategoryId(raw);
            if (!cleanId || cleanId.length < 2) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Please enter a valid Category ID (letters, numbers, underscores, e.g., `moderation`)."
                });
                return true;
            }
            setCategoryFlow({ userId: ctx.senderId, mode: "CREATE_NAME", draftId: cleanId });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ ID: \`${cleanId}\`\n\nNow send the **Category Name** (e.g., \`Group Moderation\`):`
            });
            return true;
        }

        if (flow.mode === "CREATE_NAME") {
            setCategoryFlow({
                userId: ctx.senderId,
                mode: "CREATE_DESC",
                draftId: flow.draftId,
                draftName: raw
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Now send a short **Description** for **${raw}**:`
            });
            return true;
        }

        if (flow.mode === "CREATE_DESC") {
            setCategoryFlow({
                userId: ctx.senderId,
                mode: "CREATE_ICON",
                draftId: flow.draftId,
                draftName: flow.draftName,
                draftDesc: raw
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Send an **Emoji Icon** for this category (e.g., \`🛡️\`), or send \`-\` for default:`
            });
            return true;
        }

        if (flow.mode === "CREATE_ICON") {
            categoryFlows.delete(ctx.senderId);
            const icon = raw === "-" ? "🗂️" : raw;
            const created = await CategoryService.createCategory(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                {
                    categoryId: flow.draftId!,
                    name: flow.draftName!,
                    description: flow.draftDesc,
                    icon
                }
            );
            const inspect = await buildCategoryInspectView(created.categoryId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Category Created!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }

        if (flow.targetCategoryId) {
            const targetId = flow.targetCategoryId;
            if (flow.mode === "EDIT_NAME") {
                categoryFlows.delete(ctx.senderId);
                await CategoryService.updateCategory(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    targetId,
                    { name: raw }
                );
            } else if (flow.mode === "EDIT_DESC") {
                categoryFlows.delete(ctx.senderId);
                await CategoryService.updateCategory(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    targetId,
                    { description: raw }
                );
            } else if (flow.mode === "EDIT_ICON") {
                categoryFlows.delete(ctx.senderId);
                await CategoryService.updateCategory(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    targetId,
                    { icon: raw }
                );
            } else if (flow.mode === "EDIT_ORDER") {
                const orderNum = Number(raw);
                if (!Number.isFinite(orderNum)) {
                    await ctx.bot.sendMessage(ctx.replyTarget, {
                        message: "⚠️ Please send a valid integer order number (e.g., `1`, `2`, `10`)."
                    });
                    return true;
                }
                categoryFlows.delete(ctx.senderId);
                await CategoryService.updateCategory(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    targetId,
                    { order: orderNum }
                );
            } else if (flow.mode === "EDIT_LOCALE") {
                const eqIdx = raw.indexOf("=");
                if (eqIdx <= 0) {
                    await ctx.bot.sendMessage(ctx.replyTarget, {
                        message: "⚠️ Format: `<lang_code>=<Translated Name>` (e.g., `hi=सामान्य कमांड`)."
                    });
                    return true;
                }
                const langCode = raw.slice(0, eqIdx).trim().toLowerCase();
                const localizedName = raw.slice(eqIdx + 1).trim();
                categoryFlows.delete(ctx.senderId);
                await CategoryService.setCategoryTranslation(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    targetId,
                    langCode,
                    localizedName
                );
            }

            const inspect = await buildCategoryInspectView(targetId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Category Updated!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }
    } catch (err: unknown) {
        categoryFlows.delete(ctx.senderId);
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: `❌ ${msg}` });
        return true;
    }

    return false;
}

export function registerCategoryManagerHandlers(): void {
    DmFlowCoordinator.register("category_panel", clearCategoryFlowForTest);
    BotEvents.registerInterceptor(handleCategoryInput);

    ButtonRouter.registerPrefix("catmgr:", async (ctx) => {
        if (!(await HelpPermissions.hasPermission(ctx.userId, "help.category.manage"))) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({ message: "⛔ Requires help.category.manage", alert: true })
                    .catch(() => {});
            }
            return;
        }

        if (ctx.data === "catmgr:home") {
            categoryFlows.delete(ctx.userId);
            const view = await buildCategoryManagerHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "catmgr:create") {
            setCategoryFlow({ userId: ctx.userId, mode: "CREATE_ID" });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `➕ **Create New Category**\n\nSend a unique **Category ID** (lowercase, e.g., \`moderation\` or \`utilities\`), or send \`/cancel\`:`,
                [[Button.inline("❌ Cancel", Buffer.from("catmgr:home"))]]
            );
            return;
        }

        if (ctx.data.startsWith("catmgr:list:")) {
            const page = Number(ctx.data.split(":")[2] || "0") || 0;
            const view = await buildCategoryListView(page);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("catmgr:inspect:")) {
            const catId = ctx.data.slice("catmgr:inspect:".length);
            const view = await buildCategoryInspectView(catId);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("catmgr:toggle:")) {
            const catId = ctx.data.slice("catmgr:toggle:".length);
            const existing = await CategoryService.getCategory(catId);
            if (existing) {
                const anyVisible = existing.visibility.bot || existing.visibility.userbot || existing.visibility.web;
                await CategoryService.updateCategory(
                    { userId: ctx.userId, name: ctx.firstName },
                    catId,
                    {
                        visibility: anyVisible
                            ? { bot: false, userbot: false, web: false }
                            : { bot: true, userbot: true, web: true }
                    }
                );
            }
            const view = await buildCategoryInspectView(catId);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("catmgr:edit:")) {
            const parts = ctx.data.split(":");
            const field = parts[2];
            const catId = parts[3];
            const modeMap: Record<string, CategoryFlowState["mode"]> = {
                name: "EDIT_NAME",
                desc: "EDIT_DESC",
                icon: "EDIT_ICON",
                order: "EDIT_ORDER",
                locale: "EDIT_LOCALE"
            };
            const promptMap: Record<string, string> = {
                name: "Send the new **Category Name**:",
                desc: "Send the new **Category Description**:",
                icon: "Send the new **Emoji Icon**:",
                order: "Send the new **Order Number** (e.g., `1`, `2`, `5`):",
                locale: "Send `<lang_code>=<Translated Name>` (e.g., `hi=मदद`):"
            };
            if (modeMap[field] && catId) {
                setCategoryFlow({ userId: ctx.userId, mode: modeMap[field], targetCategoryId: catId });
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    `✏️ **Edit Category (\`${catId}\`)**\n\n${promptMap[field]}`,
                    [[Button.inline("❌ Cancel", Buffer.from(`catmgr:inspect:${catId}`))]]
                );
            }
            return;
        }

        if (ctx.data.startsWith("catmgr:delconfirm:")) {
            const catId = ctx.data.slice("catmgr:delconfirm:".length);
            const refs = await CategoryService.getCategoryReferences(catId);
            if (refs.commandCount > 0 || refs.guideCount > 0) {
                const others = (await CategoryService.listCategories({ includeDrafts: true })).filter(
                    (c) => c.categoryId !== catId
                );
                const reassignButtons = others.slice(0, 6).map((c) => [
                    Button.inline(
                        `📂 Move to ${c.icon} ${c.name} & Archive`,
                        Buffer.from(`catmgr:delreassign:${catId}:${c.categoryId}`)
                    )
                ]);
                reassignButtons.push([Button.inline("⬅️ Cancel", Buffer.from(`catmgr:inspect:${catId}`))]);
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    `⚠️ **Category \`${catId}\` is Referenced!**\n\n• **Commands:** \`${refs.commandCount}\`\n• **Guides:** \`${refs.guideCount}\`\n\nChoose a target category to reassign these commands before archiving:`,
                    reassignButtons
                );
                return;
            }

            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🗑 **Archive Category \`${catId}\`?**\n\nNo commands or guides currently reference this category.`,
                [
                    [Button.inline("✅ Confirm Archive", Buffer.from(`catmgr:delrun:${catId}`))],
                    [Button.inline("❌ Cancel", Buffer.from(`catmgr:inspect:${catId}`))]
                ]
            );
            return;
        }

        if (ctx.data.startsWith("catmgr:delrun:")) {
            const catId = ctx.data.slice("catmgr:delrun:".length);
            await CategoryService.deleteOrArchiveCategory(
                { userId: ctx.userId, name: ctx.firstName },
                catId
            );
            const view = await buildCategoryManagerHomeView();
            await editMenuMessage(ctx.event, ctx.bot, `✅ Category \`${catId}\` archived.\n\n${view.text}`, view.buttons);
            return;
        }

        if (ctx.data.startsWith("catmgr:delreassign:")) {
            const parts = ctx.data.split(":");
            const catId = parts[2];
            const targetId = parts[3];
            const res = await CategoryService.deleteOrArchiveCategory(
                { userId: ctx.userId, name: ctx.firstName },
                catId,
                { reassignToCategoryId: targetId }
            );
            const view = await buildCategoryManagerHomeView();
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✅ Reassigned \`${res.reassignedCommands}\` command(s) to \`${targetId}\` and archived \`${catId}\`.\n\n${view.text}`,
                view.buttons
            );
        }
    });
}
