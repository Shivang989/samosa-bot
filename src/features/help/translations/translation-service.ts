import { MongoStore } from "../../../data/mongo/client";
import { PostgresStore } from "../../../data/postgres/client";
import { HelpAudit } from "../audit/help-audit";
import { HelpCache } from "../cache/help-cache";
import { HelpPermissions } from "../permissions/help-permissions";
import { getHelpCollections, isHelpDbAvailable } from "../shared/collections";
import { getConfiguredLanguages } from "../shared/stats";
import {
    HelpTranslationDoc,
    SupportedLanguageConfig,
    TranslationEntityType
} from "../shared/types";

const LANGUAGES_CONFIG_KEY = "help_supported_languages";

const DEFAULT_ENGLISH: SupportedLanguageConfig = {
    code: "en",
    name: "English",
    nativeName: "English",
    enabled: true,
    isDefault: true
};

export interface MissingTranslationItem {
    entityType: TranslationEntityType;
    entityId: string;
    label: string;
    missingFields: string[];
}

export interface TranslationCompletionReport {
    languageCode: string;
    languageName: string;
    totalEntities: number;
    completedEntities: number;
    partialEntities: number;
    missingEntities: number;
    completionPct: number;
    missingItems: MissingTranslationItem[];
}

export function normalizeLanguageCode(raw?: string): string {
    const clean = String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/_/g, "-");
    if (!clean) return "";
    // Extract primary ISO 639-1/2 subtag (e.g. "hi-IN" -> "hi", "en-US" -> "en")
    const primary = clean.split("-")[0].replace(/[^a-z]/g, "");
    return primary.slice(0, 8);
}

const REQUIRED_FIELDS_BY_ENTITY: Record<TranslationEntityType, string[]> = {
    category: ["name", "description"],
    command: ["commandName", "shortDescription"],
    guide: ["title", "intro"],
    tutorial: ["title", "summary"]
};

export class TranslationManagerService {
    private inMemoryLanguagesCache: SupportedLanguageConfig[] | null = null;

    public resetCacheForTests(): void {
        this.inMemoryLanguagesCache = null;
    }

    public async ensureSystemLanguage(config: SupportedLanguageConfig): Promise<boolean> {
        const code = normalizeLanguageCode(config.code);
        if (!code || code.length < 2) return false;
        const existing = await this.listLanguages();
        if (existing.some((l) => l.code === code)) {
            return false;
        }
        const next: SupportedLanguageConfig[] = [
            ...existing,
            {
                code,
                name: config.name.trim(),
                nativeName: (config.nativeName || config.name).trim(),
                enabled: config.enabled !== false,
                isDefault: false
            }
        ];
        await this.persistLanguages(next);
        return true;
    }

    private async persistLanguages(languages: SupportedLanguageConfig[]): Promise<void> {
        this.inMemoryLanguagesCache = languages;
        const serialized = JSON.stringify(languages);

        if (PostgresStore.isPrimaryReady()) {
            await PostgresStore.query(
                `INSERT INTO system_config (config_key, config_value, updated_at)
                 VALUES ($1, $2, NOW())
                 ON CONFLICT (config_key) DO UPDATE
                 SET config_value = EXCLUDED.config_value, updated_at = NOW()`,
                [LANGUAGES_CONFIG_KEY, serialized]
            ).catch(() => {});
        }

        try {
            await MongoStore.collections.vault.db.collection("bot_config").updateOne(
                { configKey: LANGUAGES_CONFIG_KEY },
                {
                    $set: {
                        configKey: LANGUAGES_CONFIG_KEY,
                        configValue: serialized,
                        updatedAt: new Date()
                    }
                },
                { upsert: true }
            );
        } catch {}
    }

    public async listLanguages(options?: {
        enabledOnly?: boolean;
    }): Promise<SupportedLanguageConfig[]> {
        let langs: SupportedLanguageConfig[];
        if (this.inMemoryLanguagesCache && this.inMemoryLanguagesCache.length > 0) {
            langs = this.inMemoryLanguagesCache;
        } else {
            langs = await getConfiguredLanguages();
            this.inMemoryLanguagesCache = langs;
        }

        if (!langs.some((l) => l.code === "en")) {
            langs = [DEFAULT_ENGLISH, ...langs];
        }

        if (options?.enabledOnly) {
            return langs.filter((l) => l.enabled);
        }
        return [...langs];
    }

    public async addLanguage(
        actor: { userId: string; name: string },
        input: { code: string; name: string; nativeName?: string }
    ): Promise<SupportedLanguageConfig[]> {
        await HelpPermissions.requirePermission(actor.userId, "help.translation.edit");

        const code = normalizeLanguageCode(input.code);
        if (!code || code.length < 2) {
            throw new Error("Language code must be a valid ISO code (e.g., 'hi', 'es', 'ru').");
        }
        const name = String(input.name || "").trim();
        if (!name) {
            throw new Error("Language English name is required.");
        }
        const nativeName = String(input.nativeName || name).trim() || name;

        const existing = await this.listLanguages();
        if (existing.some((l) => l.code === code)) {
            throw new Error(`Language '${code}' is already configured.`);
        }

        const next: SupportedLanguageConfig[] = [
            ...existing,
            {
                code,
                name,
                nativeName,
                enabled: true,
                isDefault: false
            }
        ];

        await this.persistLanguages(next);

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "LANGUAGE_ADDED",
            entityType: "language",
            entityId: code,
            summary: `Added language "${name}" (${code})`
        });

        await HelpCache.bumpPublishedVersion();
        return next;
    }

    public async updateLanguage(
        actor: { userId: string; name: string },
        code: string,
        patch: { name?: string; nativeName?: string; enabled?: boolean }
    ): Promise<SupportedLanguageConfig[]> {
        await HelpPermissions.requirePermission(actor.userId, "help.translation.edit");

        const cleanCode = normalizeLanguageCode(code);
        const existing = await this.listLanguages();
        const idx = existing.findIndex((l) => l.code === cleanCode);
        if (idx < 0) {
            throw new Error(`Language '${cleanCode}' not found.`);
        }

        if (cleanCode === "en" && patch.enabled === false) {
            throw new Error("Default fallback language English ('en') cannot be disabled.");
        }

        const current = existing[idx];
        const updated: SupportedLanguageConfig = {
            ...current,
            name: patch.name !== undefined ? String(patch.name).trim() || current.name : current.name,
            nativeName:
                patch.nativeName !== undefined
                    ? String(patch.nativeName).trim() || current.nativeName
                    : current.nativeName,
            enabled: patch.enabled !== undefined ? patch.enabled : current.enabled
        };

        const next = [...existing];
        next[idx] = updated;
        await this.persistLanguages(next);

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "LANGUAGE_UPDATED",
            entityType: "language",
            entityId: cleanCode,
            summary: `Updated language "${updated.name}" (${cleanCode}) [enabled=${updated.enabled}]`
        });

        await HelpCache.bumpPublishedVersion();
        return next;
    }

    public async toggleLanguageEnabled(
        actor: { userId: string; name: string },
        code: string
    ): Promise<SupportedLanguageConfig[]> {
        const cleanCode = normalizeLanguageCode(code);
        const langs = await this.listLanguages();
        const target = langs.find((l) => l.code === cleanCode);
        if (!target) {
            throw new Error(`Language '${cleanCode}' not found.`);
        }
        return this.updateLanguage(actor, cleanCode, { enabled: !target.enabled });
    }

    public async resolveBestSupportedLanguage(rawLangCode?: string): Promise<string> {
        const enabled = await this.listLanguages({ enabledOnly: true });
        if (!rawLangCode) return "en";

        // Support comma-separated Accept-Language headers (e.g. "hi-IN,hi;q=0.9,en;q=0.8")
        const candidates = String(rawLangCode)
            .split(",")
            .map((part) => normalizeLanguageCode(part.split(";")[0]))
            .filter(Boolean);

        for (const candidate of candidates) {
            if (enabled.some((l) => l.code === candidate)) {
                return candidate;
            }
        }

        return "en";
    }

    /**
     * Detects closest supported language on first use without ever overwriting
     * a user's manually selected preference.
     */
    public async getOrDetectUserLanguage(
        userId: string,
        detectedTelegramLang?: string
    ): Promise<string> {
        const cleanUserId = String(userId || "").trim();
        const enabled = await this.listLanguages({ enabledOnly: true });
        const enabledCodes = new Set(enabled.map((l) => l.code));

        if (!cleanUserId) {
            return this.resolveBestSupportedLanguage(detectedTelegramLang);
        }

        if (!isHelpDbAvailable()) return this.resolveBestSupportedLanguage(detectedTelegramLang);
        const prefsCol = getHelpCollections().userPrefs;
        const existing = await prefsCol.findOne({ userId: cleanUserId }).catch(() => null);

        if (existing?.manualSelection) {
            if (enabledCodes.has(existing.languageCode)) {
                return existing.languageCode;
            }
            return "en";
        }

        const matched = await this.resolveBestSupportedLanguage(detectedTelegramLang);

        if (!existing || existing.languageCode !== matched) {
            await prefsCol
                .updateOne(
                    { userId: cleanUserId },
                    {
                        $set: {
                            userId: cleanUserId,
                            languageCode: matched,
                            manualSelection: false,
                            updatedAt: new Date()
                        },
                        $setOnInsert: {
                            completedTutorials: []
                        }
                    },
                    { upsert: true }
                )
                .catch(() => {});
        }

        return matched;
    }

    public async setUserManualLanguage(
        userId: string,
        languageCode: string
    ): Promise<string> {
        const cleanUserId = String(userId || "").trim();
        const cleanLang = normalizeLanguageCode(languageCode);
        const enabled = await this.listLanguages({ enabledOnly: true });
        const chosen = enabled.some((l) => l.code === cleanLang) ? cleanLang : "en";

        if (cleanUserId && isHelpDbAvailable()) {
            await getHelpCollections()
                .userPrefs.updateOne(
                    { userId: cleanUserId },
                    {
                        $set: {
                            userId: cleanUserId,
                            languageCode: chosen,
                            manualSelection: true,
                            updatedAt: new Date()
                        },
                        $setOnInsert: {
                            completedTutorials: []
                        }
                    },
                    { upsert: true }
                )
                .catch(() => {});
        }

        return chosen;
    }

    public async upsertTranslation(
        actor: { userId: string; name: string },
        params: {
            entityType: TranslationEntityType;
            entityId: string;
            languageCode: string;
            fields: Record<string, string | string[]>;
        }
    ): Promise<HelpTranslationDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.translation.edit");

        const cleanLang = normalizeLanguageCode(params.languageCode);
        if (!cleanLang || cleanLang === "en") {
            throw new Error("Provide a non-English target language code (English is stored on the primary record).");
        }

        const langs = await this.listLanguages();
        if (!langs.some((l) => l.code === cleanLang)) {
            throw new Error(`Language '${cleanLang}' is not configured. Add it in Language Manager first.`);
        }

        const cleanEntityId = String(params.entityId || "").trim();
        if (!cleanEntityId) {
            throw new Error("Entity ID is required.");
        }

        const col = getHelpCollections().translations;
        const existing = await col.findOne({
            entityType: params.entityType,
            entityId: cleanEntityId,
            languageCode: cleanLang
        });

        const mergedFields: Record<string, string | string[]> = {
            ...(existing?.fields || {})
        };

        for (const [k, v] of Object.entries(params.fields)) {
            if (Array.isArray(v)) {
                const cleanArr = v.map((item) => String(item || "").trim()).filter(Boolean);
                if (cleanArr.length > 0) mergedFields[k] = cleanArr;
            } else {
                const cleanVal = String(v || "").trim();
                if (cleanVal) mergedFields[k] = cleanVal;
            }
        }

        const required = REQUIRED_FIELDS_BY_ENTITY[params.entityType] || [];
        const complete = required.every((reqField) => {
            const val = mergedFields[reqField];
            if (Array.isArray(val)) return val.length > 0;
            return typeof val === "string" && val.trim().length > 0;
        });

        const doc: HelpTranslationDoc = {
            entityType: params.entityType,
            entityId: cleanEntityId,
            languageCode: cleanLang,
            fields: mergedFields,
            complete,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        await col.updateOne(
            {
                entityType: params.entityType,
                entityId: cleanEntityId,
                languageCode: cleanLang
            },
            { $set: doc },
            { upsert: true }
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "TRANSLATION_UPDATED",
            entityType: params.entityType,
            entityId: `${cleanEntityId}:${cleanLang}`,
            summary: `Updated ${cleanLang.toUpperCase()} translation for ${params.entityType} '${cleanEntityId}' (${complete ? "Complete" : "Partial"})`
        });

        await HelpCache.bumpPublishedVersion();
        return doc;
    }

    public async getTranslation(
        entityType: TranslationEntityType,
        entityId: string,
        languageCode: string
    ): Promise<HelpTranslationDoc | null> {
        const cleanLang = normalizeLanguageCode(languageCode);
        if (!cleanLang || cleanLang === "en" || !isHelpDbAvailable()) return null;
        return getHelpCollections().translations.findOne({
            entityType,
            entityId: String(entityId || "").trim(),
            languageCode: cleanLang
        });
    }

    /**
     * Resolves localized fields with strict English fallback.
     * Never returns empty strings or broken fields.
     */
    public async resolveLocalizedFields<T extends Record<string, any>>(
        entityType: TranslationEntityType,
        entityId: string,
        languageCode: string,
        englishFallback: T
    ): Promise<{
        data: T;
        usedFallback: boolean;
        translatedFields: string[];
        missingFields: string[];
    }> {
        const cleanLang = normalizeLanguageCode(languageCode);
        const required = REQUIRED_FIELDS_BY_ENTITY[entityType] || [];

        if (!cleanLang || cleanLang === "en") {
            return {
                data: { ...englishFallback },
                usedFallback: false,
                translatedFields: required,
                missingFields: []
            };
        }

        const trans = await this.getTranslation(entityType, entityId, cleanLang);
        if (!trans || !trans.fields) {
            return {
                data: { ...englishFallback },
                usedFallback: true,
                translatedFields: [],
                missingFields: [...required]
            };
        }

        const merged: Record<string, any> = { ...englishFallback };
        const translatedFields: string[] = [];

        for (const [key, val] of Object.entries(trans.fields)) {
            if (Array.isArray(val) && val.length > 0) {
                merged[key] = val;
                translatedFields.push(key);
            } else if (typeof val === "string" && val.trim().length > 0) {
                merged[key] = val.trim();
                translatedFields.push(key);
            }
        }

        const missingFields = required.filter((f) => !translatedFields.includes(f));

        return {
            data: merged as T,
            usedFallback: missingFields.length > 0,
            translatedFields,
            missingFields
        };
    }

    public async getTranslationCompletionReport(
        languageCode: string
    ): Promise<TranslationCompletionReport> {
        const cleanLang = normalizeLanguageCode(languageCode) || "en";
        const langs = await this.listLanguages();
        const langObj = langs.find((l) => l.code === cleanLang) || DEFAULT_ENGLISH;

        const cols = getHelpCollections();
        const [categories, commands, guides, tutorials, translations] = await Promise.all([
            cols.categories.find({ status: { $ne: "ARCHIVED" } }).toArray(),
            cols.commands.find({ status: { $ne: "ARCHIVED" } }).toArray(),
            cols.guides.find({ status: { $ne: "ARCHIVED" } }).toArray(),
            cols.tutorials.find({ status: { $ne: "ARCHIVED" } }).toArray(),
            cleanLang === "en"
                ? Promise.resolve([] as HelpTranslationDoc[])
                : cols.translations.find({ languageCode: cleanLang }).toArray()
        ]);

        const transMap = new Map<string, HelpTranslationDoc>();
        for (const t of translations) {
            transMap.set(`${t.entityType}:${t.entityId}`, t);
        }

        const allEntities: Array<{
            entityType: TranslationEntityType;
            entityId: string;
            label: string;
        }> = [
            ...categories.map((c) => ({
                entityType: "category" as const,
                entityId: c.categoryId,
                label: c.name
            })),
            ...commands.map((c) => ({
                entityType: "command" as const,
                entityId: c.commandKey,
                label: c.commandName
            })),
            ...guides.map((g) => ({
                entityType: "guide" as const,
                entityId: g.guideId,
                label: g.title
            })),
            ...tutorials.map((t) => ({
                entityType: "tutorial" as const,
                entityId: t.tutorialId,
                label: t.title
            }))
        ];

        if (cleanLang === "en") {
            return {
                languageCode: "en",
                languageName: "English",
                totalEntities: allEntities.length,
                completedEntities: allEntities.length,
                partialEntities: 0,
                missingEntities: 0,
                completionPct: 100,
                missingItems: []
            };
        }

        let completedEntities = 0;
        let partialEntities = 0;
        let missingEntities = 0;
        const missingItems: MissingTranslationItem[] = [];

        for (const item of allEntities) {
            const required = REQUIRED_FIELDS_BY_ENTITY[item.entityType] || [];
            const doc = transMap.get(`${item.entityType}:${item.entityId}`);
            if (!doc) {
                missingEntities += 1;
                missingItems.push({
                    entityType: item.entityType,
                    entityId: item.entityId,
                    label: item.label,
                    missingFields: [...required]
                });
                continue;
            }

            const missingFields = required.filter((f) => {
                const v = doc.fields?.[f];
                return !(typeof v === "string" ? v.trim().length > 0 : Array.isArray(v) && v.length > 0);
            });

            if (missingFields.length === 0) {
                completedEntities += 1;
            } else {
                partialEntities += 1;
                missingItems.push({
                    entityType: item.entityType,
                    entityId: item.entityId,
                    label: item.label,
                    missingFields
                });
            }
        }

        const totalEntities = allEntities.length;
        const completionPct =
            totalEntities === 0 ? 100 : Math.round((completedEntities / totalEntities) * 100);

        return {
            languageCode: cleanLang,
            languageName: langObj.name,
            totalEntities,
            completedEntities,
            partialEntities,
            missingEntities,
            completionPct,
            missingItems
        };
    }

    public async previewEntityTranslation(
        entityType: TranslationEntityType,
        entityId: string,
        languageCode: string
    ): Promise<string> {
        const cleanLang = normalizeLanguageCode(languageCode) || "en";
        const cols = getHelpCollections();

        let baseObj: Record<string, any> | null = null;
        if (entityType === "category") {
            baseObj = await cols.categories.findOne({ categoryId: entityId });
        } else if (entityType === "command") {
            baseObj = await cols.commands.findOne({ commandKey: entityId });
        } else if (entityType === "guide") {
            baseObj = await cols.guides.findOne({ guideId: entityId });
        } else if (entityType === "tutorial") {
            baseObj = await cols.tutorials.findOne({ tutorialId: entityId });
        }

        if (!baseObj) {
            throw new Error(`${entityType} '${entityId}' not found.`);
        }

        const resolved = await this.resolveLocalizedFields(
            entityType,
            entityId,
            cleanLang,
            baseObj
        );
        const required = REQUIRED_FIELDS_BY_ENTITY[entityType] || [];

        const lines: string[] = [
            `👁 **Translation Preview (${cleanLang.toUpperCase()}) — ${entityType}:\`${entityId}\`**`,
            `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
        ];

        for (const field of required) {
            const val = String(resolved.data[field] || "");
            const isFallback = resolved.missingFields.includes(field);
            lines.push(`• **${field}:** ${val}${isFallback ? " _(English fallback)_" : ""}`);
        }

        return lines.join("\n");
    }
}

export const TranslationService = new TranslationManagerService();
