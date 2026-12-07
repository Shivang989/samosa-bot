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
import { seedDefaultDocumentation } from "../../src/features/help/seeder/default-docs-seeder";
import { seedHindiTranslations } from "../../src/features/help/seeder/hindi-docs-seeder";
import { TranslationService } from "../../src/features/help/translations/translation-service";
import { SearchService, clearSearchRateLimitForTests } from "../../src/features/help/search/search-service";
import { fetchDocumentationDashboardStats } from "../../src/features/help/shared/stats";
import {
    clearCallbackTokensForTests,
    decodeSafeCallback,
    encodeSafeCallback
} from "../../src/features/help/shared/callback-codec";
import { renderBotTutorialStepScreen } from "../../src/features/help/tutorials/tutorial-runner";
import { BotEvents } from "../../src/telegram/bot/events";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { redisLocks } from "../../src/data/redis/locks";
import { attachUserClientEvents } from "../../src/telegram/user/events";
import { buildHealthSnapshot } from "../../src/app/health";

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
                        sort: () => ({
                            limit: (l: number) => ({ toArray: async () => rows.slice(0, l) }),
                            toArray: async () => rows
                        }),
                        limit: (l: number) => ({ toArray: async () => rows.slice(0, l) }),
                        toArray: async () => rows
                    };
                }
            })
        } as any
    };
}

describe("Samosa Unified Help Center — Integration & Resilience Regression Suite", () => {
    beforeEach(async () => {
        HelpCache.clearLocalForTests();
        TranslationService.resetCacheForTests();
        clearSearchRateLimitForTests();
        clearCallbackTokensForTests();
        redisLocks.clearLocalLocksForTests();
        const mem = createInMemoryHelpDb();
        setHelpDbForTests(mem.db);
        await seedDefaultDocumentation();
        await seedHindiTranslations();
    });

    it("1. Dispatches /help, .help, and #help in Bot DM and Groups without leaking other dot/hash commands", async () => {
        const sentMessages: Array<{ target: any; message: string; buttons?: any }> = [];
        const mockBot: any = {
            sendMessage: async (target: any, opts: any) => {
                sentMessages.push({ target, message: opts.message, buttons: opts.buttons });
            }
        };

        for (const trigger of ["/help", ".help", "#help", ".help start"]) {
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        text: trigger,
                        isPrivate: true,
                        senderId: 8210345021,
                        peerId: { className: "PeerUser", userId: 8210345021 }
                    }
                },
                mockBot
            );
        }
        assert.equal(sentMessages.length, 4);
        assert.match(sentMessages[0].message, /SAMOSA HELP CENTER/i);
        assert.match(sentMessages[1].message, /SAMOSA HELP CENTER/i);
        assert.match(sentMessages[2].message, /SAMOSA HELP CENTER/i);
        assert.match(sentMessages[3].message, /start/i);

        // Group triggers for /help, .help, #help
        for (const trigger of ["/help", ".help", "#help"]) {
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        id: 99,
                        text: trigger,
                        isGroup: true,
                        senderId: 8210345021,
                        peerId: { className: "PeerChat", chatId: 555 }
                    }
                },
                mockBot
            );
        }
        assert.equal(sentMessages.length, 7);
        assert.match(sentMessages[4].message, /Samosa Help Center/);
        assert.match(sentMessages[5].message, /Samosa Help Center/);
        assert.match(sentMessages[6].message, /Samosa Help Center/);

        // Non-help dot/hash commands or ordinary messages containing .help must NOT trigger
        await BotEvents.handleMessageEvent(
            {
                message: {
                    text: ".ping",
                    isPrivate: true,
                    senderId: 8210345021,
                    peerId: { className: "PeerUser", userId: 8210345021 }
                }
            },
            mockBot
        );
        await BotEvents.handleMessageEvent(
            {
                message: {
                    text: "please type .help later",
                    isPrivate: true,
                    senderId: 8210345021,
                    peerId: { className: "PeerUser", userId: 8210345021 }
                }
            },
            mockBot
        );
        assert.equal(sentMessages.length, 7);
    });

    it("2. Routes legacy menu_help button directly to the Unified Help Center", async () => {
        let editedText = "";
        let editedButtons: any = null;
        await ButtonRouter.route(
            {
                data: Buffer.from("menu_help"),
                senderId: 8210345021,
                answer: async () => {},
                edit: async (opts: any) => {
                    editedText = opts.text;
                    editedButtons = opts.buttons;
                }
            },
            {} as any,
            "SamosaBot"
        );
        assert.match(editedText, /SAMOSA HELP CENTER/i);
        assert.ok(Array.isArray(editedButtons) && editedButtons.length >= 4);
    });

    it("3. Degrades gracefully when MongoDB is disconnected in TranslationService, SearchService, and stats", async () => {
        setHelpDbForTests(null);
        const lang = await TranslationService.getOrDetectUserLanguage("8210345021", "hi");
        assert.equal(lang, "hi");
        const manual = await TranslationService.setUserManualLanguage("8210345021", "hi");
        assert.equal(manual, "hi");
        const diag = await SearchService.getSearchIndexDiagnostics();
        assert.equal(diag.publishedCommands, 0);
        const stats = await fetchDocumentationDashboardStats();
        assert.equal(stats.totalCommands, 0);
        const outageMsgs: string[] = [];
        await BotEvents.handleMessageEvent({ message: { text: "/help", isPrivate: true, senderId: 8210345021, peerId: { className: "PeerUser", userId: 8210345021 } } }, { sendMessage: async (_t: any, o: any) => outageMsgs.push(o.message) } as any);
        assert.equal(outageMsgs.length, 1);
        assert.match(outageMsgs[0], /Help Center Temporarily Unavailable/i);
    });

    it("4. Enforces <= 64 UTF-8 byte Telegram callback_data limit even with long IDs", async () => {
        const longTutId = "extremely_long_custom_tutorial_identifier_exceeding_sixty_four_bytes_limit";
        const encoded = encodeSafeCallback("helptut:ans:", [longTutId, 12, "OPTION_A"]);
        assert.ok(Buffer.byteLength(encoded, "utf8") <= 64);
        const decoded = decodeSafeCallback("helptut:ans:", encoded);
        assert.deepEqual(decoded, [longTutId, "12", "OPTION_A"]);

        const screen = await renderBotTutorialStepScreen({
            userId: "8210345021",
            tutorialId: "samosa_quickstart_tutorial",
            stepIndex: 0
        });
        for (const row of screen.buttons) {
            for (const btn of row) {
                const raw = (btn as any)?.button?.data || (btn as any)?.data;
                if (raw) {
                    const bytes = Buffer.isBuffer(raw) ? raw.length : Buffer.byteLength(String(raw), "utf8");
                    assert.ok(bytes <= 64, `Callback exceeded 64 bytes: ${bytes}`);
                }
            }
        }
    });

    it("5. Uses bounded in-memory TTL deduplication fallback when Redis is unavailable and blocks incoming messages from triggering userbot .help", async () => {
        const handlers: Function[] = [];
        const edits: string[] = [];
        const mockClient: any = {
            addEventHandler: (fn: Function) => handlers.push(fn),
            sendMessage: async () => {}
        };
        attachUserClientEvents(mockClient, {
            userId: "8210345021",
            role: "OWNER",
            firstName: "Owner",
            connectedAt: new Date()
        });
        assert.equal(handlers.length, 1);

        // Incoming message from someone else must NOT trigger outgoing userbot .help
        await handlers[0]({
            message: {
                id: 1001,
                out: false,
                text: ".help",
                chatId: 12345,
                edit: async (opts: any) => edits.push(opts.text)
            }
        });
        assert.equal(edits.length, 0);

        // Outgoing .help succeeds and duplicate delivery of same msgId is deduplicated
        const outgoingEvent = {
            message: {
                id: 1002,
                out: true,
                text: ".help",
                chatId: 12345,
                peerId: 12345,
                edit: async (opts: any) => edits.push(opts.text)
            }
        };
        await handlers[0](outgoingEvent);
        await handlers[0](outgoingEvent);
        assert.equal(edits.length, 1);
        assert.match(edits[0], /SAMOSA USERBOT HELP CENTER/i);
    });

    it("6b. Blocks unauthorized callbacks on guidemgr:, cmdmgr:, and searchmgr:", async () => {
        for (const cb of ["guidemgr:home", "cmdmgr:home", "searchmgr:home"]) {
            let alerted = "";
            await ButtonRouter.route({ data: Buffer.from(cb), senderId: 999999, answer: async (o?: any) => { if (o?.message) alerted = o.message; } }, {} as any, "SamosaBot");
            assert.match(alerted, /Documentation access required/i);
        }
    });

    it("6. Emits backward-compatible health fields (alive, ok, status, ready) for app.py", async () => {
        const snap: any = await buildHealthSnapshot();
        assert.equal(snap.alive, true);
        assert.equal(snap.ok, true);
        assert.equal(snap.status, "ok");
        assert.equal(snap.ready, true);
    });
});
