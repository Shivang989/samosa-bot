import bigInt from "big-integer";
import { Api, TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { ENV } from "../../config/env";
import { logger } from "../../core/logger";
import { BotEvents } from "../../telegram/bot/events";
import { DmFlowCoordinator } from "../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../telegram/router/buttons";
import { BotMessageContext, extractTelegramId } from "../../telegram/types";
import { buildMainDashboard, editMenuMessage, isUserSessionConnected } from "../menus/screens";
import {
    MAX_TELEGRAM_CAPTION_LENGTH,
    renderDmStartText,
    validateDmStartText
} from "./dmui.formatter";
import {
    clearDmuiFlow,
    getActiveDmuiFlow,
    getDmStartConfig,
    SavedDmStartMedia,
    setDmStartMedia,
    setDmStartText,
    startDmuiFlow,
    SupportedDmMediaType
} from "./dmui.storage";

export const DMUI_TEXT_PROMPT = [
    `📝 SET DM "/start" MESSAGE TEXT`,
    ``,
    `Send the exact text to display. Supported tags:`,
    ``,
    `- "{mention}" — Mention the user`,
    `- "{first_name}" — User’s first name`,
    `- "{id}" — User’s Telegram ID`,
    `- "{username}" — User’s username, or "None" if unavailable`,
    `- "{status}" — "Connected" or "Disconnected", based on whether Samosa is connected to that user’s account`,
    ``,
    `Send your text now, or send "/default" to restore the default greeting.`
].join("\n");

export const DMUI_MEDIA_PROMPT = [
    `🖼️ **SET DM "/start" MEDIA**`,
    ``,
    `Send the media you want displayed with the bot's private \`/start\` response.`,
    ``,
    `Accepted types: **Photo**, **GIF / Animation**, **Video**, **Sticker**, **Audio**, **Voice Note**, **Video Note**, or **Document**.`,
    `Any caption attached to supported media will be preserved.`
].join("\n");

export function isDmuiOwner(userId: string): boolean {
    return Boolean(userId && ENV.OWNER_IDS.includes(userId));
}

export function buildDmuiMainMenu(): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    return {
        text: `🛠️ **DM \`/start\` Message Manager**\n\nChoose what you want to configure for the bot's private \`/start\` response:`,
        buttons: [
            [
                Button.inline("Media", Buffer.from("dmui:media")),
                Button.inline("Text", Buffer.from("dmui:text"))
            ]
        ]
    };
}

export function extractSupportedDmMedia(message: any, chatId?: string): SavedDmStartMedia | null {
    const media = message?.media;
    if (!media) return null;

    const caption = String(message.message || message.text || "").trim() || undefined;
    const sourceMessageId = typeof message.id === "number" ? message.id : undefined;

    if (media instanceof Api.MessageMediaPhoto || media.className === "MessageMediaPhoto") {
        const photo = media.photo;
        if (!photo || photo instanceof Api.PhotoEmpty || photo.className === "PhotoEmpty") {
            return null;
        }
        const fileRef = Buffer.isBuffer(photo.fileReference)
            ? photo.fileReference
            : Buffer.from(photo.fileReference || []);
        return {
            mediaType: "photo",
            supportsCaption: true,
            fileId: typeof media.fileId === "string" ? media.fileId : undefined,
            telegramId: String(photo.id),
            accessHash: String(photo.accessHash ?? "0"),
            fileReferenceBase64: fileRef.toString("base64"),
            caption,
            sourceChatId: chatId,
            sourceMessageId
        };
    }

    if (media instanceof Api.MessageMediaDocument || media.className === "MessageMediaDocument") {
        const doc = media.document;
        if (!doc || doc instanceof Api.DocumentEmpty || doc.className === "DocumentEmpty") {
            return null;
        }

        const attrs: any[] = Array.isArray(doc.attributes) ? doc.attributes : [];
        let mediaType: SupportedDmMediaType = "document";
        let fileName: string | undefined;

        for (const attr of attrs) {
            const cls = attr?.className || "";
            if (attr instanceof Api.DocumentAttributeFilename || cls === "DocumentAttributeFilename") {
                fileName = String(attr.fileName || "");
            } else if (attr instanceof Api.DocumentAttributeSticker || cls === "DocumentAttributeSticker") {
                mediaType = "sticker";
            } else if (attr instanceof Api.DocumentAttributeAnimated || cls === "DocumentAttributeAnimated") {
                mediaType = "animation";
            } else if (attr instanceof Api.DocumentAttributeVideo || cls === "DocumentAttributeVideo") {
                mediaType = attr.roundMessage ? "video_note" : "video";
            } else if (attr instanceof Api.DocumentAttributeAudio || cls === "DocumentAttributeAudio") {
                mediaType = attr.voice ? "voice" : "audio";
            }
        }

        const mime = String(doc.mimeType || "").toLowerCase();
        if (mediaType === "document") {
            if (mime === "image/gif" || mime === "application/x-tgsticker") {
                mediaType = mime === "image/gif" ? "animation" : "sticker";
            } else if (mime.startsWith("video/")) {
                mediaType = "video";
            } else if (mime.startsWith("audio/")) {
                mediaType = "audio";
            }
        }

        const supportsCaption = mediaType !== "sticker" && mediaType !== "video_note";
        const fileRef = Buffer.isBuffer(doc.fileReference)
            ? doc.fileReference
            : Buffer.from(doc.fileReference || []);

        return {
            mediaType,
            supportsCaption,
            fileId: typeof media.fileId === "string" ? media.fileId : undefined,
            telegramId: String(doc.id),
            accessHash: String(doc.accessHash ?? "0"),
            fileReferenceBase64: fileRef.toString("base64"),
            mimeType: doc.mimeType ? String(doc.mimeType) : undefined,
            fileName,
            caption: supportsCaption ? caption : undefined,
            sourceChatId: chatId,
            sourceMessageId
        };
    }

    return null;
}

function buildInputMediaFromSaved(saved: SavedDmStartMedia): Api.TypeInputMedia {
    const fileReference = Buffer.from(saved.fileReferenceBase64 || "", "base64");
    if (saved.mediaType === "photo") {
        return new Api.InputMediaPhoto({
            id: new Api.InputPhoto({
                id: bigInt(saved.telegramId),
                accessHash: bigInt(saved.accessHash),
                fileReference
            })
        });
    }

    return new Api.InputMediaDocument({
        id: new Api.InputDocument({
            id: bigInt(saved.telegramId),
            accessHash: bigInt(saved.accessHash),
            fileReference
        })
    });
}

async function sendMediaByType(
    bot: TelegramClient,
    target: any,
    saved: SavedDmStartMedia,
    captionText?: string,
    captionEntities?: Api.TypeMessageEntity[],
    buttons?: ReturnType<typeof Button.inline>[][]
): Promise<void> {
    const effectiveCaption = saved.supportsCaption ? captionText || "" : "";
    const effectiveEntities = saved.supportsCaption && effectiveCaption ? captionEntities : undefined;

    const dispatchInputMedia = async (mediaPayload: SavedDmStartMedia) => {
        const inputMedia = buildInputMediaFromSaved(mediaPayload);
        if (typeof (bot as any).sendFile === "function") {
            await bot.sendFile(target, {
                file: (mediaPayload.fileId || inputMedia) as any,
                caption: effectiveCaption,
                formattingEntities: effectiveEntities,
                voiceNote: mediaPayload.mediaType === "voice",
                videoNote: mediaPayload.mediaType === "video_note",
                supportsStreaming: mediaPayload.mediaType === "video" || mediaPayload.mediaType === "animation",
                forceDocument: mediaPayload.mediaType === "document",
                buttons
            });
            return;
        }

        await bot.sendMessage(target, {
            file: (mediaPayload.fileId || inputMedia) as any,
            message: effectiveCaption,
            formattingEntities: effectiveEntities,
            buttons
        });
    };

    try {
        await dispatchInputMedia(saved);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("FILE_REFERENCE_EXPIRED") && saved.sourceChatId && saved.sourceMessageId) {
            const refreshedMsgs: any = await bot
                .getMessages(saved.sourceChatId, { ids: [saved.sourceMessageId] })
                .catch(() => null);
            const original = Array.isArray(refreshedMsgs) ? refreshedMsgs[0] : null;
            const refreshed = original ? extractSupportedDmMedia(original, saved.sourceChatId) : null;
            if (refreshed) {
                refreshed.caption = saved.caption;
                await setDmStartMedia(refreshed, "system_refresh").catch(() => {});
                await dispatchInputMedia(refreshed);
                return;
            }
        }
        throw err;
    }
}

export async function sendConfiguredDmStartResponse(ctx: BotMessageContext): Promise<boolean> {
    const config = await getDmStartConfig();
    if (!config.media && !config.text) {
        return false;
    }

    const { buttons } = buildMainDashboard({
        userId: ctx.senderId,
        firstName: ctx.senderFirstName,
        username: ctx.senderUsername
    });

    const isConnected = isUserSessionConnected(ctx.senderId);
    const rendered = config.text
        ? renderDmStartText(config.text, {
              userId: ctx.senderId,
              firstName: ctx.senderFirstName,
              username: ctx.senderUsername,
              isConnected
          })
        : null;

    if (config.media && rendered) {
        if (config.media.supportsCaption && rendered.text.length <= MAX_TELEGRAM_CAPTION_LENGTH) {
            await sendMediaByType(
                ctx.bot,
                ctx.replyTarget,
                config.media,
                rendered.text,
                rendered.entities,
                buttons
            );
            return true;
        }

        await sendMediaByType(ctx.bot, ctx.replyTarget, config.media, config.media.caption);
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: rendered.text,
            formattingEntities: rendered.entities,
            parseMode: undefined,
            buttons
        });
        return true;
    }

    if (config.media) {
        await sendMediaByType(ctx.bot, ctx.replyTarget, config.media, config.media.caption, undefined, buttons);
        return true;
    }

    if (rendered) {
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: rendered.text,
            formattingEntities: rendered.entities,
            parseMode: undefined,
            buttons
        });
        return true;
    }

    return false;
}

export async function handleDmuiInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat || !isDmuiOwner(ctx.senderId)) {
        return false;
    }

    const flow = await getActiveDmuiFlow(ctx.senderId);
    if (!flow) {
        return false;
    }

    const lowerCmd = ctx.rawText.toLowerCase();

    if (lowerCmd === "/cancel" || lowerCmd.startsWith("/cancel@")) {
        await clearDmuiFlow(ctx.senderId);
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: "❌ Configuration cancelled."
        });
        return true;
    }

    if (flow.mode === "TEXT") {
        if (lowerCmd === "/default" || lowerCmd.startsWith("/default@")) {
            await setDmStartText(null, ctx.senderId);
            await clearDmuiFlow(ctx.senderId);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "✅ Default DM `/start` greeting restored."
            });
            return true;
        }

        const validation = validateDmStartText(ctx.rawText);
        if (!validation.valid) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `⚠️ ${validation.reason}`,
                buttons: [[Button.inline("❌ Cancel", Buffer.from(`dmui:cancel:${flow.nonce}`))]]
            });
            return true;
        }

        await setDmStartText(ctx.rawText.trim(), ctx.senderId);
        await clearDmuiFlow(ctx.senderId);
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: "✅ DM `/start` message text saved."
        });
        return true;
    }

    if (flow.mode === "MEDIA") {
        const chatId = extractTelegramId(ctx.replyTarget) || ctx.senderId;
        const parsedMedia = extractSupportedDmMedia(ctx.message, chatId);
        if (!parsedMedia) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message:
                    "⚠️ Unsupported media type.\n\nPlease send a **Photo**, **GIF / Animation**, **Video**, **Sticker**, **Audio**, **Voice Note**, **Video Note**, or **Document**.",
                buttons: [[Button.inline("❌ Cancel", Buffer.from(`dmui:cancel:${flow.nonce}`))]]
            });
            return true;
        }

        await setDmStartMedia(parsedMedia, ctx.senderId);
        await clearDmuiFlow(ctx.senderId);
        const captionNote = parsedMedia.caption ? " (with caption)" : "";
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: `✅ DM \`/start\` media saved (**${parsedMedia.mediaType}**${captionNote}).`
        });
        return true;
    }

    return false;
}

export function registerDmuiHandlers(): void {
    DmFlowCoordinator.register("dmui_panel", (uid) => {
        if (uid) return clearDmuiFlow(uid);
    });
    BotEvents.registerInterceptor(handleDmuiInput);

    const rejectGroupOrChannel = async (ctx: BotMessageContext) => {
        if (!isDmuiOwner(ctx.senderId)) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "⛔ Permission denied. This command is restricted to the bot owner.",
                replyTo: ctx.message?.id
            });
            return;
        }
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: "⚠️ `/dmui` is available only in the owner's private DM with the bot.",
            replyTo: ctx.message?.id
        });
    };

    BotEvents.registerGroupCommand("dmui", rejectGroupOrChannel);
    BotEvents.registerChannelCommand("dmui", rejectGroupOrChannel);

    BotEvents.registerDmCommand("dmui", async (ctx) => {
        if (!ctx.isPrivateChat) {
            await rejectGroupOrChannel(ctx);
            return;
        }

        if (!isDmuiOwner(ctx.senderId)) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "⛔ Permission denied. This command is restricted to the bot owner."
            });
            return;
        }

        await clearDmuiFlow(ctx.senderId);
        const menu = buildDmuiMainMenu();
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: menu.text,
            buttons: menu.buttons
        });
    });

    ButtonRouter.registerPrefix("dmui:", async (ctx) => {
        if (!isDmuiOwner(ctx.userId)) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "⛔ Permission denied.", alert: true }).catch(() => {});
            }
            return;
        }

        const rawMsgId = ctx.event?.messageId ?? ctx.event?.query?.msgId;
        const msgId = typeof rawMsgId === "number" ? rawMsgId : undefined;

        if (ctx.data === "dmui:media") {
            const flow = await startDmuiFlow(ctx.userId, "MEDIA", msgId);
            await editMenuMessage(ctx.event, ctx.bot, DMUI_MEDIA_PROMPT, [
                [Button.inline("❌ Cancel", Buffer.from(`dmui:cancel:${flow.nonce}`))]
            ]);
            return;
        }

        if (ctx.data === "dmui:text") {
            const flow = await startDmuiFlow(ctx.userId, "TEXT", msgId);
            await editMenuMessage(ctx.event, ctx.bot, DMUI_TEXT_PROMPT, [
                [Button.inline("❌ Cancel", Buffer.from(`dmui:cancel:${flow.nonce}`))]
            ]);
            return;
        }

        if (ctx.data.startsWith("dmui:cancel:")) {
            const nonce = ctx.data.slice("dmui:cancel:".length);
            const active = await getActiveDmuiFlow(ctx.userId);
            if (!active || active.nonce !== nonce) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event.answer({ message: "This menu has expired or already closed.", alert: true }).catch(() => {});
                }
                return;
            }

            await clearDmuiFlow(ctx.userId);
            await editMenuMessage(ctx.event, ctx.bot, "❌ Configuration cancelled.", []);
            return;
        }

        logger.warn("dmui", "unknown_callback_ignored", { data: ctx.data, userId: ctx.userId });
    });
}
