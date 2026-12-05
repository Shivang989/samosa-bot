import crypto from "crypto";
import { HelpAudit } from "../audit/help-audit";
import { HelpCache } from "../cache/help-cache";
import { CommandService, normalizeCommandKey } from "../commands/command-service";
import { MediaService, normalizeMediaId } from "../media/media-service";
import { HelpPermissions } from "../permissions/help-permissions";
import { getHelpCollections } from "../shared/collections";
import {
    DocStatus,
    GuideBlock,
    GuideBlockType,
    HelpGuideDoc,
    HelpPlatform,
    PlatformVisibility
} from "../shared/types";

export interface GuideBlockTypeMeta {
    type: GuideBlockType;
    icon: string;
    label: string;
}

export const GUIDE_BLOCK_TYPES: readonly GuideBlockTypeMeta[] = [
    { type: "intro", icon: "📌", label: "Short Introduction" },
    { type: "command_ref", icon: "⌘", label: "Command Reference" },
    { type: "syntax", icon: "⌨️", label: "Syntax" },
    { type: "explanation", icon: "📖", label: "Explanation" },
    { type: "steps", icon: "1️⃣", label: "Numbered Instructions" },
    { type: "bullets", icon: "•", label: "Bullet List" },
    { type: "code", icon: "💻", label: "Code Example" },
    { type: "image", icon: "🖼️", label: "Image" },
    { type: "video", icon: "🎥", label: "Video" },
    { type: "note", icon: "💡", label: "Important Note" },
    { type: "warning", icon: "⚠️", label: "Warning" },
    { type: "permissions", icon: "🔐", label: "Permission Requirements" },
    { type: "related_commands", icon: "🔗", label: "Related Commands" },
    { type: "faq", icon: "❓", label: "FAQ" },
    { type: "tutorial_ref", icon: "🎓", label: "Interactive Tutorial Reference" }
] as const;

export interface CreateGuideInput {
    guideId: string;
    title: string;
    intro: string;
    relatedCommandKey?: string;
    blocks?: Array<Omit<GuideBlock, "blockId"> & { blockId?: string }>;
    visibility?: PlatformVisibility;
    status?: DocStatus;
}

export interface GuideValidationResult {
    valid: boolean;
    errors: string[];
}

export function normalizeGuideId(raw: string): string {
    return String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "");
}

function collectGuideReferences(blocks: GuideBlock[]): {
    mediaIds: string[];
    tutorialIds: string[];
} {
    const mediaIds = new Set<string>();
    const tutorialIds = new Set<string>();

    for (const b of blocks) {
        if (b.mediaId) {
            const cleanM = normalizeMediaId(b.mediaId);
            if (cleanM) mediaIds.add(cleanM);
        }
        if (b.tutorialId) {
            const cleanT = String(b.tutorialId).trim();
            if (cleanT) tutorialIds.add(cleanT);
        }
    }

    return {
        mediaIds: Array.from(mediaIds),
        tutorialIds: Array.from(tutorialIds)
    };
}

export class GuideEditorService {
    public async getGuide(guideId: string): Promise<HelpGuideDoc | null> {
        const cleanId = normalizeGuideId(guideId);
        if (!cleanId) return null;
        return getHelpCollections().guides.findOne({ guideId: cleanId });
    }

    public async listGuides(options?: {
        includeDrafts?: boolean;
        includeArchived?: boolean;
        page?: number;
        pageSize?: number;
    }): Promise<{ items: HelpGuideDoc[]; total: number }> {
        const page = Math.max(0, options?.page || 0);
        const pageSize = Math.max(1, Math.min(25, options?.pageSize || 8));
        const filter: Record<string, unknown> = {};

        if (!options?.includeArchived && !options?.includeDrafts) {
            filter.status = "PUBLISHED";
        } else if (!options?.includeArchived) {
            filter.status = { $ne: "ARCHIVED" };
        }

        const col = getHelpCollections().guides;
        const [total, items] = await Promise.all([
            col.countDocuments(filter),
            col
                .find(filter)
                .sort({ updatedAt: -1 })
                .skip(page * pageSize)
                .limit(pageSize)
                .toArray()
        ]);

        return { items, total };
    }

    private async recordRevision(
        guideId: string,
        version: number,
        snapshot: HelpGuideDoc,
        changeDescription: string,
        updatedBy: string
    ): Promise<void> {
        const { _id, ...cleanSnapshot } = snapshot;
        await getHelpCollections().revisions.insertOne({
            revisionId: crypto.randomUUID(),
            entityType: "guide",
            entityId: guideId,
            version,
            snapshot: cleanSnapshot as unknown as Record<string, unknown>,
            changeDescription,
            updatedBy,
            createdAt: new Date()
        });
    }

    public async createGuide(
        actor: { userId: string; name: string },
        input: CreateGuideInput
    ): Promise<HelpGuideDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.guide.edit");

        const guideId = normalizeGuideId(input.guideId);
        if (!guideId || guideId.length < 2) {
            throw new Error("Guide ID must contain at least 2 alphanumeric characters.");
        }
        const title = String(input.title || "").trim();
        if (!title) {
            throw new Error("Guide title is required.");
        }
        const intro = String(input.intro || "").trim();
        if (!intro) {
            throw new Error("Guide short introduction is required.");
        }

        const existing = await this.getGuide(guideId);
        if (existing) {
            throw new Error(`Guide ID '${guideId}' already exists.`);
        }

        const relatedCommandKey = input.relatedCommandKey
            ? normalizeCommandKey(input.relatedCommandKey)
            : undefined;

        const blocks: GuideBlock[] = (input.blocks || []).map((b) => ({
            blockId: b.blockId || `blk_${crypto.randomBytes(3).toString("hex")}`,
            type: b.type,
            title: b.title?.trim() || undefined,
            content: String(b.content || "").trim(),
            items: Array.isArray(b.items) ? b.items.map((i) => String(i).trim()).filter(Boolean) : undefined,
            mediaId: b.mediaId ? normalizeMediaId(b.mediaId) : undefined,
            tutorialId: b.tutorialId?.trim() || undefined,
            platforms: b.platforms && b.platforms.length > 0 ? b.platforms : undefined
        }));

        const refs = collectGuideReferences(blocks);
        const now = new Date();
        const status: DocStatus = input.status === "PUBLISHED" ? "PUBLISHED" : "DRAFT";

        const doc: HelpGuideDoc = {
            guideId,
            title,
            intro,
            relatedCommandKey: relatedCommandKey || undefined,
            blocks,
            mediaIds: refs.mediaIds,
            tutorialIds: refs.tutorialIds,
            visibility: input.visibility || { bot: true, userbot: true, web: true },
            status,
            version: 1,
            createdBy: actor.userId,
            updatedBy: actor.userId,
            createdAt: now,
            updatedAt: now
        };

        if (status === "PUBLISHED") {
            const check = await this.validateGuideData(doc);
            if (!check.valid) {
                throw new Error(`Guide validation failed: ${check.errors.join("; ")}`);
            }
        }

        await getHelpCollections().guides.insertOne(doc);

        if (relatedCommandKey) {
            await getHelpCollections()
                .commands.updateOne(
                    { commandKey: relatedCommandKey },
                    { $set: { relatedGuideId: guideId, updatedAt: now } }
                )
                .catch(() => {});
        }

        await this.recordRevision(guideId, 1, doc, `Created guide '${guideId}' (${status})`, actor.userId);

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "GUIDE_CREATED",
            entityType: "guide",
            entityId: guideId,
            summary: `Created structured guide "${title}" (${guideId}) [${status}]`
        });

        if (status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return doc;
    }

    public async updateGuideMeta(
        actor: { userId: string; name: string },
        guideId: string,
        patch: {
            title?: string;
            intro?: string;
            relatedCommandKey?: string;
            visibility?: PlatformVisibility;
        }
    ): Promise<HelpGuideDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.guide.edit");

        const cleanId = normalizeGuideId(guideId);
        const existing = await this.getGuide(cleanId);
        if (!existing) {
            throw new Error(`Guide '${cleanId}' not found.`);
        }

        const nextVersion = (existing.version || 1) + 1;
        const updated: HelpGuideDoc = {
            ...existing,
            title:
                patch.title !== undefined
                    ? String(patch.title).trim() || existing.title
                    : existing.title,
            intro:
                patch.intro !== undefined
                    ? String(patch.intro).trim() || existing.intro
                    : existing.intro,
            relatedCommandKey:
                patch.relatedCommandKey !== undefined
                    ? normalizeCommandKey(patch.relatedCommandKey) || undefined
                    : existing.relatedCommandKey,
            visibility: patch.visibility ?? existing.visibility,
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().guides.updateOne({ guideId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            updated,
            `Updated guide '${cleanId}' metadata (v${nextVersion})`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "GUIDE_UPDATED",
            entityType: "guide",
            entityId: cleanId,
            summary: `Updated guide "${updated.title}" (${cleanId}) to v${nextVersion}`
        });

        if (updated.status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return updated;
    }

    public async addBlock(
        actor: { userId: string; name: string },
        guideId: string,
        blockInput: Omit<GuideBlock, "blockId">
    ): Promise<{ guide: HelpGuideDoc; block: GuideBlock }> {
        await HelpPermissions.requirePermission(actor.userId, "help.guide.edit");

        const cleanId = normalizeGuideId(guideId);
        const existing = await this.getGuide(cleanId);
        if (!existing) {
            throw new Error(`Guide '${cleanId}' not found.`);
        }

        const newBlock: GuideBlock = {
            blockId: `blk_${crypto.randomBytes(3).toString("hex")}`,
            type: blockInput.type,
            title: blockInput.title?.trim() || undefined,
            content: String(blockInput.content || "").trim(),
            items: Array.isArray(blockInput.items)
                ? blockInput.items.map((i) => String(i).trim()).filter(Boolean)
                : undefined,
            mediaId: blockInput.mediaId ? normalizeMediaId(blockInput.mediaId) : undefined,
            tutorialId: blockInput.tutorialId?.trim() || undefined,
            platforms:
                blockInput.platforms && blockInput.platforms.length > 0
                    ? blockInput.platforms
                    : undefined
        };

        const nextBlocks = [...existing.blocks, newBlock];
        const refs = collectGuideReferences(nextBlocks);
        const nextVersion = (existing.version || 1) + 1;

        const updated: HelpGuideDoc = {
            ...existing,
            blocks: nextBlocks,
            mediaIds: refs.mediaIds,
            tutorialIds: refs.tutorialIds,
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().guides.updateOne({ guideId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            updated,
            `Added ${newBlock.type} block (${newBlock.blockId}) to '${cleanId}'`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "GUIDE_UPDATED",
            entityType: "guide",
            entityId: cleanId,
            summary: `Added ${newBlock.type} block to guide "${updated.title}"`
        });

        if (updated.status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return { guide: updated, block: newBlock };
    }

    public async updateBlock(
        actor: { userId: string; name: string },
        guideId: string,
        blockId: string,
        patch: Partial<Omit<GuideBlock, "blockId">>
    ): Promise<HelpGuideDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.guide.edit");

        const cleanId = normalizeGuideId(guideId);
        const existing = await this.getGuide(cleanId);
        if (!existing) {
            throw new Error(`Guide '${cleanId}' not found.`);
        }

        const idx = existing.blocks.findIndex((b) => b.blockId === blockId);
        if (idx < 0) {
            throw new Error(`Block '${blockId}' not found in guide '${cleanId}'.`);
        }

        const currentBlock = existing.blocks[idx];
        const mergedBlock: GuideBlock = {
            ...currentBlock,
            type: patch.type ?? currentBlock.type,
            title: patch.title !== undefined ? patch.title.trim() || undefined : currentBlock.title,
            content:
                patch.content !== undefined ? String(patch.content).trim() : currentBlock.content,
            items:
                patch.items !== undefined
                    ? patch.items.map((i) => String(i).trim()).filter(Boolean)
                    : currentBlock.items,
            mediaId:
                patch.mediaId !== undefined
                    ? patch.mediaId
                        ? normalizeMediaId(patch.mediaId)
                        : undefined
                    : currentBlock.mediaId,
            tutorialId:
                patch.tutorialId !== undefined
                    ? patch.tutorialId.trim() || undefined
                    : currentBlock.tutorialId,
            platforms: patch.platforms !== undefined ? patch.platforms : currentBlock.platforms
        };

        const nextBlocks = [...existing.blocks];
        nextBlocks[idx] = mergedBlock;
        const refs = collectGuideReferences(nextBlocks);
        const nextVersion = (existing.version || 1) + 1;

        const updated: HelpGuideDoc = {
            ...existing,
            blocks: nextBlocks,
            mediaIds: refs.mediaIds,
            tutorialIds: refs.tutorialIds,
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().guides.updateOne({ guideId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            updated,
            `Edited block '${blockId}' in guide '${cleanId}'`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "GUIDE_UPDATED",
            entityType: "guide",
            entityId: cleanId,
            summary: `Edited block '${blockId}' in guide "${updated.title}"`
        });

        if (updated.status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return updated;
    }

    public async deleteBlock(
        actor: { userId: string; name: string },
        guideId: string,
        blockId: string
    ): Promise<HelpGuideDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.guide.edit");

        const cleanId = normalizeGuideId(guideId);
        const existing = await this.getGuide(cleanId);
        if (!existing) {
            throw new Error(`Guide '${cleanId}' not found.`);
        }

        const nextBlocks = existing.blocks.filter((b) => b.blockId !== blockId);
        if (nextBlocks.length === existing.blocks.length) {
            throw new Error(`Block '${blockId}' not found in guide '${cleanId}'.`);
        }

        const refs = collectGuideReferences(nextBlocks);
        const nextVersion = (existing.version || 1) + 1;

        const updated: HelpGuideDoc = {
            ...existing,
            blocks: nextBlocks,
            mediaIds: refs.mediaIds,
            tutorialIds: refs.tutorialIds,
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().guides.updateOne({ guideId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            updated,
            `Deleted block '${blockId}' from guide '${cleanId}'`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "GUIDE_UPDATED",
            entityType: "guide",
            entityId: cleanId,
            summary: `Removed block '${blockId}' from guide "${updated.title}"`
        });

        if (updated.status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return updated;
    }

    public async moveBlock(
        actor: { userId: string; name: string },
        guideId: string,
        blockId: string,
        direction: "up" | "down"
    ): Promise<HelpGuideDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.guide.edit");

        const cleanId = normalizeGuideId(guideId);
        const existing = await this.getGuide(cleanId);
        if (!existing) {
            throw new Error(`Guide '${cleanId}' not found.`);
        }

        const idx = existing.blocks.findIndex((b) => b.blockId === blockId);
        if (idx < 0) {
            throw new Error(`Block '${blockId}' not found.`);
        }

        const targetIdx = direction === "up" ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= existing.blocks.length) {
            return existing;
        }

        const nextBlocks = [...existing.blocks];
        const [moved] = nextBlocks.splice(idx, 1);
        nextBlocks.splice(targetIdx, 0, moved);

        const nextVersion = (existing.version || 1) + 1;
        const updated: HelpGuideDoc = {
            ...existing,
            blocks: nextBlocks,
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().guides.updateOne({ guideId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            updated,
            `Reordered block '${blockId}' (${direction}) in guide '${cleanId}'`,
            actor.userId
        );

        if (updated.status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return updated;
    }

    public async validateGuideData(guide: HelpGuideDoc): Promise<GuideValidationResult> {
        const errors: string[] = [];
        if (!guide.title?.trim()) errors.push("Guide title is missing.");
        if (!guide.intro?.trim()) errors.push("Guide short introduction is missing.");

        if (guide.relatedCommandKey) {
            const cmd = await CommandService.getCommand(guide.relatedCommandKey);
            if (!cmd || cmd.status === "ARCHIVED") {
                errors.push(`Referenced command '${guide.relatedCommandKey}' does not exist or is archived.`);
            }
        }

        for (const mediaId of guide.mediaIds || []) {
            const media = await MediaService.getMedia(mediaId);
            if (!media) {
                errors.push(`Referenced media asset '${mediaId}' does not exist in Media Library.`);
            }
        }

        for (const tutId of guide.tutorialIds || []) {
            const tut = await getHelpCollections().tutorials.findOne({
                tutorialId: tutId,
                status: { $ne: "ARCHIVED" }
            });
            if (!tut) {
                errors.push(`Referenced tutorial '${tutId}' does not exist or is archived.`);
            }
        }

        return {
            valid: errors.length === 0,
            errors
        };
    }

    public async publishGuide(
        actor: { userId: string; name: string },
        guideId: string
    ): Promise<HelpGuideDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.publish");

        const cleanId = normalizeGuideId(guideId);
        const existing = await this.getGuide(cleanId);
        if (!existing) {
            throw new Error(`Guide '${cleanId}' not found.`);
        }

        const validation = await this.validateGuideData(existing);
        if (!validation.valid) {
            throw new Error(`Cannot publish guide: ${validation.errors.join("; ")}`);
        }

        const nextVersion = (existing.version || 1) + 1;
        const published: HelpGuideDoc = {
            ...existing,
            status: "PUBLISHED",
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = published;
        await getHelpCollections().guides.updateOne({ guideId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            published,
            `Published guide '${cleanId}' (v${nextVersion})`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "GUIDE_PUBLISHED",
            entityType: "guide",
            entityId: cleanId,
            summary: `Published guide "${published.title}" (${cleanId}) v${nextVersion}`
        });

        await HelpCache.bumpPublishedVersion();
        return published;
    }

    /**
     * Renders a guide for a specific platform ("bot" | "userbot" | "web"),
     * automatically omitting platform-restricted blocks that do not target the current platform.
     */
    public renderGuideForPlatform(guide: HelpGuideDoc, platform: HelpPlatform): string {
        const lines: string[] = [
            `📖 **${guide.title}**`,
            `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
            guide.intro
        ];

        const visibleBlocks = (guide.blocks || []).filter((block) => {
            if (!block.platforms || block.platforms.length === 0) return true;
            return block.platforms.includes(platform);
        });

        for (const block of visibleBlocks) {
            lines.push("");
            const meta = GUIDE_BLOCK_TYPES.find((m) => m.type === block.type);
            const heading = block.title || meta?.label || block.type.toUpperCase();
            const icon = meta?.icon || "•";

            if (block.type === "syntax" || block.type === "code") {
                lines.push(`${icon} **${heading}:**\n\`\`\`\n${block.content}\n\`\`\``);
            } else if (block.type === "steps" && block.items && block.items.length > 0) {
                const numbered = block.items.map((item, i) => `${i + 1}. ${item}`).join("\n");
                lines.push(`${icon} **${heading}:**\n${numbered}`);
            } else if (block.type === "bullets" && block.items && block.items.length > 0) {
                const bulleted = block.items.map((item) => `• ${item}`).join("\n");
                lines.push(`${icon} **${heading}:**\n${bulleted}`);
            } else if (block.type === "warning") {
                lines.push(`⚠️ **${heading}:** ${block.content}`);
            } else if (block.type === "note") {
                lines.push(`💡 **${heading}:** ${block.content}`);
            } else if (block.type === "image" || block.type === "video") {
                lines.push(
                    `${icon} **${heading}** (Asset: \`${block.mediaId || "attached"}\`)${block.content ? `\n${block.content}` : ""}`
                );
            } else if (block.type === "tutorial_ref") {
                lines.push(
                    `🎓 **Interactive Tutorial:** \`${block.tutorialId || block.content}\`${block.content ? ` — ${block.content}` : ""}`
                );
            } else {
                lines.push(`${icon} **${heading}:**\n${block.content}`);
            }
        }

        return lines.join("\n");
    }
}

export const GuideService = new GuideEditorService();
