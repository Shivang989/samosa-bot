import { Button } from "telegram/tl/custom/button";
import { BotEvents } from "../../../telegram/bot/events";
import { DmFlowCoordinator } from "../../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { BotMessageContext } from "../../../telegram/types";
import { editMenuMessage } from "../../menus/screens";
import { canAccessDocumentationManager } from "../permissions/help-permissions";
import { HelpPermissions } from "../permissions/help-permissions";
import { GuideBlockType, HelpPlatform } from "../shared/types";
import {
    GUIDE_BLOCK_TYPES,
    GuideService,
    normalizeGuideId
} from "./guide-service";

interface GuideFlowState {
    userId: string;
    mode:
        | "CREATE_ID"
        | "CREATE_TITLE"
        | "CREATE_INTRO"
        | "CREATE_CMD"
        | "ADD_BLOCK_CONTENT"
        | "EDIT_BLOCK_CONTENT";
    targetGuideId?: string;
    targetBlockId?: string;
    blockType?: GuideBlockType;
    draftId?: string;
    draftTitle?: string;
    draftIntro?: string;
    expiresAt: number;
}

const guideFlows = new Map<string, GuideFlowState>();

export function clearGuideFlowForTest(userId?: string): void {
    if (userId) guideFlows.delete(userId);
    else guideFlows.clear();
}

function setGuideFlow(state: Omit<GuideFlowState, "expiresAt">): void {
    void DmFlowCoordinator.activate(state.userId, "guide_panel");
    guideFlows.set(state.userId, {
        ...state,
        expiresAt: Date.now() + 10 * 60 * 1000
    });
}

function getGuideFlow(userId: string): GuideFlowState | null {
    const entry = guideFlows.get(userId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        guideFlows.delete(userId);
        return null;
    }
    return entry;
}

export async function buildGuideEditorHomeView(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const list = await GuideService.listGuides({ includeDrafts: true, page: 0, pageSize: 6 });
    const text = [
        `3️⃣ **Guide Editor — Structured Block Builder**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Active Guides (Draft & Published):** \`${list.total}\``,
        `• **Supported Block Types:** \`${GUIDE_BLOCK_TYPES.length}\` structured types (Steps, Code, Media, Notes, Warnings, FAQs, Tutorials)`
    ].join("\n");

    const buttons = [
        [
            Button.inline("➕ Create Guide", Buffer.from("guidemgr:create")),
            Button.inline("📂 Edit / Manage Guides", Buffer.from("guidemgr:list:0"))
        ],
        [
            Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function buildGuideInspectView(guideId: string): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const guide = await GuideService.getGuide(guideId);
    if (!guide) {
        return {
            text: `⚠️ Guide \`${guideId}\` not found.`,
            buttons: [[Button.inline("⬅️ Back", Buffer.from("guidemgr:home"))]]
        };
    }

    const blockLines =
        guide.blocks.length === 0
            ? ["• _No content blocks added yet. Tap Add Block below._"]
            : guide.blocks.map((b, idx) => {
                  const meta = GUIDE_BLOCK_TYPES.find((m) => m.type === b.type);
                  const platTag =
                      b.platforms && b.platforms.length > 0 ? ` [${b.platforms.join("/")}]` : "";
                  return `${idx + 1}. ${meta?.icon || "•"} **${b.type}**${platTag} (\`${b.blockId}\`): ${b.title || b.content.slice(0, 32)}`;
              });

    const text = [
        `📝 **Guide: ${guide.title}** (\`${guide.guideId}\`)`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Status:** \`${guide.status}\` (v${guide.version})`,
        `• **Linked Command:** ${guide.relatedCommandKey ? `\`${guide.relatedCommandKey}\`` : "_None_"}`,
        `• **Content Blocks (\`${guide.blocks.length}\`):**`,
        ...blockLines
    ].join("\n");

    const buttons = [
        [
            Button.inline("➕ Add Block", Buffer.from(`guidemgr:addblk:${guide.guideId}`)),
            Button.inline("🧱 Manage Blocks", Buffer.from(`guidemgr:blocks:${guide.guideId}`))
        ],
        [
            Button.inline("👁 Preview Bot", Buffer.from(`guidemgr:preview:${guide.guideId}:bot`)),
            Button.inline("👁 Preview Userbot", Buffer.from(`guidemgr:preview:${guide.guideId}:userbot`)),
            Button.inline("👁 Preview Web", Buffer.from(`guidemgr:preview:${guide.guideId}:web`))
        ],
        [Button.inline("🚀 Validate & Publish", Buffer.from(`guidemgr:publish:${guide.guideId}`))],
        [
            Button.inline("⬅️ Guides List", Buffer.from("guidemgr:list:0")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function handleGuideInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const flow = getGuideFlow(ctx.senderId);
    if (!flow) return false;

    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        guideFlows.delete(ctx.senderId);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "❌ Guide editor action cancelled." });
        return true;
    }

    try {
        if (flow.mode === "CREATE_ID") {
            const cleanId = normalizeGuideId(raw);
            if (!cleanId || cleanId.length < 2) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Please send a valid Guide ID (e.g., `vault_guide`)."
                });
                return true;
            }
            setGuideFlow({ userId: ctx.senderId, mode: "CREATE_TITLE", draftId: cleanId });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ Guide ID: \`${cleanId}\`\n\nNow send the **Guide Title**:`
            });
            return true;
        }

        if (flow.mode === "CREATE_TITLE") {
            setGuideFlow({
                userId: ctx.senderId,
                mode: "CREATE_INTRO",
                draftId: flow.draftId,
                draftTitle: raw
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Now send a **Short Introduction** for **${raw}**:`
            });
            return true;
        }

        if (flow.mode === "CREATE_INTRO") {
            setGuideFlow({
                userId: ctx.senderId,
                mode: "CREATE_CMD",
                draftId: flow.draftId,
                draftTitle: flow.draftTitle,
                draftIntro: raw
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Send the **Related Command Key** (e.g., \`save\`), or send \`-\` if standalone:`
            });
            return true;
        }

        if (flow.mode === "CREATE_CMD") {
            guideFlows.delete(ctx.senderId);
            const created = await GuideService.createGuide(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                {
                    guideId: flow.draftId!,
                    title: flow.draftTitle!,
                    intro: flow.draftIntro!,
                    relatedCommandKey: raw === "-" ? undefined : raw,
                    status: "DRAFT"
                }
            );
            const inspect = await buildGuideInspectView(created.guideId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Guide Draft Created!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }

        if (flow.mode === "ADD_BLOCK_CONTENT" && flow.targetGuideId && flow.blockType) {
            const guideId = flow.targetGuideId;
            const blockType = flow.blockType;
            guideFlows.delete(ctx.senderId);

            // Parse optional "Title | Content | platform1,platform2"
            const parts = raw.split("|").map((p) => p.trim());
            const hasTitle = parts.length >= 2;
            const title = hasTitle ? parts[0] : undefined;
            const mainContent = hasTitle ? parts[1] : parts[0];
            const platformsRaw = parts[2]
                ? (parts[2]
                      .split(",")
                      .map((p) => p.trim().toLowerCase())
                      .filter((p) => p === "bot" || p === "userbot" || p === "web") as HelpPlatform[])
                : undefined;

            const isListType = blockType === "steps" || blockType === "bullets";
            const items = isListType
                ? mainContent
                      .split(/\n|;/)
                      .map((s) => s.trim())
                      .filter(Boolean)
                : undefined;

            const isMediaType = blockType === "image" || blockType === "video";
            const isTutorialType = blockType === "tutorial_ref";

            await GuideService.addBlock(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                guideId,
                {
                    type: blockType,
                    title,
                    content: mainContent,
                    items,
                    mediaId: isMediaType ? mainContent : undefined,
                    tutorialId: isTutorialType ? mainContent : undefined,
                    platforms: platformsRaw && platformsRaw.length > 0 ? platformsRaw : undefined
                }
            );

            const inspect = await buildGuideInspectView(guideId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Added \`${blockType}\` Block!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }

        if (flow.mode === "EDIT_BLOCK_CONTENT" && flow.targetGuideId && flow.targetBlockId) {
            const guideId = flow.targetGuideId;
            const blockId = flow.targetBlockId;
            guideFlows.delete(ctx.senderId);

            await GuideService.updateBlock(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                guideId,
                blockId,
                { content: raw }
            );

            const inspect = await buildGuideInspectView(guideId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Block \`${blockId}\` Updated!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }
    } catch (err: unknown) {
        guideFlows.delete(ctx.senderId);
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: `❌ ${msg}` });
        return true;
    }

    return false;
}

export function registerGuideEditorHandlers(): void {
    DmFlowCoordinator.register("guide_panel", clearGuideFlowForTest);
    BotEvents.registerInterceptor(handleGuideInput);

    ButtonRouter.registerPrefix("guidemgr:", async (ctx) => {
        if (!(await canAccessDocumentationManager(ctx.userId))) { if (typeof ctx.event?.answer === "function") await ctx.event.answer({ message: "⛔ Documentation access required.", alert: true }).catch(() => {}); return; }
        if (ctx.data === "guidemgr:home") {
            guideFlows.delete(ctx.userId);
            const view = await buildGuideEditorHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "guidemgr:create") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.guide.edit"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event
                        .answer({ message: "⛔ Requires help.guide.edit", alert: true })
                        .catch(() => {});
                }
                return;
            }
            setGuideFlow({ userId: ctx.userId, mode: "CREATE_ID" });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `➕ **Create Structured Guide**\n\nSend a unique **Guide ID** (e.g., \`vault_guide\`), or \`/cancel\`:`,
                [[Button.inline("❌ Cancel", Buffer.from("guidemgr:home"))]]
            );
            return;
        }

        if (ctx.data.startsWith("guidemgr:list:")) {
            const page = Number(ctx.data.split(":")[2] || "0") || 0;
            const res = await GuideService.listGuides({ includeDrafts: true, page, pageSize: 6 });
            const buttons = res.items.map((g) => [
                Button.inline(
                    `${g.status === "PUBLISHED" ? "🟢" : "📝"} ${g.title} (${g.guideId})`,
                    Buffer.from(`guidemgr:inspect:${g.guideId}`)
                )
            ]);
            const nav: ReturnType<typeof Button.inline>[] = [];
            if (page > 0) nav.push(Button.inline("⬅️ Prev", Buffer.from(`guidemgr:list:${page - 1}`)));
            if ((page + 1) * 6 < res.total) {
                nav.push(Button.inline("Next ➡️", Buffer.from(`guidemgr:list:${page + 1}`)));
            }
            if (nav.length > 0) buttons.push(nav);
            buttons.push([Button.inline("⬅️ Back", Buffer.from("guidemgr:home"))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `📂 **Guides (${res.total} total)**\n\nSelect a guide to edit blocks, preview, or publish:`,
                buttons
            );
            return;
        }

        if (ctx.data.startsWith("guidemgr:inspect:")) {
            const guideId = ctx.data.slice("guidemgr:inspect:".length);
            const view = await buildGuideInspectView(guideId);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("guidemgr:addblk:")) {
            const guideId = ctx.data.slice("guidemgr:addblk:".length);
            const rows: ReturnType<typeof Button.inline>[][] = [];
            for (let i = 0; i < GUIDE_BLOCK_TYPES.length; i += 2) {
                const pair = GUIDE_BLOCK_TYPES.slice(i, i + 2).map((b) =>
                    Button.inline(
                        `${b.icon} ${b.label}`,
                        Buffer.from(`guidemgr:blktype:${guideId}:${b.type}`)
                    )
                );
                rows.push(pair);
            }
            rows.push([Button.inline("⬅️ Back", Buffer.from(`guidemgr:inspect:${guideId}`))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `➕ **Add Content Block to \`${guideId}\`**\n\nSelect block type:`,
                rows
            );
            return;
        }

        if (ctx.data.startsWith("guidemgr:blktype:")) {
            const parts = ctx.data.split(":");
            const guideId = parts[2];
            const blockType = parts[3] as GuideBlockType;
            setGuideFlow({
                userId: ctx.userId,
                mode: "ADD_BLOCK_CONTENT",
                targetGuideId: guideId,
                blockType
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🧱 **Configure \`${blockType}\` Block**\n\nSend content (or \`Title | Content | bot,userbot,web\`):\n_For steps/bullets separate items with \`;\` or newlines. For image/video send the \`mediaId\`._`,
                [[Button.inline("❌ Cancel", Buffer.from(`guidemgr:inspect:${guideId}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("guidemgr:blocks:")) {
            const guideId = ctx.data.slice("guidemgr:blocks:".length);
            const guide = await GuideService.getGuide(guideId);
            if (!guide) return;

            const rows: ReturnType<typeof Button.inline>[][] = guide.blocks.map((b, idx) => [
                Button.inline(`✏️ #${idx + 1} ${b.type}`, Buffer.from(`guidemgr:blkedit:${guideId}:${b.blockId}`)),
                Button.inline("⬆️", Buffer.from(`guidemgr:blkmove:${guideId}:${b.blockId}:up`)),
                Button.inline("⬇️", Buffer.from(`guidemgr:blkmove:${guideId}:${b.blockId}:down`)),
                Button.inline("🗑", Buffer.from(`guidemgr:blkdel:${guideId}:${b.blockId}`))
            ]);
            rows.push([Button.inline("⬅️ Back to Guide", Buffer.from(`guidemgr:inspect:${guideId}`))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🧱 **Manage Blocks for \`${guideId}\`**\n\nEdit, reorder, or delete individual content blocks:`,
                rows
            );
            return;
        }

        if (ctx.data.startsWith("guidemgr:blkedit:")) {
            const parts = ctx.data.split(":");
            const guideId = parts[2];
            const blockId = parts[3];
            setGuideFlow({
                userId: ctx.userId,
                mode: "EDIT_BLOCK_CONTENT",
                targetGuideId: guideId,
                targetBlockId: blockId
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✏️ Send the updated content for block \`${blockId}\`:`,
                [[Button.inline("❌ Cancel", Buffer.from(`guidemgr:blocks:${guideId}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("guidemgr:blkmove:")) {
            const parts = ctx.data.split(":");
            const guideId = parts[2];
            const blockId = parts[3];
            const dir = parts[4] as "up" | "down";
            await GuideService.moveBlock(
                { userId: ctx.userId, name: ctx.firstName },
                guideId,
                blockId,
                dir
            );
            const view = await buildGuideInspectView(guideId);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("guidemgr:blkdel:")) {
            const parts = ctx.data.split(":");
            const guideId = parts[2];
            const blockId = parts[3];
            await GuideService.deleteBlock(
                { userId: ctx.userId, name: ctx.firstName },
                guideId,
                blockId
            );
            const view = await buildGuideInspectView(guideId);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("guidemgr:preview:")) {
            const parts = ctx.data.split(":");
            const guideId = parts[2];
            const platform = parts[3] as HelpPlatform;
            const guide = await GuideService.getGuide(guideId);
            if (!guide) return;

            const rendered = GuideService.renderGuideForPlatform(guide, platform);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `👁 **Platform Preview (${platform.toUpperCase()})**\n\n${rendered}`,
                [[Button.inline("⬅️ Back to Guide", Buffer.from(`guidemgr:inspect:${guideId}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("guidemgr:publish:")) {
            const guideId = ctx.data.slice("guidemgr:publish:".length);
            try {
                const published = await GuideService.publishGuide(
                    { userId: ctx.userId, name: ctx.firstName },
                    guideId
                );
                const inspect = await buildGuideInspectView(published.guideId);
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    `🚀 **Guide Published (v${published.version})!**\n\n${inspect.text}`,
                    inspect.buttons
                );
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                await editMenuMessage(ctx.event, ctx.bot, `❌ ${msg}`, [
                    [Button.inline("⬅️ Back to Guide", Buffer.from(`guidemgr:inspect:${guideId}`))]
                ]);
            }
        }
    });
}
