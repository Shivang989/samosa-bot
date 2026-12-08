import bigInt from "big-integer";
import { Api, TelegramClient } from "telegram";
import { HelpDocRepo } from "./help.doc-repo";
import { HelpVideoRef } from "./help.types";

export function extractVideoFromMessage(message: any, sourceChatId?: string): HelpVideoRef | null {
    const media = message?.media;
    if (!media) return null;
    const sourceMessageId = typeof message?.id === "number" ? message.id : undefined;

    if (media instanceof Api.MessageMediaDocument || media.className === "MessageMediaDocument") {
        const doc = media.document;
        if (!doc || doc instanceof Api.DocumentEmpty || doc.className === "DocumentEmpty") {
            return null;
        }
        const attrs: any[] = Array.isArray(doc.attributes) ? doc.attributes : [];
        let assetType: "video" | "animation" | "document" = "document";
        for (const attr of attrs) {
            const cls = attr?.className || "";
            if (attr instanceof Api.DocumentAttributeAnimated || cls === "DocumentAttributeAnimated") {
                assetType = "animation";
            } else if (attr instanceof Api.DocumentAttributeVideo || cls === "DocumentAttributeVideo") {
                assetType = "video";
            }
        }
        const mimeType = String(doc.mimeType || "");
        if (assetType === "document" && !mimeType.startsWith("video/")) {
            return null;
        }
        const fileRef = Buffer.isBuffer(doc.fileReference)
            ? doc.fileReference
            : Buffer.from(doc.fileReference || []);
        return {
            assetType,
            botFileId: typeof media.fileId === "string" && media.fileId.trim() ? media.fileId.trim() : undefined,
            telegramId: String(doc.id),
            accessHash: String(doc.accessHash ?? "0"),
            fileReferenceBase64: fileRef.toString("base64"),
            mimeType: mimeType || "video/mp4",
            sourceChatId,
            sourceMessageId
        };
    }

    return null;
}

export async function sendSavedDocVideo(
    client: TelegramClient,
    target: any,
    docId: string,
    video: HelpVideoRef,
    caption: string
): Promise<boolean> {
    if (video.botFileId && !video.botFileId.startsWith("bot_")) {
        try {
            await client.sendFile(target, { file: video.botFileId, caption });
            return true;
        } catch {}
    }

    const sendWithRef = async (refB64: string) => {
        const inputDoc = new Api.InputMediaDocument({
            id: new Api.InputDocument({
                id: bigInt(video.telegramId),
                accessHash: bigInt(video.accessHash),
                fileReference: Buffer.from(refB64, "base64")
            })
        });
        await client.sendMessage(target, { message: caption, file: inputDoc });
    };

    try {
        await sendWithRef(video.fileReferenceBase64);
        return true;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/FILE_REFERENCE_EXPIRED/i.test(msg) && video.sourceChatId && video.sourceMessageId) {
            try {
                const msgs = await client.getMessages(video.sourceChatId, {
                    ids: [video.sourceMessageId]
                });
                const fresh = msgs?.[0] ? extractVideoFromMessage(msgs[0], video.sourceChatId) : null;
                if (fresh) {
                    await HelpDocRepo.updateVideo(docId, fresh);
                    await sendWithRef(fresh.fileReferenceBase64);
                    return true;
                }
            } catch {}
        }
        return false;
    }
}

