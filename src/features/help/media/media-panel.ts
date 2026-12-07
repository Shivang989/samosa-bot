import { Button } from "telegram/tl/custom/button";
import { BotEvents } from "../../../telegram/bot/events";
import { DmFlowCoordinator } from "../../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { BotMessageContext } from "../../../telegram/types";
import { editMenuMessage } from "../../menus/screens";
import { HelpPermissions } from "../permissions/help-permissions";
import {
    extractTelegramMediaAsset,
    MediaService,
    normalizeMediaId
} from "./media-service";

interface MediaFlowState {
    userId: string;
    mode: "UPLOAD_ASSET" | "RENAME" | "EDIT_DESC" | "SET_WEB_URL" | "ATTACH_GUIDE";
    targetMediaId?: string;
    expiresAt: number;
}

const mediaFlows = new Map<string, MediaFlowState>();

export function clearMediaFlowForTest(userId?: string): void {
    if (userId) mediaFlows.delete(userId);
    else mediaFlows.clear();
}

function setMediaFlow(state: Omit<MediaFlowState, "expiresAt">): void {
    void DmFlowCoordinator.activate(state.userId, "media_panel");
    mediaFlows.set(state.userId, {
        ...state,
        expiresAt: Date.now() + 10 * 60 * 1000
    });
}

function getMediaFlow(userId: string): MediaFlowState | null {
    const entry = mediaFlows.get(userId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        mediaFlows.delete(userId);
        return null;
    }
    return entry;
}

export async function buildMediaLibraryHomeView(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const list = await MediaService.listMedia({ page: 0, pageSize: 5 });
    const text = [
        `4️⃣ **Media Library**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Total Registered Assets:** \`${list.total}\``,
        `• **Supported Types:** Images, Videos, GIFs, Attachments & Web URLs`,
        `• **Platform References:** Bot API \`file_id\` & Userbot MTProto stored separately`
    ].join("\n");

    const buttons = [
        [
            Button.inline("⬆️ Upload Media", Buffer.from("mediamgr:upload")),
            Button.inline("📂 Browse Media", Buffer.from("mediamgr:list:0"))
        ],
        [Button.inline("🧹 Find Unused Media", Buffer.from("mediamgr:unused"))],
        [
            Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function buildMediaInspectView(mediaId: string): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const media = await MediaService.getMedia(mediaId);
    if (!media) {
        return {
            text: `⚠️ Media asset \`${mediaId}\` not found.`,
            buttons: [[Button.inline("⬅️ Back", Buffer.from("mediamgr:home"))]]
        };
    }

    const refs = await MediaService.getMediaReferences(media.mediaId);
    const text = [
        `🖼️ **Media Asset: ${media.name}** (\`${media.mediaId}\`)`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Type:** \`${media.assetType}\``,
        `• **Description:** ${media.description || "_None_"}`,
        `• **Bot Reference:** ${media.botFileId || media.botFileRef ? "✅ Stored" : "⚪ Not Set"}`,
        `• **Userbot MTProto Ref:** ${media.userbotFileRef ? "✅ Stored" : "⚪ Not Set"}`,
        `• **Web URL:** ${media.webUrl ? `\`${media.webUrl}\`` : "⚪ Not Set"}`,
        `• **Referenced By:** \`${refs.guideIds.length}\` guides, \`${refs.tutorialIds.length}\` tutorials`
    ].join("\n");

    const buttons = [
        [
            Button.inline("✏️ Rename", Buffer.from(`mediamgr:rename:${media.mediaId}`)),
            Button.inline("📝 Description", Buffer.from(`mediamgr:desc:${media.mediaId}`))
        ],
        [
            Button.inline("🌐 Set Web URL", Buffer.from(`mediamgr:setweb:${media.mediaId}`)),
            Button.inline("🔗 Attach to Guide", Buffer.from(`mediamgr:attachguide:${media.mediaId}`))
        ],
        [Button.inline("🗑 Remove Media", Buffer.from(`mediamgr:delconfirm:${media.mediaId}`))],
        [
            Button.inline("⬅️ Media List", Buffer.from("mediamgr:list:0")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function handleMediaInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const flow = getMediaFlow(ctx.senderId);
    if (!flow) return false;

    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        mediaFlows.delete(ctx.senderId);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "❌ Media operation cancelled." });
        return true;
    }

    try {
        if (flow.mode === "UPLOAD_ASSET") {
            const extracted = extractTelegramMediaAsset(ctx.message, "bot", String(ctx.replyTarget));
            if (extracted) {
                mediaFlows.delete(ctx.senderId);
                const label = raw || extracted.suggestedName || "Documentation Media";
                const created = await MediaService.registerMedia(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    {
                        name: label,
                        description: raw || "",
                        assetType: extracted.assetType,
                        botFileId: extracted.botFileId,
                        botFileRef: extracted.botFileRef,
                        mimeType: extracted.mimeType,
                        fileSizeBytes: extracted.fileSizeBytes
                    }
                );
                const inspect = await buildMediaInspectView(created.mediaId);
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: `✅ **Media Registered!**\n\n${inspect.text}`,
                    buttons: inspect.buttons
                });
                return true;
            }

            if (/^https?:\/\//i.test(raw)) {
                mediaFlows.delete(ctx.senderId);
                const parts = raw.split("|").map((p) => p.trim());
                const url = parts[0];
                const name = parts[1] || "Web Documentation Media";
                const created = await MediaService.registerMedia(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    {
                        name,
                        assetType: /\.(mp4|webm|mov)(\?|$)/i.test(url)
                            ? "video"
                            : /\.gif(\?|$)/i.test(url)
                            ? "gif"
                            : "image",
                        webUrl: url
                    }
                );
                const inspect = await buildMediaInspectView(created.mediaId);
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: `✅ **Web Media Registered!**\n\n${inspect.text}`,
                    buttons: inspect.buttons
                });
                return true;
            }

            await ctx.bot.sendMessage(ctx.replyTarget, {
                message:
                    "⚠️ Please send a **Photo**, **Video**, **GIF**, **Document**, or an `https://` URL (optionally `https://url | Asset Name`)."
            });
            return true;
        }

        if (flow.targetMediaId) {
            const mediaId = flow.targetMediaId;
            mediaFlows.delete(ctx.senderId);

            if (flow.mode === "RENAME") {
                await MediaService.updateMedia(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    mediaId,
                    { name: raw }
                );
            } else if (flow.mode === "EDIT_DESC") {
                await MediaService.updateMedia(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    mediaId,
                    { description: raw === "-" ? "" : raw }
                );
            } else if (flow.mode === "SET_WEB_URL") {
                await MediaService.updateMedia(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    mediaId,
                    { webUrl: raw === "-" ? "" : raw }
                );
            } else if (flow.mode === "ATTACH_GUIDE") {
                const { GuideService } = await import("../guides/guide-service");
                const media = await MediaService.getMedia(mediaId);
                await GuideService.addBlock(
                    { userId: ctx.senderId, name: ctx.senderFirstName },
                    raw,
                    {
                        type: media?.assetType === "video" ? "video" : "image",
                        title: media?.name,
                        content: media?.description || "",
                        mediaId
                    }
                );
            }

            const inspect = await buildMediaInspectView(mediaId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Media Updated!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }
    } catch (err: unknown) {
        mediaFlows.delete(ctx.senderId);
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: `❌ ${msg}` });
        return true;
    }

    return false;
}

export function registerMediaLibraryHandlers(): void {
    DmFlowCoordinator.register("media_panel", clearMediaFlowForTest);
    BotEvents.registerInterceptor(handleMediaInput);

    ButtonRouter.registerPrefix("mediamgr:", async (ctx) => {
        if (!(await HelpPermissions.hasPermission(ctx.userId, "help.media.manage"))) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({ message: "⛔ Requires help.media.manage", alert: true })
                    .catch(() => {});
            }
            return;
        }

        if (ctx.data === "mediamgr:home") {
            mediaFlows.delete(ctx.userId);
            const view = await buildMediaLibraryHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "mediamgr:upload") {
            setMediaFlow({ userId: ctx.userId, mode: "UPLOAD_ASSET" });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `⬆️ **Upload Documentation Media**\n\nSend a **Photo**, **Video**, **GIF**, or **Document** (with optional caption as title), or send \`https://... | Title\`:`,
                [[Button.inline("❌ Cancel", Buffer.from("mediamgr:home"))]]
            );
            return;
        }

        if (ctx.data.startsWith("mediamgr:list:")) {
            const page = Number(ctx.data.split(":")[2] || "0") || 0;
            const res = await MediaService.listMedia({ page, pageSize: 6 });
            const buttons = res.items.map((m) => [
                Button.inline(
                    `${m.assetType === "video" ? "🎥" : m.assetType === "gif" ? "🎞️" : "🖼️"} ${m.name} (${m.mediaId})`,
                    Buffer.from(`mediamgr:inspect:${m.mediaId}`)
                )
            ]);
            const nav: ReturnType<typeof Button.inline>[] = [];
            if (page > 0) nav.push(Button.inline("⬅️ Prev", Buffer.from(`mediamgr:list:${page - 1}`)));
            if ((page + 1) * 6 < res.total) {
                nav.push(Button.inline("Next ➡️", Buffer.from(`mediamgr:list:${page + 1}`)));
            }
            if (nav.length > 0) buttons.push(nav);
            buttons.push([Button.inline("⬅️ Back", Buffer.from("mediamgr:home"))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `📂 **Media Library Assets (${res.total} total)**`,
                buttons
            );
            return;
        }

        if (ctx.data === "mediamgr:unused") {
            const unused = await MediaService.findUnusedMedia();
            const buttons = unused.slice(0, 8).map((m) => [
                Button.inline(`🧹 ${m.name} (${m.mediaId})`, Buffer.from(`mediamgr:inspect:${m.mediaId}`))
            ]);
            buttons.push([Button.inline("⬅️ Back", Buffer.from("mediamgr:home"))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🧹 **Unused Media Assets (${unused.length})**\n\nAssets not currently referenced by any active guide or tutorial:`,
                buttons
            );
            return;
        }

        if (ctx.data.startsWith("mediamgr:inspect:")) {
            const mediaId = normalizeMediaId(ctx.data.slice("mediamgr:inspect:".length));
            const view = await buildMediaInspectView(mediaId);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("mediamgr:rename:")) {
            const mediaId = ctx.data.slice("mediamgr:rename:".length);
            setMediaFlow({ userId: ctx.userId, mode: "RENAME", targetMediaId: mediaId });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✏️ Send the new **Name** for \`${mediaId}\`:`,
                [[Button.inline("❌ Cancel", Buffer.from(`mediamgr:inspect:${mediaId}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("mediamgr:desc:")) {
            const mediaId = ctx.data.slice("mediamgr:desc:".length);
            setMediaFlow({ userId: ctx.userId, mode: "EDIT_DESC", targetMediaId: mediaId });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `📝 Send the new **Description** for \`${mediaId}\` (or \`-\` to clear):`,
                [[Button.inline("❌ Cancel", Buffer.from(`mediamgr:inspect:${mediaId}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("mediamgr:setweb:")) {
            const mediaId = ctx.data.slice("mediamgr:setweb:".length);
            setMediaFlow({ userId: ctx.userId, mode: "SET_WEB_URL", targetMediaId: mediaId });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🌐 Send the **Web-Accessible URL** (\`https://...\`) for \`${mediaId}\` (or \`-\` to clear):`,
                [[Button.inline("❌ Cancel", Buffer.from(`mediamgr:inspect:${mediaId}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("mediamgr:attachguide:")) {
            const mediaId = ctx.data.slice("mediamgr:attachguide:".length);
            setMediaFlow({ userId: ctx.userId, mode: "ATTACH_GUIDE", targetMediaId: mediaId });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🔗 Send the **Guide ID** where you want to attach \`${mediaId}\`:`,
                [[Button.inline("❌ Cancel", Buffer.from(`mediamgr:inspect:${mediaId}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("mediamgr:delconfirm:")) {
            const mediaId = ctx.data.slice("mediamgr:delconfirm:".length);
            const refs = await MediaService.getMediaReferences(mediaId);
            if (refs.totalReferences > 0) {
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    `⚠️ **Cannot Safely Delete \`${mediaId}\`**\n\nThis media asset is currently referenced by:\n• **Guides:** \`${refs.guideIds.join(", ") || "None"}\`\n• **Tutorials:** \`${refs.tutorialIds.join(", ") || "None"}\`\n\nRemove its block from those guides/tutorials first.`,
                    [[Button.inline("⬅️ Back", Buffer.from(`mediamgr:inspect:${mediaId}`))]]
                );
                return;
            }
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🗑 **Delete Unused Media \`${mediaId}\`?**\n\nNo active guides or tutorials reference this asset.`,
                [
                    [Button.inline("✅ Confirm Delete", Buffer.from(`mediamgr:delrun:${mediaId}`))],
                    [Button.inline("❌ Cancel", Buffer.from(`mediamgr:inspect:${mediaId}`))]
                ]
            );
            return;
        }

        if (ctx.data.startsWith("mediamgr:delrun:")) {
            const mediaId = ctx.data.slice("mediamgr:delrun:".length);
            await MediaService.deleteMediaSafely(
                { userId: ctx.userId, name: ctx.firstName },
                mediaId
            );
            const view = await buildMediaLibraryHomeView();
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✅ Media asset \`${mediaId}\` removed.\n\n${view.text}`,
                view.buttons
            );
        }
    });
}
