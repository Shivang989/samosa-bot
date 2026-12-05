import { HelpAudit } from "../audit/help-audit";
import { HelpCache } from "../cache/help-cache";
import { HelpPermissions } from "../permissions/help-permissions";
import { getHelpCollections } from "../shared/collections";
import { DocStatus, HelpCategoryDoc, PlatformVisibility } from "../shared/types";

export interface CategoryInput {
    categoryId: string;
    name: string;
    description?: string;
    icon?: string;
    order?: number;
    visibility?: PlatformVisibility;
    status?: DocStatus;
    multilingualNames?: Record<string, string>;
}

export interface CategoryReferenceSummary {
    categoryId: string;
    commandCount: number;
    guideCount: number;
}

export function normalizeCategoryId(raw: string): string {
    return String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "");
}

export class CategoryManagerService {
    public async ensureDefaultGeneralCategory(actorId = "system"): Promise<HelpCategoryDoc> {
        const existing = await this.getCategory("general");
        if (existing) return existing;

        const now = new Date();
        const doc: HelpCategoryDoc = {
            categoryId: "general",
            name: "General Commands",
            description: "Core Samosa commands and everyday utilities",
            icon: "📁",
            order: 1,
            visibility: { bot: true, userbot: true, web: true },
            status: "PUBLISHED",
            createdBy: actorId,
            updatedBy: actorId,
            createdAt: now,
            updatedAt: now
        };
        await getHelpCollections().categories.updateOne(
            { categoryId: "general" },
            { $setOnInsert: doc },
            { upsert: true }
        );
        return doc;
    }

    public async getCategory(categoryId: string): Promise<HelpCategoryDoc | null> {
        const cleanId = normalizeCategoryId(categoryId);
        if (!cleanId) return null;
        return getHelpCollections().categories.findOne({ categoryId: cleanId });
    }

    public async listCategories(options?: {
        includeArchived?: boolean;
        includeDrafts?: boolean;
    }): Promise<HelpCategoryDoc[]> {
        const filter: Record<string, unknown> = {};
        if (!options?.includeArchived && !options?.includeDrafts) {
            filter.status = "PUBLISHED";
        } else if (!options?.includeArchived) {
            filter.status = { $ne: "ARCHIVED" };
        }

        return getHelpCollections()
            .categories.find(filter)
            .sort({ order: 1, name: 1 })
            .toArray();
    }

    public async createCategory(
        actor: { userId: string; name: string },
        input: CategoryInput
    ): Promise<HelpCategoryDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.category.manage");

        const categoryId = normalizeCategoryId(input.categoryId);
        if (!categoryId || categoryId.length < 2) {
            throw new Error("Category ID must be at least 2 alphanumeric characters.");
        }
        const name = String(input.name || "").trim();
        if (!name) {
            throw new Error("Category name is required.");
        }

        const existing = await this.getCategory(categoryId);
        if (existing) {
            throw new Error(`Category '${categoryId}' already exists.`);
        }

        const now = new Date();
        const doc: HelpCategoryDoc = {
            categoryId,
            name,
            description: String(input.description || "").trim() || `${name} documentation`,
            icon: String(input.icon || "🗂️").trim() || "🗂️",
            order: typeof input.order === "number" && Number.isFinite(input.order) ? Math.floor(input.order) : 10,
            visibility: input.visibility || { bot: true, userbot: true, web: true },
            status: input.status || "PUBLISHED",
            createdBy: actor.userId,
            updatedBy: actor.userId,
            createdAt: now,
            updatedAt: now
        };

        await getHelpCollections().categories.insertOne(doc);

        if (input.multilingualNames) {
            for (const [langCode, localizedName] of Object.entries(input.multilingualNames)) {
                const cleanLang = langCode.toLowerCase().trim();
                const cleanLocName = String(localizedName || "").trim();
                if (!cleanLang || cleanLang === "en" || !cleanLocName) continue;
                await this.setCategoryTranslation(actor, categoryId, cleanLang, cleanLocName);
            }
        }

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "CATEGORY_CREATED",
            entityType: "category",
            entityId: categoryId,
            summary: `Created category "${name}" (${categoryId})`
        });

        if (doc.status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return doc;
    }

    public async updateCategory(
        actor: { userId: string; name: string },
        categoryId: string,
        patch: Partial<Omit<CategoryInput, "categoryId">>
    ): Promise<HelpCategoryDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.category.manage");

        const cleanId = normalizeCategoryId(categoryId);
        const existing = await this.getCategory(cleanId);
        if (!existing) {
            throw new Error(`Category '${cleanId}' not found.`);
        }

        const updates: Partial<HelpCategoryDoc> = {
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        if (patch.name !== undefined) {
            const trimmed = String(patch.name).trim();
            if (!trimmed) throw new Error("Category name cannot be empty.");
            updates.name = trimmed;
        }
        if (patch.description !== undefined) {
            updates.description = String(patch.description).trim();
        }
        if (patch.icon !== undefined) {
            updates.icon = String(patch.icon).trim() || "🗂️";
        }
        if (patch.order !== undefined && Number.isFinite(patch.order)) {
            updates.order = Math.floor(patch.order);
        }
        if (patch.visibility !== undefined) {
            updates.visibility = patch.visibility;
        }
        if (patch.status !== undefined) {
            updates.status = patch.status;
        }

        await getHelpCollections().categories.updateOne(
            { categoryId: cleanId },
            { $set: updates }
        );

        if (patch.multilingualNames) {
            for (const [langCode, localizedName] of Object.entries(patch.multilingualNames)) {
                const cleanLang = langCode.toLowerCase().trim();
                const cleanLocName = String(localizedName || "").trim();
                if (!cleanLang || cleanLang === "en" || !cleanLocName) continue;
                await this.setCategoryTranslation(actor, cleanId, cleanLang, cleanLocName);
            }
        }

        const updated = (await this.getCategory(cleanId))!;

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "CATEGORY_UPDATED",
            entityType: "category",
            entityId: cleanId,
            summary: `Updated category "${updated.name}" (${cleanId})`
        });

        await HelpCache.bumpPublishedVersion();
        return updated;
    }

    public async setCategoryTranslation(
        actor: { userId: string; name: string },
        categoryId: string,
        languageCode: string,
        translatedName: string,
        translatedDescription?: string
    ): Promise<void> {
        await HelpPermissions.requirePermission(actor.userId, "help.category.manage");
        const cleanId = normalizeCategoryId(categoryId);
        const cleanLang = String(languageCode || "").toLowerCase().trim();
        if (!cleanId || !cleanLang) {
            throw new Error("Category ID and language code are required.");
        }

        const fields: Record<string, string> = { name: translatedName.trim() };
        if (translatedDescription !== undefined) {
            fields.description = translatedDescription.trim();
        }

        await getHelpCollections().translations.updateOne(
            { entityType: "category", entityId: cleanId, languageCode: cleanLang },
            {
                $set: {
                    entityType: "category",
                    entityId: cleanId,
                    languageCode: cleanLang,
                    fields,
                    complete: Boolean(fields.name),
                    updatedBy: actor.userId,
                    updatedAt: new Date()
                }
            },
            { upsert: true }
        );

        await HelpCache.bumpPublishedVersion();
    }

    public async getCategoryReferences(categoryId: string): Promise<CategoryReferenceSummary> {
        const cleanId = normalizeCategoryId(categoryId);
        const cols = getHelpCollections();

        const commandsInCat = await cols.commands
            .find({ categoryId: cleanId, status: { $ne: "ARCHIVED" } })
            .toArray();
        const cmdKeys = commandsInCat.map((c) => c.commandKey);

        const guideCount =
            cmdKeys.length > 0
                ? await cols.guides.countDocuments({
                      relatedCommandKey: { $in: cmdKeys },
                      status: { $ne: "ARCHIVED" }
                  })
                : 0;

        return {
            categoryId: cleanId,
            commandCount: commandsInCat.length,
            guideCount
        };
    }

    public async deleteOrArchiveCategory(
        actor: { userId: string; name: string },
        categoryId: string,
        options?: { reassignToCategoryId?: string }
    ): Promise<{
        archived: boolean;
        reassignedCommands: number;
        blockedByReferences?: CategoryReferenceSummary;
    }> {
        await HelpPermissions.requirePermission(actor.userId, "help.category.manage");

        const cleanId = normalizeCategoryId(categoryId);
        const existing = await this.getCategory(cleanId);
        if (!existing) {
            throw new Error(`Category '${cleanId}' not found.`);
        }

        const refs = await this.getCategoryReferences(cleanId);
        let reassignedCommands = 0;

        if (refs.commandCount > 0 || refs.guideCount > 0) {
            const targetId = options?.reassignToCategoryId
                ? normalizeCategoryId(options.reassignToCategoryId)
                : "";
            if (!targetId) {
                return {
                    archived: false,
                    reassignedCommands: 0,
                    blockedByReferences: refs
                };
            }
            if (targetId === cleanId) {
                throw new Error("Target reassignment category must differ from the category being deleted.");
            }
            const targetCat = await this.getCategory(targetId);
            if (!targetCat || targetCat.status === "ARCHIVED") {
                throw new Error(`Target category '${targetId}' does not exist or is archived.`);
            }

            const updateRes = await getHelpCollections().commands.updateMany(
                { categoryId: cleanId, status: { $ne: "ARCHIVED" } },
                {
                    $set: {
                        categoryId: targetId,
                        updatedBy: actor.userId,
                        updatedAt: new Date()
                    }
                }
            );
            reassignedCommands = updateRes.modifiedCount || refs.commandCount;
        }

        await getHelpCollections().categories.updateOne(
            { categoryId: cleanId },
            {
                $set: {
                    status: "ARCHIVED",
                    visibility: { bot: false, userbot: false, web: false },
                    updatedBy: actor.userId,
                    updatedAt: new Date()
                }
            }
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "CATEGORY_ARCHIVED",
            entityType: "category",
            entityId: cleanId,
            summary:
                reassignedCommands > 0
                    ? `Archived category "${existing.name}" and reassigned ${reassignedCommands} command(s)`
                    : `Archived category "${existing.name}" (${cleanId})`
        });

        await HelpCache.bumpPublishedVersion();

        return {
            archived: true,
            reassignedCommands
        };
    }
}

export const CategoryService = new CategoryManagerService();
