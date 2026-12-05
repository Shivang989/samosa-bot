import crypto from "crypto";
import { HelpAudit } from "../audit/help-audit";
import { HelpCache } from "../cache/help-cache";
import { CategoryService, normalizeCategoryId } from "../categories/category-service";
import { HelpPermissions } from "../permissions/help-permissions";
import { getHelpCollections } from "../shared/collections";
import {
    DocStatus,
    HelpCommandDoc,
    HelpTargetAudience,
    PlatformCommandVariant,
    PlatformVisibility
} from "../shared/types";
import { inspectCommandRuntimeAvailability, RuntimeAvailabilityReport } from "./runtime-inspector";

export interface CreateCommandInput {
    commandKey: string;
    commandName: string;
    shortDescription: string;
    categoryId?: string;
    targetAudience?: HelpTargetAudience;
    syntax: string;
    alternativeSyntax?: string[];
    aliases?: string[];
    requiredPermissions?: string;
    platformVariants?: {
        bot?: PlatformCommandVariant;
        userbot?: PlatformCommandVariant;
    };
    relatedGuideId?: string;
    relatedTutorialId?: string;
    tags?: string[];
    visibility?: PlatformVisibility;
    status?: DocStatus;
}

export interface CommandReferenceCheck {
    commandKey: string;
    guides: string[];
    tutorials: string[];
    totalReferences: number;
}

export interface CommandInspectionResult {
    command: HelpCommandDoc;
    runtime: RuntimeAvailabilityReport;
}

export function normalizeCommandKey(raw: string): string {
    return String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/^[/.#]+/, "")
        .replace(/[^a-z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "");
}

function normalizeStringList(items?: string[]): string[] {
    if (!Array.isArray(items)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of items) {
        const clean = String(item || "").trim();
        if (!clean) continue;
        const lower = clean.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            out.push(clean);
        }
    }
    return out;
}

function normalizeAliases(items?: string[]): string[] {
    if (!Array.isArray(items)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of items) {
        const clean = String(item || "")
            .toLowerCase()
            .trim()
            .replace(/^[/.#]+/, "");
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            out.push(clean);
        }
    }
    return out;
}

function defaultVisibilityForAudience(audience: HelpTargetAudience): PlatformVisibility {
    if (audience === "bot") {
        return { bot: true, userbot: false, web: true };
    }
    if (audience === "userbot") {
        return { bot: false, userbot: true, web: true };
    }
    return { bot: true, userbot: true, web: true };
}

export class CommandManagerService {
    public async getCommand(commandKey: string): Promise<HelpCommandDoc | null> {
        const cleanKey = normalizeCommandKey(commandKey);
        if (!cleanKey) return null;
        return getHelpCollections().commands.findOne({ commandKey: cleanKey });
    }

    public async inspectCommand(commandKey: string): Promise<CommandInspectionResult | null> {
        const cmd = await this.getCommand(commandKey);
        if (!cmd) return null;
        return {
            command: cmd,
            runtime: inspectCommandRuntimeAvailability(cmd.commandKey, cmd.targetAudience)
        };
    }

    private async assertNoKeyOrAliasConflicts(
        commandKey: string,
        aliases: string[],
        excludeCommandKey?: string
    ): Promise<void> {
        const allOtherCommands = await getHelpCollections()
            .commands.find({
                status: { $ne: "ARCHIVED" },
                ...(excludeCommandKey ? { commandKey: { $ne: excludeCommandKey } } : {})
            })
            .toArray();

        const candidateTokens = new Set<string>([commandKey, ...aliases]);

        for (const other of allOtherCommands) {
            if (other.commandKey === commandKey) {
                throw new Error(`Command key '${commandKey}' is already registered.`);
            }
            const otherTokens = new Set<string>([
                other.commandKey,
                ...(other.aliases || []),
                ...(other.platformVariants?.bot?.aliases || []),
                ...(other.platformVariants?.userbot?.aliases || [])
            ]);

            for (const token of candidateTokens) {
                if (otherTokens.has(token)) {
                    throw new Error(
                        `Alias or command key '${token}' conflicts with existing command '${other.commandKey}'.`
                    );
                }
            }
        }
    }

    private async recordRevision(
        entityId: string,
        version: number,
        snapshot: HelpCommandDoc,
        changeDescription: string,
        updatedBy: string
    ): Promise<void> {
        const { _id, ...cleanSnapshot } = snapshot;
        await getHelpCollections().revisions.insertOne({
            revisionId: crypto.randomUUID(),
            entityType: "command",
            entityId,
            version,
            snapshot: cleanSnapshot as unknown as Record<string, unknown>,
            changeDescription,
            updatedBy,
            createdAt: new Date()
        });
    }

    public async createCommand(
        actor: { userId: string; name: string },
        input: CreateCommandInput
    ): Promise<HelpCommandDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.command.create");

        const commandKey = normalizeCommandKey(input.commandKey);
        if (!commandKey || commandKey.length < 2) {
            throw new Error("Command key must contain at least 2 alphanumeric characters.");
        }

        const commandName = String(input.commandName || "").trim();
        if (!commandName) {
            throw new Error("Command name is required.");
        }

        const shortDescription = String(input.shortDescription || "").trim();
        if (!shortDescription) {
            throw new Error("Short description is required.");
        }

        const syntax = String(input.syntax || "").trim();
        if (!syntax) {
            throw new Error("Primary command syntax is required.");
        }

        const targetAudience: HelpTargetAudience = input.targetAudience || "both";
        const categoryId = normalizeCategoryId(input.categoryId || "general") || "general";
        if (categoryId === "general") {
            await CategoryService.ensureDefaultGeneralCategory(actor.userId);
        } else {
            const cat = await CategoryService.getCategory(categoryId);
            if (!cat) {
                throw new Error(`Category '${categoryId}' does not exist.`);
            }
        }

        const aliases = normalizeAliases(input.aliases);
        const botAliases = normalizeAliases(input.platformVariants?.bot?.aliases);
        const userbotAliases = normalizeAliases(input.platformVariants?.userbot?.aliases);
        const allAliases = Array.from(new Set([...aliases, ...botAliases, ...userbotAliases]));

        await this.assertNoKeyOrAliasConflicts(commandKey, allAliases);

        const now = new Date();
        const status: DocStatus = input.status === "PUBLISHED" ? "PUBLISHED" : "DRAFT";
        const visibility = input.visibility || defaultVisibilityForAudience(targetAudience);

        const doc: HelpCommandDoc = {
            commandKey,
            commandName,
            shortDescription,
            categoryId,
            targetAudience,
            syntax,
            alternativeSyntax: normalizeStringList(input.alternativeSyntax),
            aliases,
            requiredPermissions: String(input.requiredPermissions || "USER").trim() || "USER",
            platformVariants: {
                ...(input.platformVariants?.bot
                    ? {
                          bot: {
                              syntax: String(input.platformVariants.bot.syntax || syntax).trim(),
                              alternativeSyntax: normalizeStringList(
                                  input.platformVariants.bot.alternativeSyntax
                              ),
                              aliases: botAliases,
                              usageInstructions: input.platformVariants.bot.usageInstructions?.trim(),
                              permissionNote: input.platformVariants.bot.permissionNote?.trim()
                          }
                      }
                    : {}),
                ...(input.platformVariants?.userbot
                    ? {
                          userbot: {
                              syntax: String(input.platformVariants.userbot.syntax || syntax).trim(),
                              alternativeSyntax: normalizeStringList(
                                  input.platformVariants.userbot.alternativeSyntax
                              ),
                              aliases: userbotAliases,
                              usageInstructions: input.platformVariants.userbot.usageInstructions?.trim(),
                              permissionNote: input.platformVariants.userbot.permissionNote?.trim()
                          }
                      }
                    : {})
            },
            relatedGuideId: input.relatedGuideId?.trim() || undefined,
            relatedTutorialId: input.relatedTutorialId?.trim() || undefined,
            tags: normalizeStringList(input.tags).map((t) => t.toLowerCase()),
            visibility,
            status,
            version: 1,
            createdBy: actor.userId,
            updatedBy: actor.userId,
            createdAt: now,
            updatedAt: now
        };

        await getHelpCollections().commands.insertOne(doc);
        await this.recordRevision(commandKey, 1, doc, `Created command '${commandKey}' (${status})`, actor.userId);

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "COMMAND_ADDED",
            entityType: "command",
            entityId: commandKey,
            summary: `Added command documentation "${commandName}" (${commandKey}) [${status}]`
        });

        if (status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return doc;
    }

    public async updateCommand(
        actor: { userId: string; name: string },
        commandKey: string,
        patch: Partial<Omit<CreateCommandInput, "commandKey">>
    ): Promise<HelpCommandDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.command.edit");

        const cleanKey = normalizeCommandKey(commandKey);
        const existing = await this.getCommand(cleanKey);
        if (!existing) {
            throw new Error(`Command '${cleanKey}' not found.`);
        }

        const nextAliases =
            patch.aliases !== undefined ? normalizeAliases(patch.aliases) : existing.aliases;
        const botAliases = normalizeAliases(
            patch.platformVariants?.bot?.aliases ?? existing.platformVariants?.bot?.aliases
        );
        const userbotAliases = normalizeAliases(
            patch.platformVariants?.userbot?.aliases ?? existing.platformVariants?.userbot?.aliases
        );
        const allAliases = Array.from(new Set([...nextAliases, ...botAliases, ...userbotAliases]));

        await this.assertNoKeyOrAliasConflicts(cleanKey, allAliases, cleanKey);

        if (patch.categoryId !== undefined) {
            const catId = normalizeCategoryId(patch.categoryId);
            if (catId === "general") {
                await CategoryService.ensureDefaultGeneralCategory(actor.userId);
            } else {
                const cat = await CategoryService.getCategory(catId);
                if (!cat) throw new Error(`Category '${catId}' does not exist.`);
            }
        }

        const nextVersion = (existing.version || 1) + 1;
        const updated: HelpCommandDoc = {
            ...existing,
            commandName:
                patch.commandName !== undefined
                    ? String(patch.commandName).trim() || existing.commandName
                    : existing.commandName,
            shortDescription:
                patch.shortDescription !== undefined
                    ? String(patch.shortDescription).trim() || existing.shortDescription
                    : existing.shortDescription,
            categoryId:
                patch.categoryId !== undefined
                    ? normalizeCategoryId(patch.categoryId) || existing.categoryId
                    : existing.categoryId,
            targetAudience: patch.targetAudience ?? existing.targetAudience,
            syntax:
                patch.syntax !== undefined
                    ? String(patch.syntax).trim() || existing.syntax
                    : existing.syntax,
            alternativeSyntax:
                patch.alternativeSyntax !== undefined
                    ? normalizeStringList(patch.alternativeSyntax)
                    : existing.alternativeSyntax,
            aliases: nextAliases,
            requiredPermissions:
                patch.requiredPermissions !== undefined
                    ? String(patch.requiredPermissions).trim() || existing.requiredPermissions
                    : existing.requiredPermissions,
            platformVariants:
                patch.platformVariants !== undefined
                    ? { ...existing.platformVariants, ...patch.platformVariants }
                    : existing.platformVariants,
            relatedGuideId:
                patch.relatedGuideId !== undefined
                    ? patch.relatedGuideId.trim() || undefined
                    : existing.relatedGuideId,
            relatedTutorialId:
                patch.relatedTutorialId !== undefined
                    ? patch.relatedTutorialId.trim() || undefined
                    : existing.relatedTutorialId,
            tags:
                patch.tags !== undefined
                    ? normalizeStringList(patch.tags).map((t) => t.toLowerCase())
                    : existing.tags,
            visibility: patch.visibility ?? existing.visibility,
            status: patch.status ?? existing.status,
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().commands.updateOne(
            { commandKey: cleanKey },
            { $set: setFields }
        );

        await this.recordRevision(
            cleanKey,
            nextVersion,
            updated,
            `Updated command '${cleanKey}' (v${nextVersion})`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "COMMAND_MODIFIED",
            entityType: "command",
            entityId: cleanKey,
            summary: `Updated command "${updated.commandName}" (${cleanKey}) to v${nextVersion}`
        });

        await HelpCache.bumpPublishedVersion();
        return updated;
    }

    public async upsertCommandVariant(
        actor: { userId: string; name: string },
        commandKey: string,
        platform: "bot" | "userbot",
        variant: PlatformCommandVariant
    ): Promise<HelpCommandDoc> {
        const cleanKey = normalizeCommandKey(commandKey);
        const existing = await this.getCommand(cleanKey);
        if (!existing) {
            throw new Error(`Command '${cleanKey}' not found.`);
        }

        const cleanVariant: PlatformCommandVariant = {
            syntax: String(variant.syntax || existing.syntax).trim(),
            alternativeSyntax: normalizeStringList(variant.alternativeSyntax),
            aliases: normalizeAliases(variant.aliases),
            usageInstructions: variant.usageInstructions?.trim() || undefined,
            permissionNote: variant.permissionNote?.trim() || undefined
        };

        return this.updateCommand(actor, cleanKey, {
            platformVariants: {
                ...existing.platformVariants,
                [platform]: cleanVariant
            }
        });
    }

    public async setCommandVisibility(
        actor: { userId: string; name: string },
        commandKey: string,
        visibility: PlatformVisibility
    ): Promise<HelpCommandDoc> {
        return this.updateCommand(actor, commandKey, { visibility });
    }

    public async moveCommand(
        actor: { userId: string; name: string },
        commandKey: string,
        params: { categoryId?: string; visibility?: PlatformVisibility }
    ): Promise<HelpCommandDoc> {
        return this.updateCommand(actor, commandKey, {
            ...(params.categoryId !== undefined ? { categoryId: params.categoryId } : {}),
            ...(params.visibility !== undefined ? { visibility: params.visibility } : {})
        });
    }

    public async checkCommandReferences(commandKey: string): Promise<CommandReferenceCheck> {
        const cleanKey = normalizeCommandKey(commandKey);
        const cols = getHelpCollections();

        const [guides, tutorials] = await Promise.all([
            cols.guides
                .find({ relatedCommandKey: cleanKey, status: { $ne: "ARCHIVED" } })
                .toArray(),
            cols.tutorials
                .find({ relatedCommandKey: cleanKey, status: { $ne: "ARCHIVED" } })
                .toArray()
        ]);

        const guideIds = guides.map((g) => g.guideId);
        const tutorialIds = tutorials.map((t) => t.tutorialId);

        return {
            commandKey: cleanKey,
            guides: guideIds,
            tutorials: tutorialIds,
            totalReferences: guideIds.length + tutorialIds.length
        };
    }

    public async softDeleteCommand(
        actor: { userId: string; name: string },
        commandKey: string
    ): Promise<{ command: HelpCommandDoc; references: CommandReferenceCheck }> {
        await HelpPermissions.requirePermission(actor.userId, "help.command.delete");

        const cleanKey = normalizeCommandKey(commandKey);
        const existing = await this.getCommand(cleanKey);
        if (!existing) {
            throw new Error(`Command '${cleanKey}' not found.`);
        }

        const references = await this.checkCommandReferences(cleanKey);
        const nextVersion = (existing.version || 1) + 1;

        const archived: HelpCommandDoc = {
            ...existing,
            status: "ARCHIVED",
            visibility: { bot: false, userbot: false, web: false },
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = archived;
        await getHelpCollections().commands.updateOne(
            { commandKey: cleanKey },
            { $set: setFields }
        );

        await this.recordRevision(
            cleanKey,
            nextVersion,
            archived,
            `Archived command '${cleanKey}'`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "COMMAND_DELETED",
            entityType: "command",
            entityId: cleanKey,
            summary: `Soft-deleted (archived) command "${existing.commandName}" (${cleanKey})`
        });

        await HelpCache.bumpPublishedVersion();

        return { command: archived, references };
    }

    public async restoreCommand(
        actor: { userId: string; name: string },
        commandKey: string,
        restoreStatus: "DRAFT" | "PUBLISHED" = "DRAFT"
    ): Promise<HelpCommandDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.command.edit");

        const cleanKey = normalizeCommandKey(commandKey);
        const existing = await this.getCommand(cleanKey);
        if (!existing) {
            throw new Error(`Command '${cleanKey}' not found.`);
        }

        const restoredVisibility = defaultVisibilityForAudience(existing.targetAudience);
        const nextVersion = (existing.version || 1) + 1;

        const restored: HelpCommandDoc = {
            ...existing,
            status: restoreStatus,
            visibility: restoredVisibility,
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = restored;
        await getHelpCollections().commands.updateOne(
            { commandKey: cleanKey },
            { $set: setFields }
        );

        await this.recordRevision(
            cleanKey,
            nextVersion,
            restored,
            `Restored command '${cleanKey}' as ${restoreStatus}`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "COMMAND_RESTORED",
            entityType: "command",
            entityId: cleanKey,
            summary: `Restored command "${existing.commandName}" (${cleanKey}) as ${restoreStatus}`
        });

        if (restoreStatus === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return restored;
    }

    public async searchCommands(
        query: string,
        options?: { includeArchived?: boolean; page?: number; pageSize?: number }
    ): Promise<{ items: HelpCommandDoc[]; total: number }> {
        const cleanQuery = String(query || "").trim();
        const page = Math.max(0, options?.page || 0);
        const pageSize = Math.max(1, Math.min(25, options?.pageSize || 6));

        const filter: Record<string, unknown> = {};
        if (!options?.includeArchived) {
            filter.status = { $ne: "ARCHIVED" };
        }

        if (cleanQuery) {
            const escaped = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const rx = new RegExp(escaped, "i");
            filter.$or = [
                { commandKey: rx },
                { commandName: rx },
                { shortDescription: rx },
                { syntax: rx },
                { aliases: rx },
                { tags: rx }
            ];
        }

        const col = getHelpCollections().commands;
        const [total, items] = await Promise.all([
            col.countDocuments(filter),
            col
                .find(filter)
                .sort({ commandKey: 1 })
                .skip(page * pageSize)
                .limit(pageSize)
                .toArray()
        ]);

        return { items, total };
    }
}

export const CommandService = new CommandManagerService();
