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
import { MediaService } from "../../src/features/help/media/media-service";
import { TranslationService } from "../../src/features/help/translations/translation-service";
import { clearSearchRateLimitForTests } from "../../src/features/help/search/search-service";
import { dispatchUserCommand } from "../../src/telegram/router/commands";
import { SpeedEngine } from "../../src/speed/engine";
import { SessionIdentity } from "../../src/telegram/types";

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

describe("Samosa Unified Help System — Step 7 Telegram Userbot Help Adapter Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;

    beforeEach(async () => {
        HelpCache.clearLocalForTests();
        TranslationService.resetCacheForTests();
        clearSearchRateLimitForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);

        await CategoryService.createCategory(owner, {
            categoryId: "automation",
            name: "Userbot Automation",
            icon: "🤖",
            order: 1
        });

        await CommandService.createCommand(owner, {
            commandKey: "afk",
            commandName: "Away Mode",
            shortDescription: "Auto-reply when you are offline",
            categoryId: "automation",
            targetAudience: "userbot",
            syntax: ".afk <reason>",
            aliases: ["away"],
            status: "PUBLISHED"
        });

        await CommandService.createCommand(owner, {
            commandKey: "dmui",
            commandName: "DM Start UI",
            shortDescription: "Bot-only owner command",
            categoryId: "automation",
            targetAudience: "bot",
            syntax: "/dmui",
            status: "PUBLISHED"
        });

        await MediaService.registerMedia(owner, {
            mediaId: "afk_demo_img",
            name: "AFK Demo Screenshot",
            assetType: "image",
            botFileId: "BOT_ONLY_FILE_ID_SHOULD_NOT_BE_SENT_ON_USERBOT",
            userbotFileRef: {
                telegramId: "5566778899",
                accessHash: "123456789",
                fileReferenceBase64: Buffer.from("userbot_mtproto_ref").toString("base64")
            }
        });

        await GuideService.createGuide(owner, {
            guideId: "afk_guide",
            title: "Mastering Away Mode",
            intro: "Configure smart away replies on your Telegram account.",
            relatedCommandKey: "afk",
            blocks: [
                {
                    type: "explanation",
                    content: "When enabled, Samosa replies once per chat while you are away."
                },
                {
                    type: "image",
                    title: "Preview",
                    content: "AFK reply preview",
                    mediaId: "afk_demo_img"
                }
            ],
            status: "PUBLISHED"
        });
    });

    it("1. Supports both .help and #help triggers via SpeedEngine and isolates Userbot-only vs Bot-only commands", async () => {
        const userIdentity: SessionIdentity = {
            userId: "5001",
            firstName: "Aarav",
            role: "USER",
            connectedAt: new Date()
        };

        const edits: string[] = [];
        const sentFiles: any[] = [];
        const fakeClient: any = {
            sendMessage: async (_peer: any, opts: any) => {
                sentFiles.push(opts);
            }
        };

        const runUserbotCmd = async (text: string) => {
            const msg = {
                text,
                peerId: { userId: 5001 },
                edit: async (opts: { text: string }) => {
                    edits.push(opts.text);
                }
            };
            return dispatchUserCommand(msg, fakeClient, userIdentity, SpeedEngine.telemetry.nowNs());
        };

        // 1. `.help` opens SAMOSA USERBOT HELP CENTER
        const res1 = await runUserbotCmd(".help");
        assert.equal(res1?.handled, true);
        assert.ok(edits[0].includes("SAMOSA USERBOT HELP CENTER"));
        assert.ok(edits[0].includes("Userbot Commands:** `1`")); // Only 'afk', NOT bot-only 'dmui'

        // 2. `#help commands` works identically via '#' prefix
        const res2 = await runUserbotCmd("#help commands");
        assert.equal(res2?.handled, true);
        assert.ok(edits[1].includes("Away Mode"));
        assert.ok(edits[1].includes(".afk <reason>"));
        assert.ok(!edits[1].includes("/dmui"));

        // 3. `.help afk` shows full command details + alternative `#afk <reason>` prefix
        const res3 = await runUserbotCmd(".help afk");
        assert.equal(res3?.handled, true);
        assert.ok(edits[2].includes("Away Mode"));
        assert.ok(edits[2].includes("#afk <reason>"));
        assert.ok(edits[2].includes("Mastering Away Mode"));

        // 4. `.help guide afk_guide` renders guide text AND dispatches MTProto InputMediaPhoto (never Bot fileId)
        const res4 = await runUserbotCmd(".help guide afk_guide");
        assert.equal(res4?.handled, true);
        assert.ok(edits[3].includes("Mastering Away Mode"));
        assert.equal(sentFiles.length, 1);
        assert.equal(sentFiles[0].file?.className, "InputMediaPhoto");
    });

    it("2. Supports Userbot search, language switching (.help lang), and syncs preference with Bot Help Center", async () => {
        await TranslationService.addLanguage(owner, {
            code: "hi",
            name: "Hindi",
            nativeName: "हिन्दी"
        });
        await TranslationService.upsertTranslation(owner, {
            entityType: "command",
            entityId: "afk",
            languageCode: "hi",
            fields: {
                commandName: "अवे मोड",
                shortDescription: "ऑफ़लाइन होने पर ऑटो-रिप्लाई"
            }
        });

        const userIdentity: SessionIdentity = {
            userId: "5002",
            firstName: "Neha",
            role: "USER",
            connectedAt: new Date()
        };

        const edits: string[] = [];
        const runUserbotCmd = async (text: string) => {
            const msg = {
                text,
                peerId: { userId: 5002 },
                edit: async (opts: { text: string }) => {
                    edits.push(opts.text);
                }
            };
            return dispatchUserCommand(msg, {} as any, userIdentity, SpeedEngine.telemetry.nowNs());
        };

        // Switch language to Hindi via Userbot `.help lang hi`
        await runUserbotCmd(".help lang hi");
        assert.ok(edits[0].includes("Help Center language set to `HI`"));

        // Search via `.help search afk` returns localized Hindi command title
        await runUserbotCmd(".help search afk");
        assert.ok(edits[1].includes("अवे मोड"));

        // Verify preference persisted in shared TranslationService for Bot DM too
        const resolvedLang = await TranslationService.getOrDetectUserLanguage("5002", "en");
        assert.equal(resolvedLang, "hi");
    });
});
