import crypto from "crypto";
import { Api, TelegramClient } from "telegram";
import { HelpAudit } from "../audit/help-audit";
import { HelpCache } from "../cache/help-cache";
import { HelpPermissions } from "../permissions/help-permissions";
import { getHelpCollections } from "../shared/collections";
import { HelpMediaAssetType, HelpMediaDoc, TelegramMediaReference } from "../shared/types";

export interface RegisterMediaInput {
    mediaId?: string;
    name: string;
    description?: string;
    assetType: HelpMediaAssetType;
    webUrl?: string;
    botFileId?: string;
    botFileRef?: TelegramMediaReference;
    userbotFileRef?: TelegramMediaReference;
    mimeType?: string;
    fileSizeBytes?: number;
}

export interface MediaReferenceSummary {
    mediaId: string;
    guideIds: string[];
    tutorialIds: string[];
    totalReferences: number;
}

export function normalizeMediaId(raw: string): string {
    return String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "");
}

export function extractTelegramMediaAsset(
    message: any,
    platform: "bot" | "userbot",
    sourceChatId?: string
): {
    assetType: HelpMediaAssetType;
    botFileId?: string;
    botFileRef?: TelegramMediaReference;
    userbotFileRef?: TelegramMediaReference;
    mimeType?: string;
    fileSizeBytes?: number;
    suggestedName?: string;
} | null {
    const media = message?.media;
    if (!media) return null;
    const sourceMessageId = typeof message?.id === "number" ? message.id : undefined;

    if (media instanceof Api.MessageMediaPhoto || media.className === "MessageMediaPhoto") {
        const photo = media.photo;
        if (!photo || photo instanceof Api.PhotoEmpty || photo.className === "PhotoEmpty") {
            return null;
        }
        const fileRef = Buffer.isBuffer(photo.fileReference)
            ? photo.fileReference
            : Buffer.from(photo.fileReference || []);

        const nativeRef: TelegramMediaReference = {
            telegramId: String(photo.id),
            accessHash: String(photo.accessHash ?? "0"),
            fileReferenceBase64: fileRef.toString("base64"),
            mimeType: "image/jpeg",
            sourceChatId,
            sourceMessageId
        };

        const rawBotFileId =
            platform === "bot" && typeof media.fileId === "string" && media.fileId.trim()
                ? media.fileId.trim()
                : undefined;

        return {
            assetType: "image",
            botFileId: rawBotFileId,
            botFileRef: platform === "bot" ? nativeRef : undefined,
            userbotFileRef: platform === "userbot" ? nativeRef : undefined,
            mimeType: "image/jpeg",
            suggestedName: `photo_${String(photo.id)}`
        };
    }

    if (media instanceof Api.MessageMediaDocument || media.className === "MessageMediaDocument") {
        const doc = media.document;
        if (!doc || doc instanceof Api.DocumentEmpty || doc.className === "DocumentEmpty") {
            return null;
        }

        const attrs: any[] = Array.isArray(doc.attributes) ? doc.attributes : [];
        let assetType: HelpMediaAssetType = "attachment";
        let fileName: string | undefined;

        for (const attr of attrs) {
            const cls = attr?.className || "";
            if (attr instanceof Api.DocumentAttributeFilename || cls === "DocumentAttributeFilename") {
                fileName = String(attr.fileName || "");
            } else if (attr instanceof Api.DocumentAttributeAnimated || cls === "DocumentAttributeAnimated") {
                assetType = "gif";
            } else if (attr instanceof Api.DocumentAttributeVideo || cls === "DocumentAttributeVideo") {
                assetType = "video";
            }
        }

        const mime = String(doc.mimeType || "").toLowerCase();
        if (assetType === "attachment") {
            if (mime === "image/gif") assetType = "gif";
            else if (mime.startsWith("image/")) assetType = "image";
            else if (mime.startsWith("video/")) assetType = "video";
        }

        const fileRef = Buffer.isBuffer(doc.fileReference)
            ? doc.fileReference
            : Buffer.from(doc.fileReference || []);

        const nativeRef: TelegramMediaReference = {
            telegramId: String(doc.id),
            accessHash: String(doc.accessHash ?? "0"),
            fileReferenceBase64: fileRef.toString("base64"),
            mimeType: doc.mimeType ? String(doc.mimeType) : undefined,
            sourceChatId,
            sourceMessageId
        };

        const rawBotFileId =
            platform === "bot" && typeof media.fileId === "string" && media.fileId.trim()
                ? media.fileId.trim()
                : undefined;

        return {
            assetType,
            botFileId: rawBotFileId,
            botFileRef: platform === "bot" ? nativeRef : undefined,
            userbotFileRef: platform === "userbot" ? nativeRef : undefined,
            mimeType: doc.mimeType ? String(doc.mimeType) : undefined,
            fileSizeBytes: typeof doc.size === "number" ? doc.size : Number(doc.size || 0) || undefined,
            suggestedName: fileName || `${assetType}_${String(doc.id)}`
        };
    }

    return null;
}

export class MediaLibraryService {
    public async getMedia(mediaId: string): Promise<HelpMediaDoc | null> {
        const cleanId = normalizeMediaId(mediaId);
        if (!cleanId) return null;
        return getHelpCollections().media.findOne({ mediaId: cleanId });
    }

    public async listMedia(options?: {
        assetType?: HelpMediaAssetType;
        page?: number;
        pageSize?: number;
    }): Promise<{ items: HelpMediaDoc[]; total: number }> {
        const page = Math.max(0, options?.page || 0);
        const pageSize = Math.max(1, Math.min(30, options?.pageSize || 8));
        const filter: Record<string, unknown> = {};
        if (options?.assetType) {
            filter.assetType = options.assetType;
        }

        const col = getHelpCollections().media;
        const [total, items] = await Promise.all([
            col.countDocuments(filter),
            col
                .find(filter)
                .sort({ createdAt: -1 })
                .skip(page * pageSize)
                .limit(pageSize)
                .toArray()
        ]);

        return { items, total };
    }

    public async registerMedia(
        actor: { userId: string; name: string },
        input: RegisterMediaInput
    ): Promise<HelpMediaDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.media.manage");

        const name = String(input.name || "").trim();
        if (!name) {
            throw new Error("Media name is required.");
        }

        const hasAnyReference = Boolean(
            input.webUrl?.trim() ||
                input.botFileId?.trim() ||
                input.botFileRef?.telegramId ||
                input.userbotFileRef?.telegramId
        );
        if (!hasAnyReference) {
            throw new Error(
                "At least one media reference (Bot file ID, Userbot MTProto reference, or Web URL) is required."
            );
        }

        const mediaId =
            normalizeMediaId(input.mediaId || "") ||
            `media_${crypto.randomBytes(4).toString("hex")}`;

        const existing = await this.getMedia(mediaId);
        if (existing) {
            throw new Error(`Media ID '${mediaId}' already exists.`);
        }

        const now = new Date();
        const doc: HelpMediaDoc = {
            mediaId,
            name,
            description: String(input.description || "").trim(),
            assetType: input.assetType,
            webUrl: input.webUrl?.trim() || undefined,
            botFileId: input.botFileId?.trim() || undefined,
            botFileRef: input.botFileRef,
            userbotFileRef: input.userbotFileRef,
            mimeType: input.mimeType?.trim() || undefined,
            fileSizeBytes: input.fileSizeBytes,
            uploadedBy: actor.userId,
            createdAt: now,
            updatedAt: now
        };

        await getHelpCollections().media.insertOne(doc);

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "MEDIA_UPLOADED",
            entityType: "media",
            entityId: mediaId,
            summary: `Registered ${input.assetType} asset "${name}" (${mediaId})`
        });

        await HelpCache.bumpPublishedVersion();
        return doc;
    }

    public async updateMedia(
        actor: { userId: string; name: string },
        mediaId: string,
        patch: Partial<Omit<RegisterMediaInput, "mediaId">>
    ): Promise<HelpMediaDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.media.manage");

        const cleanId = normalizeMediaId(mediaId);
        const existing = await this.getMedia(cleanId);
        if (!existing) {
            throw new Error(`Media asset '${cleanId}' not found.`);
        }

        const updated: HelpMediaDoc = {
            ...existing,
            name: patch.name !== undefined ? String(patch.name).trim() || existing.name : existing.name,
            description:
                patch.description !== undefined
                    ? String(patch.description).trim()
                    : existing.description,
            assetType: patch.assetType ?? existing.assetType,
            webUrl:
                patch.webUrl !== undefined
                    ? patch.webUrl.trim() || undefined
                    : existing.webUrl,
            botFileId:
                patch.botFileId !== undefined
                    ? patch.botFileId.trim() || undefined
                    : existing.botFileId,
            botFileRef:
                patch.botFileRef !== undefined
                    ? patch.botFileRef
                    : existing.botFileRef,
            userbotFileRef:
                patch.userbotFileRef !== undefined
                    ? patch.userbotFileRef
                    : existing.userbotFileRef,
            mimeType: patch.mimeType !== undefined ? patch.mimeType : existing.mimeType,
            fileSizeBytes:
                patch.fileSizeBytes !== undefined ? patch.fileSizeBytes : existing.fileSizeBytes,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().media.updateOne({ mediaId: cleanId }, { $set: setFields });

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "MEDIA_UPDATED",
            entityType: "media",
            entityId: cleanId,
            summary: `Updated media asset "${updated.name}" (${cleanId})`
        });

        await HelpCache.bumpPublishedVersion();
        return updated;
    }

    public async attachMediaToTutorial(
        actor: { userId: string; name: string },
        mediaId: string,
        tutorialId: string
    ): Promise<void> {
        await HelpPermissions.requirePermission(actor.userId, "help.media.manage");
        const cleanMediaId = normalizeMediaId(mediaId);
        const media = await this.getMedia(cleanMediaId);
        if (!media) {
            throw new Error(`Media asset '${cleanMediaId}' not found.`);
        }

        const cols = getHelpCollections();
        const tutorial = await cols.tutorials.findOne({ tutorialId: tutorialId.trim() });
        if (!tutorial) {
            throw new Error(`Tutorial '${tutorialId}' not found.`);
        }

        const nextMediaIds = Array.from(new Set([...(tutorial.mediaIds || []), cleanMediaId]));
        await cols.tutorials.updateOne(
            { tutorialId: tutorial.tutorialId },
            { $set: { mediaIds: nextMediaIds, updatedBy: actor.userId, updatedAt: new Date() } }
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "MEDIA_ATTACHED_TUTORIAL",
            entityType: "media",
            entityId: cleanMediaId,
            summary: `Attached media "${media.name}" (${cleanMediaId}) to tutorial '${tutorial.tutorialId}'`
        });

        await HelpCache.bumpPublishedVersion();
    }

    public async getMediaReferences(mediaId: string): Promise<MediaReferenceSummary> {
        const cleanId = normalizeMediaId(mediaId);
        const cols = getHelpCollections();

        const [guides, tutorials] = await Promise.all([
            cols.guides
                .find({
                    status: { $ne: "ARCHIVED" },
                    $or: [{ mediaIds: cleanId }, { "blocks.mediaId": cleanId }]
                })
                .toArray(),
            cols.tutorials
                .find({
                    status: { $ne: "ARCHIVED" },
                    $or: [{ mediaIds: cleanId }, { "steps.mediaId": cleanId }]
                })
                .toArray()
        ]);

        const guideIds = guides.map((g) => g.guideId);
        const tutorialIds = tutorials.map((t) => t.tutorialId);

        return {
            mediaId: cleanId,
            guideIds,
            tutorialIds,
            totalReferences: guideIds.length + tutorialIds.length
        };
    }

    public async findUnusedMedia(): Promise<HelpMediaDoc[]> {
        const cols = getHelpCollections();
        const [allMedia, activeGuides, activeTutorials] = await Promise.all([
            cols.media.find({}).sort({ createdAt: -1 }).toArray(),
            cols.guides.find({ status: { $ne: "ARCHIVED" } }).toArray(),
            cols.tutorials.find({ status: { $ne: "ARCHIVED" } }).toArray()
        ]);

        const usedIds = new Set<string>();
        for (const g of activeGuides) {
            for (const mId of g.mediaIds || []) usedIds.add(mId);
            for (const b of g.blocks || []) {
                if (b.mediaId) usedIds.add(b.mediaId);
            }
        }
        for (const t of activeTutorials) {
            for (const mId of t.mediaIds || []) usedIds.add(mId);
            for (const s of t.steps || []) {
                if (s.mediaId) usedIds.add(s.mediaId);
            }
        }

        return allMedia.filter((m) => !usedIds.has(m.mediaId));
    }

    public async deleteMediaSafely(
        actor: { userId: string; name: string },
        mediaId: string,
        options?: { force?: boolean }
    ): Promise<{ deleted: boolean; blockedByReferences?: MediaReferenceSummary }> {
        await HelpPermissions.requirePermission(actor.userId, "help.media.manage");

        const cleanId = normalizeMediaId(mediaId);
        const existing = await this.getMedia(cleanId);
        if (!existing) {
            throw new Error(`Media asset '${cleanId}' not found.`);
        }

        const refs = await this.getMediaReferences(cleanId);
        if (refs.totalReferences > 0 && !options?.force) {
            return {
                deleted: false,
                blockedByReferences: refs
            };
        }

        await getHelpCollections().media.deleteOne({ mediaId: cleanId });

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "MEDIA_DELETED",
            entityType: "media",
            entityId: cleanId,
            summary: `Removed media asset "${existing.name}" (${cleanId})`
        });

        await HelpCache.bumpPublishedVersion();
        return { deleted: true };
    }

    /**
     * Dispatches a media asset using the platform-specific reference (Bot fileId vs Userbot MTProto InputMedia).
     * Never breaks the Help Center screen if media delivery fails—returns false so text fallback displays cleanly.
     */
    public async deliverMediaWithFallback(params: {
        client: TelegramClient;
        target: any;
        platform: "bot" | "userbot";
        media: HelpMediaDoc;
        caption?: string;
    }): Promise<boolean> {
        const { client, target, platform, media, caption } = params;
        try {
            if (platform === "bot") {
                const effectiveCaption = caption || media.description || media.name;
                const cleanBotFileId =
                    media.botFileId &&
                    !media.botFileId.startsWith("bot_photo_") &&
                    !media.botFileId.startsWith("bot_doc_")
                        ? media.botFileId
                        : undefined;

                const sendBotPayload = async (filePayload: any) => {
                    if (typeof (client as any).sendFile === "function") {
                        await client.sendFile(target, {
                            file: filePayload,
                            caption: effectiveCaption,
                            supportsStreaming: media.assetType === "video" || media.assetType === "gif",
                            forceDocument: media.assetType === "attachment"
                        });
                    } else {
                        await client.sendMessage(target, {
                            file: filePayload,
                            message: effectiveCaption
                        });
                    }
                };

                if (cleanBotFileId) {
                    await sendBotPayload(cleanBotFileId);
                    return true;
                }

                if (media.botFileRef?.telegramId) {
                    const bigInt = (await import("big-integer")).default;
                    const buildBotInputMedia = (ref: TelegramMediaReference) => {
                        const fileReference = Buffer.from(ref.fileReferenceBase64 || "", "base64");
                        return media.assetType === "image"
                            ? new Api.InputMediaPhoto({
                                  id: new Api.InputPhoto({
                                      id: bigInt(ref.telegramId),
                                      accessHash: bigInt(ref.accessHash || "0"),
                                      fileReference
                                  })
                              })
                            : new Api.InputMediaDocument({
                                  id: new Api.InputDocument({
                                      id: bigInt(ref.telegramId),
                                      accessHash: bigInt(ref.accessHash || "0"),
                                      fileReference
                                  })
                              });
                    };

                    try {
                        await sendBotPayload(buildBotInputMedia(media.botFileRef));
                        return true;
                    } catch (innerErr: unknown) {
                        const errMsg = innerErr instanceof Error ? innerErr.message : String(innerErr);
                        if (
                            errMsg.includes("FILE_REFERENCE_EXPIRED") &&
                            media.botFileRef.sourceChatId &&
                            media.botFileRef.sourceMessageId &&
                            typeof (client as any).getMessages === "function"
                        ) {
                            const msgs: any = await client
                                .getMessages(media.botFileRef.sourceChatId, {
                                    ids: [media.botFileRef.sourceMessageId]
                                })
                                .catch(() => null);
                            const orig = Array.isArray(msgs) ? msgs[0] : null;
                            const refreshed = orig
                                ? extractTelegramMediaAsset(orig, "bot", media.botFileRef.sourceChatId)
                                : null;
                            if (refreshed?.botFileRef) {
                                await getHelpCollections()
                                    .media.updateOne(
                                        { mediaId: media.mediaId },
                                        { $set: { botFileRef: refreshed.botFileRef, updatedAt: new Date() } }
                                    )
                                    .catch(() => {});
                                await sendBotPayload(buildBotInputMedia(refreshed.botFileRef));
                                return true;
                            }
                        }
                        throw innerErr;
                    }
                }

                if (media.webUrl) {
                    await sendBotPayload(media.webUrl);
                    return true;
                }

                return false;
            }

            if (platform === "userbot") {
                if (!media.userbotFileRef?.telegramId) return false;
                const bigInt = (await import("big-integer")).default;
                const fileReference = Buffer.from(
                    media.userbotFileRef.fileReferenceBase64 || "",
                    "base64"
                );
                const inputMedia =
                    media.assetType === "image"
                        ? new Api.InputMediaPhoto({
                              id: new Api.InputPhoto({
                                  id: bigInt(media.userbotFileRef.telegramId),
                                  accessHash: bigInt(media.userbotFileRef.accessHash || "0"),
                                  fileReference
                              })
                          })
                        : new Api.InputMediaDocument({
                              id: new Api.InputDocument({
                                  id: bigInt(media.userbotFileRef.telegramId),
                                  accessHash: bigInt(media.userbotFileRef.accessHash || "0"),
                                  fileReference
                              })
                          });

                await client.sendMessage(target, {
                    file: inputMedia as any,
                    message: caption || media.description || media.name
                });
                return true;
            }
        } catch {
            return false;
        }
        return false;
    }
}

export const MediaService = new MediaLibraryService();
