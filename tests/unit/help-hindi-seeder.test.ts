import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";
process.env.OWNER_IDS = "8210345021";

import { registerAllFeatures } from "../../src/features/register";
import { setHelpDbForTests } from "../../src/features/help/shared/collections";
import { HelpCache } from "../../src/features/help/cache/help-cache";
import { CommandService } from "../../src/features/help/commands/command-service";
import {
    BUILTIN_CATEGORIES,
    BUILTIN_COMMANDS,
    seedDefaultDocumentation,
    SYSTEM_SEEDER_ACTOR_ID
} from "../../src/features/help/seeder/default-docs-seeder";
import { seedHindiTranslations } from "../../src/features/help/seeder/hindi-docs-seeder";
import { TranslationService } from "../../src/features/help/translations/translation-service";
import { HelpCenterEngine } from "../../src/features/help/shared/help-engine";

registerAllFeatures();

function createInMemoryHelpDb() {
    const stores = new Map<string, any[]>();
    const getList = (name: string) => {
        if (!stores.has(name)) stores.set(name, []);
        return stores.get(name)!;
    };

    const matches = (doc: any, filter: any): boolean => {
        if (!filter || Object.keys(filter).length === 0) return true;
        for (const [k, v] of Object.entries(filter)) {
            if (k.startsWith("visibility.")) {
                const sub = k.split(".")[1];
                if (Boolean(doc.visibility?.[sub]) !== Boolean(v)) return false;
                continue;
            }
            const val = doc[k];
            if (v && typeof v === "object" && !(v instanceof RegExp)) {
                const cond = v as any;
                if ("$ne" in cond && val === cond.$ne) return false;
                if ("$in" in cond && !cond.$in.includes(val)) return false;
            } else if (val !== v) {
                return false;
            }
        }
        return true;
    };

    return {
        stores,
        db: {
            collection: (name: string) => ({
                findOne: async (filter: any) => getList(name).find((d) => matches(d, filter)) || null,
                insertOne: async (doc: any) => {
                    getList(name).push({ ...doc });
                    return { insertedId: "id" };
                },
                updateOne: async (filter: any, update: any, opts?: any) => {
                    const list = getList(name);
                    const idx = list.findIndex((d) => matches(d, filter));
                    if (idx >= 0) {
                        if (update.$set) list[idx] = { ...list[idx], ...update.$set };
                        return { modifiedCount: 1 };
                    }
                    if (opts?.upsert) {
                        list.push({ ...(filter || {}), ...(update.$set || {}), ...(update.$setOnInsert || {}) });
                        return { upsertedCount: 1 };
                    }
                    return { modifiedCount: 0 };
                },
                countDocuments: async (filter: any) =>
                    getList(name).filter((d) => matches(d, filter)).length,
                find: (filter: any) => {
                    let rows = getList(name).filter((d) => matches(d, filter));
                    return {
                        sort: (sortSpec: Record<string, number>) => {
                            const keys = Object.keys(sortSpec);
                            rows = [...rows].sort((a, b) => {
                                for (const k of keys) {
                                    if (a[k] < b[k]) return -1 * sortSpec[k];
                                    if (a[k] > b[k]) return 1 * sortSpec[k];
                                }
                                return 0;
                            });
                            return {
                                skip: (n: number) => ({
                                    limit: (l: number) => ({
                                        toArray: async () => rows.slice(n, n + l)
                                    })
                                }),
                                limit: (l: number) => ({ toArray: async () => rows.slice(0, l) }),
                                toArray: async () => rows
                            };
                        },
                        limit: (l: number) => ({ toArray: async () => rows.slice(0, l) }),
                        toArray: async () => rows
                    };
                }
            })
        } as any
    };
}

describe("Samosa Hindi ('hi') Translation Seeder Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;

    beforeEach(() => {
        HelpCache.clearLocalForTests();
        TranslationService.resetCacheForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);
    });

    it("1. Registers Hindi ('hi') and seeds complete Hindi translations for all built-in categories, commands, guides, and tutorials", async () => {
        await seedDefaultDocumentation();
        const hiReport = await seedHindiTranslations();

        assert.equal(hiReport.languageRegistered, true);
        assert.equal(hiReport.seededCategories.length, BUILTIN_CATEGORIES.length);
        assert.equal(hiReport.seededCommands.length, BUILTIN_COMMANDS.length);
        assert.equal(hiReport.seededGuides.length, 2);
        assert.equal(hiReport.seededTutorials.length, 1);
        assert.equal(hiReport.skippedMissingBaseEntities.length, 0);

        const langs = await TranslationService.listLanguages();
        const hiLang = langs.find((l) => l.code === "hi");
        assert.ok(hiLang);
        assert.equal(hiLang.nativeName, "हिन्दी");
        assert.equal(hiLang.enabled, true);

        const completion = await TranslationService.getTranslationCompletionReport("hi");
        assert.equal(completion.completionPct, 100);
        assert.equal(completion.missingEntities, 0);

        // Verify localized Hindi rendering through HelpEngine
        const pingDetails = await HelpCenterEngine.getCommandDetails({
            commandKey: "ping",
            platform: "userbot",
            actorRole: "USER",
            languageCode: "hi"
        });
        assert.ok(pingDetails);
        assert.equal(pingDetails.commandName, "पिंग और लेटेंसी");
        assert.match(pingDetails.shortDescription, /लेटेंसी/);
    });

    it("2. Is strictly idempotent across re-runs and NEVER overwrites manual Owner/Admin Hindi edits", async () => {
        await seedDefaultDocumentation();
        await seedHindiTranslations();

        // Owner manually edits Hindi translation for `ping`
        await TranslationService.upsertTranslation(owner, {
            entityType: "command",
            entityId: "ping",
            languageCode: "hi",
            fields: {
                commandName: "कस्टम ओनर पिंग",
                shortDescription: "ओनर द्वारा संपादित हिंदी विवरण — कभी ओवरराइट न करें"
            }
        });

        // Re-run both seeders multiple times
        await seedDefaultDocumentation();
        const secondHi = await seedHindiTranslations();
        const thirdHi = await seedHindiTranslations();

        assert.equal(secondHi.languageRegistered, false);
        assert.equal(secondHi.seededCategories.length, 0);
        assert.equal(secondHi.seededCommands.length, 0);
        assert.equal(thirdHi.seededCommands.length, 0);
        assert.ok(secondHi.skippedOwnerEditedTranslations.includes("command:ping"));

        // Verify zero duplicate documents in help_translations
        const storedTranslations = memDb.stores.get("help_translations") || [];
        const expectedTotal = BUILTIN_CATEGORIES.length + BUILTIN_COMMANDS.length + 2 + 1;
        assert.equal(storedTranslations.length, expectedTotal);

        // Verify Owner's manual Hindi translation remained untouched
        const savedPingHi = await TranslationService.getTranslation("command", "ping", "hi");
        assert.equal(savedPingHi?.fields.commandName, "कस्टम ओनर पिंग");
        assert.equal(
            savedPingHi?.fields.shortDescription,
            "ओनर द्वारा संपादित हिंदी विवरण — कभी ओवरराइट न करें"
        );
        assert.equal(savedPingHi?.updatedBy, owner.userId);
    });

    it("3. Preserves strict English fallback for untranslated/custom commands and respects manual language disablement", async () => {
        await seedDefaultDocumentation();
        await seedHindiTranslations();

        // Owner creates a new custom command without a Hindi translation
        await CommandService.createCommand(owner, {
            commandKey: "custom_audit",
            commandName: "Custom Security Audit",
            shortDescription: "Runs custom workspace verification checks.",
            categoryId: "system",
            targetAudience: "userbot",
            syntax: ".custom_audit",
            status: "PUBLISHED"
        });

        // Re-run Hindi seeder — should not invent a translation for the custom command
        await seedHindiTranslations();

        // Querying in Hindi (`hi`) must fall back cleanly to English without empty fields
        const customDetails = await HelpCenterEngine.getCommandDetails({
            commandKey: "custom_audit",
            platform: "userbot",
            actorRole: "USER",
            languageCode: "hi"
        });
        assert.ok(customDetails);
        assert.equal(customDetails.commandName, "Custom Security Audit");
        assert.equal(
            customDetails.shortDescription,
            "Runs custom workspace verification checks."
        );

        // If Owner disables Hindi (`hi`), re-running the seeder must NOT force-enable it
        await TranslationService.updateLanguage(owner, "hi", { enabled: false });
        await seedHindiTranslations();

        const langsAfter = await TranslationService.listLanguages();
        const hiAfter = langsAfter.find((l) => l.code === "hi");
        assert.equal(hiAfter?.enabled, false);
    });
});
