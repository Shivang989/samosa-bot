import crypto from "crypto";
import { HelpAudit } from "../audit/help-audit";
import { HelpCache } from "../cache/help-cache";
import { HelpPermissions } from "../permissions/help-permissions";
import { getHelpCollections } from "../shared/collections";
import {
    HelpRevisionDoc,
    PlatformVisibility,
    RevisionEntityType
} from "../shared/types";

function getEntityCollectionInfo(entityType: RevisionEntityType): {
    collection: any;
    keyField: string;
} {
    const cols = getHelpCollections();
    switch (entityType) {
        case "command":
            return { collection: cols.commands, keyField: "commandKey" };
        case "category":
            return { collection: cols.categories, keyField: "categoryId" };
        case "guide":
            return { collection: cols.guides, keyField: "guideId" };
        case "tutorial":
            return { collection: cols.tutorials, keyField: "tutorialId" };
    }
}

export class RevisionHistoryService {
    public async listRevisions(options?: {
        entityType?: RevisionEntityType;
        entityId?: string;
        page?: number;
        pageSize?: number;
    }): Promise<{ items: HelpRevisionDoc[]; total: number }> {
        const page = Math.max(0, Math.floor(options?.page || 0));
        const pageSize = Math.max(1, Math.min(30, Math.floor(options?.pageSize || 8)));
        const filter: Record<string, unknown> = {};

        if (options?.entityType) {
            filter.entityType = options.entityType;
        }
        if (options?.entityId) {
            filter.entityId = options.entityId.trim().toLowerCase();
        }

        const col = getHelpCollections().revisions;
        const [total, items] = await Promise.all([
            col.countDocuments(filter),
            col
                .find(filter)
                .sort({ createdAt: -1, version: -1 })
                .skip(page * pageSize)
                .limit(pageSize)
                .toArray()
        ]);

        return { items, total };
    }

    public async getRevision(revisionId: string): Promise<HelpRevisionDoc | null> {
        const cleanId = String(revisionId || "").trim();
        if (!cleanId) return null;
        return getHelpCollections().revisions.findOne({ revisionId: cleanId });
    }

    public async restoreRevision(
        actor: { userId: string; name: string },
        revisionId: string
    ): Promise<{
        newRevision: HelpRevisionDoc;
        restoredEntity: Record<string, unknown>;
    }> {
        await HelpPermissions.requirePermission(actor.userId, "help.revision.restore");

        const targetRev = await this.getRevision(revisionId);
        if (!targetRev) {
            throw new Error(`Revision '${revisionId}' not found.`);
        }

        const { collection, keyField } = getEntityCollectionInfo(targetRev.entityType);
        const currentDoc = await collection.findOne({ [keyField]: targetRev.entityId });

        const existingRevs = await getHelpCollections()
            .revisions.find({
                entityType: targetRev.entityType,
                entityId: targetRev.entityId
            })
            .toArray();

        const maxRevVersion = existingRevs.reduce(
            (max, r) => Math.max(max, Number(r.version || 0)),
            0
        );
        const currentDocVersion = Number(currentDoc?.version || 0);
        const nextVersion = Math.max(maxRevVersion, currentDocVersion) + 1;

        const { _id, ...snapshotCopy } = targetRev.snapshot as Record<string, any>;
        const now = new Date();

        const restoredEntity: Record<string, unknown> = {
            ...snapshotCopy,
            [keyField]: targetRev.entityId,
            updatedBy: actor.userId,
            updatedAt: now
        };

        if (currentDoc?.createdBy && !restoredEntity.createdBy) {
            restoredEntity.createdBy = currentDoc.createdBy;
        }
        if (currentDoc?.createdAt && !restoredEntity.createdAt) {
            restoredEntity.createdAt = currentDoc.createdAt;
        }
        if (targetRev.entityType !== "category") {
            restoredEntity.version = nextVersion;
        }

        await collection.updateOne(
            { [keyField]: targetRev.entityId },
            { $set: restoredEntity },
            { upsert: true }
        );

        const newRevision: HelpRevisionDoc = {
            revisionId: crypto.randomUUID(),
            entityType: targetRev.entityType,
            entityId: targetRev.entityId,
            version: nextVersion,
            snapshot: { ...restoredEntity },
            changeDescription: `Restored ${targetRev.entityType} '${targetRev.entityId}' from v${targetRev.version} as v${nextVersion}`,
            updatedBy: actor.userId,
            createdAt: now
        };

        await getHelpCollections().revisions.insertOne(newRevision);

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "REVISION_RESTORED",
            entityType: targetRev.entityType,
            entityId: targetRev.entityId,
            summary: `Restored ${targetRev.entityType} '${targetRev.entityId}' from v${targetRev.version} to v${nextVersion}`
        });

        await HelpCache.bumpPublishedVersion();

        return {
            newRevision,
            restoredEntity
        };
    }

    public async setEntityPlatformVisibility(
        actor: { userId: string; name: string },
        entityType: RevisionEntityType,
        entityId: string,
        visibility: PlatformVisibility
    ): Promise<Record<string, unknown>> {
        await HelpPermissions.requirePermission(actor.userId, "help.publish");

        const cleanId = String(entityId || "").trim().toLowerCase();
        const { collection, keyField } = getEntityCollectionInfo(entityType);
        const existing = await collection.findOne({ [keyField]: cleanId });
        if (!existing) {
            throw new Error(`${entityType} '${cleanId}' not found.`);
        }

        const nextVisibility: PlatformVisibility = {
            bot: Boolean(visibility.bot),
            userbot: Boolean(visibility.userbot),
            web: Boolean(visibility.web)
        };

        const now = new Date();
        const nextVersion =
            entityType !== "category" ? Number(existing.version || 1) + 1 : undefined;

        const patch: Record<string, unknown> = {
            visibility: nextVisibility,
            updatedBy: actor.userId,
            updatedAt: now
        };
        if (nextVersion !== undefined) {
            patch.version = nextVersion;
        }

        await collection.updateOne({ [keyField]: cleanId }, { $set: patch });

        const updatedDoc = { ...existing, ...patch };
        const { _id, ...cleanSnapshot } = updatedDoc;

        await getHelpCollections().revisions.insertOne({
            revisionId: crypto.randomUUID(),
            entityType,
            entityId: cleanId,
            version: nextVersion ?? 1,
            snapshot: cleanSnapshot,
            changeDescription: `Updated platform visibility for ${entityType} '${cleanId}' (bot=${nextVisibility.bot}, userbot=${nextVisibility.userbot}, web=${nextVisibility.web})`,
            updatedBy: actor.userId,
            createdAt: now
        });

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "VISIBILITY_UPDATED",
            entityType,
            entityId: cleanId,
            summary: `Set ${entityType} '${cleanId}' visibility: Bot=${nextVisibility.bot ? "ON" : "OFF"}, Userbot=${nextVisibility.userbot ? "ON" : "OFF"}, Web=${nextVisibility.web ? "ON" : "OFF"}`
        });

        await HelpCache.bumpPublishedVersion();
        return cleanSnapshot;
    }

    public async publishAllReadyDrafts(actor: {
        userId: string;
        name: string;
    }): Promise<{
        publishedCount: number;
        skipped: Array<{ entityType: RevisionEntityType; entityId: string; reason: string }>;
    }> {
        await HelpPermissions.requirePermission(actor.userId, "help.publish");

        const cols = getHelpCollections();
        const { GuideService } = await import("../guides/guide-service");
        const { TutorialService } = await import("../tutorials/tutorial-service");

        let publishedCount = 0;
        const skipped: Array<{
            entityType: RevisionEntityType;
            entityId: string;
            reason: string;
        }> = [];
        const now = new Date();

        // 1. Draft Categories
        const draftCats = await cols.categories.find({ status: "DRAFT" }).toArray();
        for (const cat of draftCats) {
            await cols.categories.updateOne(
                { categoryId: cat.categoryId },
                { $set: { status: "PUBLISHED", updatedBy: actor.userId, updatedAt: now } }
            );
            publishedCount += 1;
        }

        // 2. Draft Commands
        const draftCmds = await cols.commands.find({ status: "DRAFT" }).toArray();
        for (const cmd of draftCmds) {
            const nextVersion = Number(cmd.version || 1) + 1;
            await cols.commands.updateOne(
                { commandKey: cmd.commandKey },
                {
                    $set: {
                        status: "PUBLISHED",
                        version: nextVersion,
                        updatedBy: actor.userId,
                        updatedAt: now
                    }
                }
            );
            publishedCount += 1;
        }

        // 3. Draft Guides (validated)
        const draftGuides = await cols.guides.find({ status: "DRAFT" }).toArray();
        for (const guide of draftGuides) {
            const check = await GuideService.validateGuideData(guide);
            if (!check.valid) {
                skipped.push({
                    entityType: "guide",
                    entityId: guide.guideId,
                    reason: check.errors.join("; ")
                });
                continue;
            }
            const nextVersion = Number(guide.version || 1) + 1;
            await cols.guides.updateOne(
                { guideId: guide.guideId },
                {
                    $set: {
                        status: "PUBLISHED",
                        version: nextVersion,
                        updatedBy: actor.userId,
                        updatedAt: now
                    }
                }
            );
            publishedCount += 1;
        }

        // 4. Draft Tutorials (validated)
        const draftTutorials = await cols.tutorials.find({ status: "DRAFT" }).toArray();
        for (const tut of draftTutorials) {
            const check = await TutorialService.validateTutorialData(tut);
            if (!check.valid) {
                skipped.push({
                    entityType: "tutorial",
                    entityId: tut.tutorialId,
                    reason: check.errors.join("; ")
                });
                continue;
            }
            const nextVersion = Number(tut.version || 1) + 1;
            await cols.tutorials.updateOne(
                { tutorialId: tut.tutorialId },
                {
                    $set: {
                        status: "PUBLISHED",
                        version: nextVersion,
                        updatedBy: actor.userId,
                        updatedAt: now
                    }
                }
            );
            publishedCount += 1;
        }

        if (publishedCount > 0) {
            await HelpAudit.record({
                actorId: actor.userId,
                actorName: actor.name,
                action: "BULK_PUBLISHED",
                entityType: "system",
                entityId: "help_center",
                summary: `Published ${publishedCount} staged draft item(s) (${skipped.length} skipped)`
            });
            await HelpCache.bumpPublishedVersion();
        }

        return { publishedCount, skipped };
    }
}

export const RevisionService = new RevisionHistoryService();
