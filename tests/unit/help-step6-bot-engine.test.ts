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
import { CategoryService } from "../../src/features/help/categories/category-service";
import { CommandService } from "../../src/features/help/commands/command-service";
import { GuideService } from "../../src/features/help/guides/guide-service";
import { TranslationService } from "../../src/features/help/translations/translation-service";
import { SearchService, clearSearchRateLimitForTests } from "../../src/features/help/search/search-service";
import { BotEvents } from "../../src/telegram/bot/events";
import { ButtonRouter } from "../../src/telegram/router/buttons";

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
                        list.push({ ...(update.$setOnInsert || {}), ...(update.$set || {}) });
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
                                limit: (l: number) => ({
                                    toArray: async () => rows.slice(0, l)
                                }),
                                toArray: async () => rows
                            };
                        },
                        limit: (l: number) => ({
                            toArray: async () => rows.slice(0, l)
                        }),
                        toArray: async () => rows
                    };
                }
            })
        } as any
    };
}

describe("Samosa Unified Help System — Step 6 Shared Help Engine, Search & Bot Help Adapter Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;

    beforeEach(async () => {
        HelpCache.clearLocalForTests();
        TranslationService.resetCacheForTests();
        clearSearchRateLimitForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);

        await CategoryService.createCategory(owner, {
            categoryId: "core",
            name: "Core Diagnostics",
            icon: "⚡",
            order: 1
        });

        await CommandService.createCommand(owner, {
            commandKey: "ping",
            commandName: "Ping Latency",
            shortDescription: "Check Samosa response speed",
            categoryId: "core",
            targetAudience: "both",
            syntax: ".ping",
            aliases: ["pong"],
            platformVariants: {
                bot: { syntax: "/ping" },
                userbot: { syntax: ".ping" }
            },
            status: "PUBLISHED"
        });

        await CommandService.createCommand(owner, {
            commandKey: "afk",
            commandName: "Away From Keyboard",
            shortDescription: "Userbot-only auto-reply status",
            categoryId: "core",
            targetAudience: "userbot",
            syntax: ".afk",
            status: "PUBLISHED"
        });

        await CommandService.createCommand(owner, {
            commandKey: "secret_draft",
            commandName: "Unpublished Draft Command",
            shortDescription: "Should never appear to public users",
            categoryId: "core",
            targetAudience: "both",
            syntax: "/secret",
            status: "DRAFT"
        });

        await CommandService.createCommand(owner, {
            commandKey: "owner_nuke",
            commandName: "Owner Matrix",
            shortDescription: "Restricted to root owner",
            categoryId: "core",
            targetAudience: "both",
            syntax: "/ownermatrix",
            requiredPermissions: "OWNER",
            status: "PUBLISHED"
        });

        await GuideService.createGuide(owner, {
            guideId: "ping_guide",
            title: "Understanding Ping & Latency",
            intro: "Learn how Samosa measures response latency.",
            relatedCommandKey: "ping",
            blocks: [
                {
                    type: "explanation",
                    content: "Ping measures processing time inside the Samosa runtime."
                },
                {
                    type: "faq",
                    title: "Why is my first ping slightly slower?",
                    content: "Cold database connections warm up on the first call."
                }
            ],
            status: "PUBLISHED"
        });
    });

    it("1. Enforces platform isolation, published-only visibility, and role-based filtering in Centralized Search", async () => {
        // Ordinary Bot user searching "" sees ONLY published Bot-visible USER commands ('ping')
        const botUserSearch = await SearchService.search({
            query: "",
            platform: "bot",
            languageCode: "en",
            actorRole: "USER",
            actorId: "7001"
        });

        assert.equal(botUserSearch.totalCommands, 1);
        assert.equal(botUserSearch.commands[0].commandKey, "ping");
        assert.equal(botUserSearch.commands[0].syntax, "/ping");

        // Userbot search sees both 'ping' (.ping) and userbot-only 'afk' (.afk), still hiding DRAFT & OWNER commands
        const userbotUserSearch = await SearchService.search({
            query: "",
            platform: "userbot",
            languageCode: "en",
            actorRole: "USER",
            actorId: "7002"
        });
        assert.equal(userbotUserSearch.totalCommands, 2);
        assert.ok(userbotUserSearch.commands.some((c) => c.commandKey === "afk" && c.syntax === ".afk"));

        // Owner searching on Bot sees 'owner_nuke' as well, while 'secret_draft' remains hidden
        const botOwnerSearch = await SearchService.search({
            query: "",
            platform: "bot",
            languageCode: "en",
            actorRole: "OWNER",
            actorId: owner.userId
        });
        assert.equal(botOwnerSearch.totalCommands, 2);
        assert.ok(botOwnerSearch.commands.some((c) => c.commandKey === "owner_nuke"));
        assert.ok(!botOwnerSearch.commands.some((c) => c.commandKey === "secret_draft"));
    });

    it("2. Renders SAMOSA HELP CENTER landing screen, All Commands, Command Details, Detailed Guide, and Language switcher in Bot DM", async () => {
        await TranslationService.addLanguage(owner, {
            code: "hi",
            name: "Hindi",
            nativeName: "हिन्दी"
        });
        await TranslationService.upsertTranslation(owner, {
            entityType: "command",
            entityId: "ping",
            languageCode: "hi",
            fields: {
                commandName: "पिंग लेटेंसी",
                shortDescription: "समोसा रिस्पॉन्स स्पीड जांचें"
            }
        });

        const sentMessages: any[] = [];
        let lastEdit: any = null;
        const fakeBot: any = {
            sendMessage: async (_t: any, opts: any) => {
                sentMessages.push(opts);
            }
        };

        // 1. User sends /help in Bot DM -> opens SAMOSA HELP CENTER landing screen
        await BotEvents.handleMessageEvent(
            {
                message: {
                    text: "/help",
                    isPrivate: true,
                    senderId: "7001",
                    peerId: { className: "PeerUser", userId: "7001" },
                    getSender: async () => ({ id: "7001", firstName: "Ravi", langCode: "en" })
                }
            },
            fakeBot
        );

        assert.equal(sentMessages.length, 1);
        assert.ok(sentMessages[0].message.includes("SAMOSA HELP CENTER"));
        const landingLabels = sentMessages[0].buttons.flat().map((b: any) => b.text);
        assert.ok(landingLabels.some((l: string) => l.includes("Search")));
        assert.ok(landingLabels.some((l: string) => l.includes("All Commands")));
        assert.ok(landingLabels.some((l: string) => l.includes("Categories")));
        assert.ok(landingLabels.some((l: string) => l.includes("Tutorials")));
        assert.ok(landingLabels.some((l: string) => l.includes("Video Guides")));
        assert.ok(landingLabels.some((l: string) => l.includes("Language")));

        const makeBtnEvent = (data: string) => ({
            data: Buffer.from(data),
            senderId: "7001",
            getSender: async () => ({ id: "7001", firstName: "Ravi" }),
            answer: async () => {},
            edit: async (opts: any) => {
                lastEdit = opts;
            }
        });

        // 2. Open Command Details for 'ping'
        await ButtonRouter.route(makeBtnEvent("helpcenter:cmd:ping"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Ping Latency"));
        assert.ok(lastEdit?.text.includes("/ping"));
        assert.ok(lastEdit?.text.includes("Ping measures processing time"));

        // 3. Open linked Detailed Guide
        await ButtonRouter.route(makeBtnEvent("helpcenter:guide:ping_guide"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Understanding Ping & Latency"));

        // 4. Switch language manually to Hindi ('hi') -> Help Center re-renders in Hindi
        await ButtonRouter.route(makeBtnEvent("helpcenter:setlang:hi"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Active Language:** `HI`"));

        await ButtonRouter.route(makeBtnEvent("helpcenter:cmds:0"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("पिंग लेटेंसी"));
    });
});
