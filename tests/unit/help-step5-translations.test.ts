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
import { TranslationService } from "../../src/features/help/translations/translation-service";
import { CommandService } from "../../src/features/help/commands/command-service";
import { CategoryService } from "../../src/features/help/categories/category-service";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { BotEvents } from "../../src/telegram/bot/events";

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
            const val = doc[k];
            if (v && typeof v === "object" && !(v instanceof RegExp)) {
                const cond = v as any;
                if ("$ne" in cond && val === cond.$ne) return false;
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
                        list.push({ ...(update.$setOnInsert || {}), ...(update.$set || {}) });
                        return { upsertedCount: 1 };
                    }
                    return { modifiedCount: 0 };
                },
                find: (filter: any) => ({
                    sort: () => ({
                        toArray: async () => getList(name).filter((d) => matches(d, filter))
                    }),
                    toArray: async () => getList(name).filter((d) => matches(d, filter))
                })
            })
        } as any
    };
}

describe("Samosa Unified Help System — Step 5 Translation & Language Manager Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;

    beforeEach(() => {
        HelpCache.clearLocalForTests();
        TranslationService.resetCacheForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);
    });

    it("1. Manages supported languages (add, edit, enable/disable) and protects default English from disabling", async () => {
        await TranslationService.addLanguage(owner, {
            code: "hi",
            name: "Hindi",
            nativeName: "हिन्दी"
        });
        await TranslationService.addLanguage(owner, {
            code: "es",
            name: "Spanish",
            nativeName: "Español"
        });

        const all = await TranslationService.listLanguages();
        assert.equal(all.length, 3);

        // Disable Spanish -> enabledOnly excludes 'es'
        await TranslationService.toggleLanguageEnabled(owner, "es");
        const enabledOnly = await TranslationService.listLanguages({ enabledOnly: true });
        assert.deepEqual(
            enabledOnly.map((l) => l.code),
            ["en", "hi"]
        );

        // English cannot be disabled
        await assert.rejects(
            () => TranslationService.toggleLanguageEnabled(owner, "en"),
            /cannot be disabled/i
        );
    });

    it("2. Detects Telegram/browser language automatically on first use without overwriting manual user preference", async () => {
        await TranslationService.addLanguage(owner, {
            code: "hi",
            name: "Hindi",
            nativeName: "हिन्दी"
        });

        // First use with Telegram languageCode "hi-IN" -> automatically selects "hi"
        const firstDetected = await TranslationService.getOrDetectUserLanguage("user_101", "hi-IN");
        assert.equal(firstDetected, "hi");

        // Unsupported language code falls back cleanly to "en"
        const unsupportedDetected = await TranslationService.getOrDetectUserLanguage("user_102", "ja-JP");
        assert.equal(unsupportedDetected, "en");

        // User manually selects English ("en") -> subsequent "hi-IN" detection must NOT overwrite it
        await TranslationService.setUserManualLanguage("user_101", "en");
        const afterManual = await TranslationService.getOrDetectUserLanguage("user_101", "hi-IN");
        assert.equal(afterManual, "en");
    });

    it("3. Resolves translations with strict English fallback, tracks completion status, and lists missing translations", async () => {
        await TranslationService.addLanguage(owner, {
            code: "hi",
            name: "Hindi",
            nativeName: "हिन्दी"
        });

        await CategoryService.createCategory(owner, {
            categoryId: "core",
            name: "Core Commands",
            description: "Essential commands"
        });

        const cmd = await CommandService.createCommand(owner, {
            commandKey: "ping",
            commandName: "Ping Check",
            shortDescription: "Measure round-trip Telegram latency",
            categoryId: "core",
            syntax: ".ping",
            status: "PUBLISHED"
        });

        // Partial translation: only commandName translated; shortDescription falls back to English
        await TranslationService.upsertTranslation(owner, {
            entityType: "command",
            entityId: "ping",
            languageCode: "hi",
            fields: {
                commandName: "पिंग जांच",
                shortDescription: "" // Empty string must NOT overwrite English fallback
            }
        });

        const resolved = await TranslationService.resolveLocalizedFields(
            "command",
            "ping",
            "hi",
            {
                commandName: cmd.commandName,
                shortDescription: cmd.shortDescription
            }
        );

        assert.equal(resolved.data.commandName, "पिंग जांच");
        assert.equal(resolved.data.shortDescription, "Measure round-trip Telegram latency");
        assert.equal(resolved.usedFallback, true);
        assert.deepEqual(resolved.missingFields, ["shortDescription"]);

        const reportBefore = await TranslationService.getTranslationCompletionReport("hi");
        assert.equal(reportBefore.totalEntities, 2); // 'core' category + 'ping' command
        assert.equal(reportBefore.completedEntities, 0);
        assert.equal(reportBefore.partialEntities, 1);
        assert.equal(reportBefore.missingEntities, 1);

        // Complete both translations -> 100% completion
        await TranslationService.upsertTranslation(owner, {
            entityType: "command",
            entityId: "ping",
            languageCode: "hi",
            fields: {
                shortDescription: "टेलीग्राम लेटेंसी मापें"
            }
        });
        await TranslationService.upsertTranslation(owner, {
            entityType: "category",
            entityId: "core",
            languageCode: "hi",
            fields: {
                name: "मुख्य कमांड",
                description: "आवश्यक कमांड"
            }
        });

        const reportAfter = await TranslationService.getTranslationCompletionReport("hi");
        assert.equal(reportAfter.completionPct, 100);
        assert.equal(reportAfter.missingItems.length, 0);
    });

    it("4. Interactive Language Manager Owner Panel workflows execute end-to-end", async () => {
        const fakeBot: any = { sendMessage: async () => {} };
        const makeBtnEvent = (data: string) => ({
            data: Buffer.from(data),
            senderId: owner.userId,
            getSender: async () => ({ id: owner.userId, firstName: owner.name }),
            answer: async () => {},
            edit: async () => {}
        });
        const sendDmText = async (text: string) => {
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        text,
                        isPrivate: true,
                        senderId: owner.userId,
                        peerId: { className: "PeerUser", userId: owner.userId },
                        getSender: async () => ({ id: owner.userId, firstName: owner.name })
                    }
                },
                fakeBot
            );
        };

        await ButtonRouter.route(makeBtnEvent("langmgr:add"), fakeBot, "SamosaBot");
        await sendDmText("fr | French | Français");

        const langs = await TranslationService.listLanguages();
        assert.ok(langs.some((l) => l.code === "fr" && l.nativeName === "Français"));
    });
});
