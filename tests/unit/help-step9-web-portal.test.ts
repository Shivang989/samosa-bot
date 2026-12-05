import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "http";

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
import { TutorialService } from "../../src/features/help/tutorials/tutorial-service";
import { TranslationService } from "../../src/features/help/translations/translation-service";
import { clearSearchRateLimitForTests } from "../../src/features/help/search/search-service";
import { startHealthServer, stopHealthServer } from "../../src/app/health";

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

describe("Samosa Unified Help System — Step 9 External Help Center Website & REST API Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;
    let baseUrl = "";

    beforeEach(async () => {
        HelpCache.clearLocalForTests();
        TranslationService.resetCacheForTests();
        clearSearchRateLimitForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);

        await TranslationService.addLanguage(owner, {
            code: "hi",
            name: "Hindi",
            nativeName: "हिन्दी"
        });

        await CategoryService.createCategory(owner, {
            categoryId: "general",
            name: "General Utilities",
            icon: "⚡",
            order: 1
        });

        await CommandService.createCommand(owner, {
            commandKey: "ping",
            commandName: "Ping Check",
            shortDescription: "Measure Samosa latency",
            categoryId: "general",
            syntax: ".ping",
            status: "PUBLISHED"
        });

        await TranslationService.upsertTranslation(owner, {
            entityType: "command",
            entityId: "ping",
            languageCode: "hi",
            fields: {
                commandName: "पिंग जांच",
                shortDescription: "समोसा लेटेंसी मापें"
            }
        });

        // Draft command & Owner-only command & Web-hidden command -> MUST NEVER leak to public web API
        await CommandService.createCommand(owner, {
            commandKey: "draft_cmd",
            commandName: "Unpublished Draft",
            shortDescription: "Secret draft",
            categoryId: "general",
            syntax: ".draft",
            status: "DRAFT"
        });
        await CommandService.createCommand(owner, {
            commandKey: "owner_secret",
            commandName: "Owner Secret",
            shortDescription: "Owner only",
            categoryId: "general",
            syntax: ".ownersecret",
            requiredPermissions: "OWNER",
            status: "PUBLISHED"
        });
        await CommandService.createCommand(owner, {
            commandKey: "telegram_only",
            commandName: "Telegram Only",
            shortDescription: "Hidden on web",
            categoryId: "general",
            syntax: ".tgonly",
            visibility: { bot: true, userbot: true, web: false },
            status: "PUBLISHED"
        });

        await MediaService.registerMedia(owner, {
            mediaId: "ping_diagram",
            name: "Ping Flow Diagram",
            assetType: "image",
            botFileId: "INTERNAL_SECRET_BOT_FILE_ID",
            webUrl: "https://cdn.example.com/ping-diagram.png"
        });

        await GuideService.createGuide(owner, {
            guideId: "ping_guide",
            title: "Ping Guide",
            intro: "Detailed explanation of Ping",
            relatedCommandKey: "ping",
            blocks: [
                { type: "image", content: "Diagram", mediaId: "ping_diagram" },
                { type: "faq", title: "How fast is ping?", content: "Usually under 20ms." }
            ],
            status: "PUBLISHED"
        });

        await TutorialService.createTutorial(owner, {
            tutorialId: "ping_tut",
            title: "Ping Interactive Tutorial",
            summary: "Test your knowledge of Ping",
            kind: "QUIZ",
            steps: [
                {
                    title: "Quiz Step",
                    body: "Answer correctly",
                    isQuiz: true,
                    question: "What does .ping measure?",
                    options: [
                        { optionId: "A", label: "Round-trip response latency" },
                        { optionId: "B", label: "Disk storage quota" }
                    ],
                    correctOptionId: "A",
                    explanation: "Ping measures round-trip response latency."
                }
            ],
            status: "PUBLISHED"
        });

        const server: http.Server = await startHealthServer(0);
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterEach(async () => {
        await stopHealthServer();
    });

    it("1. Serves localized HTML Help Center portal with Accept-Language detection, manual ?lang=, and preserves /live health endpoint", async () => {
        // Existing /live health probe remains intact
        const liveRes = await fetch(`${baseUrl}/live`);
        assert.equal(liveRes.status, 200);
        const liveJson: any = await liveRes.json();
        assert.equal(liveJson.alive, true);

        // Browser Accept-Language: hi-IN auto-selects Hindi ('hi')
        const hiHtmlRes = await fetch(`${baseUrl}/help`, {
            headers: { "Accept-Language": "hi-IN,hi;q=0.9,en;q=0.8" }
        });
        assert.equal(hiHtmlRes.status, 200);
        const hiHtml = await hiHtmlRes.text();
        assert.ok(hiHtml.includes("Samosa Help Center"));
        assert.ok(hiHtml.includes("पिंग जांच"));
        assert.ok(!hiHtml.includes("Unpublished Draft"));
        assert.ok(!hiHtml.includes("Owner Secret"));
        assert.ok(!hiHtml.includes("Telegram Only"));

        // Explicit ?lang=en overrides Accept-Language
        const enHtmlRes = await fetch(`${baseUrl}/help?lang=en`, {
            headers: { "Accept-Language": "hi-IN" }
        });
        const enHtml = await enHtmlRes.text();
        assert.ok(enHtml.includes("Ping Check"));
    });

    it("2. Serves public JSON API with strict security sanitization (no drafts, no owner commands, no internal file IDs, no quiz answer keys)", async () => {
        // Search API returns ONLY published web-visible USER commands
        const searchRes = await fetch(`${baseUrl}/api/help/search?q=`);
        assert.equal(searchRes.status, 200);
        const searchJson: any = await searchRes.json();
        assert.equal(searchJson.totalCommands, 1);
        assert.equal(searchJson.commands[0].commandKey, "ping");

        // Guide API exposes webUrl and NEVER leaks internal botFileId
        const guideRes = await fetch(`${baseUrl}/api/help/guide/ping_guide`);
        assert.equal(guideRes.status, 200);
        const guideRaw = await guideRes.text();
        assert.ok(guideRaw.includes("https://cdn.example.com/ping-diagram.png"));
        assert.ok(!guideRaw.includes("INTERNAL_SECRET_BOT_FILE_ID"));

        // Tutorial GET never leaks correctOptionId; POST /quiz evaluates server-side
        const tutRes = await fetch(`${baseUrl}/api/help/tutorial/ping_tut`);
        assert.equal(tutRes.status, 200);
        const tutRaw = await tutRes.text();
        assert.ok(!tutRaw.includes("correctOptionId"));

        const wrongQuizRes = await fetch(`${baseUrl}/api/help/tutorial/ping_tut/quiz`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ stepId: JSON.parse(tutRaw).steps[0].stepId, optionId: "B" })
        });
        const wrongQuiz: any = await wrongQuizRes.json();
        assert.equal(wrongQuiz.correct, false);

        const rightQuizRes = await fetch(`${baseUrl}/api/help/tutorial/ping_tut/quiz`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ stepId: JSON.parse(tutRaw).steps[0].stepId, optionId: "A" })
        });
        const rightQuiz: any = await rightQuizRes.json();
        assert.equal(rightQuiz.correct, true);
    });
});
