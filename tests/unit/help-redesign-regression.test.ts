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
import { clearCommandFlowForTest } from "../../src/features/help/commands/command-panel";
import { clearGuideFlowForTest } from "../../src/features/help/guides/guide-panel";
import { GuideService } from "../../src/features/help/guides/guide-service";
import { extractTelegramMediaAsset, MediaService } from "../../src/features/help/media/media-service";
import { HelpCenterEngine } from "../../src/features/help/shared/help-engine";
import { BotEvents } from "../../src/telegram/bot/events";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { dispatchUserCommand } from "../../src/telegram/router/commands";
import { SpeedEngine } from "../../src/speed/engine";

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
                                    limit: (l: number) => ({ toArray: async () => rows.slice(n, n + l) }),
                                    toArray: async () => rows.slice(n)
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

describe("Samosa Help Center & Owner Panel Redesign Regression Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };

    beforeEach(() => {
        HelpCache.clearLocalForTests();
        clearCommandFlowForTest();
        clearGuideFlowForTest();
        setHelpDbForTests(createInMemoryHelpDb().db);
    });

    it("1. Interactive Category Picker assigns chosen category during Command Manager creation flow", async () => {
        await CategoryService.createCategory(owner, {
            categoryId: "analytics",
            name: "Analytics Tools",
            icon: "📊",
            order: 2
        });

        const sent: any[] = [];
        let lastEdit: any = null;
        const fakeBot: any = {
            sendMessage: async (_t: any, opts: any) => sent.push(opts)
        };
        const btnEvent = (data: string) => ({
            data: Buffer.from(data),
            senderId: owner.userId,
            getSender: async () => ({ id: owner.userId, firstName: "Shivang" }),
            answer: async () => {},
            edit: async (opts: any) => {
                lastEdit = opts;
            }
        });
        const dmMsg = (text: string) => ({
            message: {
                text,
                isPrivate: true,
                senderId: owner.userId,
                peerId: { className: "PeerUser", userId: owner.userId },
                getSender: async () => ({ id: owner.userId, firstName: "Shivang" })
            }
        });

        await ButtonRouter.route(btnEvent("cmdmgr:add:start"), fakeBot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmMsg("stats"), fakeBot);
        await BotEvents.handleMessageEvent(dmMsg("Runtime Stats"), fakeBot);
        await BotEvents.handleMessageEvent(dmMsg("Inspect runtime metrics"), fakeBot);
        await BotEvents.handleMessageEvent(dmMsg("/stats"), fakeBot);
        await BotEvents.handleMessageEvent(dmMsg("metrics"), fakeBot);

        // Choose audience -> preview includes Select Category button -> opens Category Picker
        await ButtonRouter.route(btnEvent("cmdmgr:addaud:bot"), fakeBot, "SamosaBot");
        await ButtonRouter.route(btnEvent("cmdmgr:addcatpick"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Select Category"));
        const catLabels = lastEdit.buttons.flat().map((b: any) => b.text);
        assert.ok(catLabels.some((l: string) => l.includes("Analytics Tools")));

        // Pick "analytics" category -> renders preview -> save published
        await ButtonRouter.route(btnEvent("cmdmgr:addcat:analytics"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("analytics"));

        await ButtonRouter.route(btnEvent("cmdmgr:addsave:PUBLISHED"), fakeBot, "SamosaBot");
        const created = await CommandService.getCommand("stats");
        assert.equal(created?.categoryId, "analytics");
        assert.equal(created?.status, "PUBLISHED");
    });

    it("2. DmFlowCoordinator cancels stale Command Manager flow when switching to Guide Editor", async () => {
        const sent: any[] = [];
        const fakeBot: any = {
            sendMessage: async (_t: any, opts: any) => sent.push(opts)
        };
        const btnEvent = (data: string) => ({
            data: Buffer.from(data),
            senderId: owner.userId,
            getSender: async () => ({ id: owner.userId, firstName: "Shivang" }),
            answer: async () => {},
            edit: async () => {}
        });

        // Start adding a command, then immediately switch to creating a guide
        await ButtonRouter.route(btnEvent("cmdmgr:add:start"), fakeBot, "SamosaBot");
        await ButtonRouter.route(btnEvent("guidemgr:create"), fakeBot, "SamosaBot");

        await BotEvents.handleMessageEvent(
            {
                message: {
                    text: "fresh_guide",
                    isPrivate: true,
                    senderId: owner.userId,
                    peerId: { className: "PeerUser", userId: owner.userId },
                    getSender: async () => ({ id: owner.userId, firstName: "Shivang" })
                }
            },
            fakeBot
        );

        // Guide flow captured "fresh_guide" and asked for Guide Title (Command flow did NOT intercept)
        assert.ok(sent.at(-1)?.message.includes("Guide Title"));
    });

    it("3. Captures native GramJS MTProto video & photo refs for Bot playback and refreshes expired references", async () => {
        const fakeVideoMsg = {
            id: 777,
            media: {
                className: "MessageMediaDocument",
                document: {
                    id: "5544332211",
                    accessHash: "9988776655",
                    fileReference: Buffer.from("initial_ref"),
                    mimeType: "video/mp4",
                    size: 102400,
                    attributes: [{ className: "DocumentAttributeVideo", duration: 12, w: 1280, h: 720 }]
                }
            }
        };

        const extracted = extractTelegramMediaAsset(fakeVideoMsg, "bot", owner.userId);
        assert.equal(extracted?.assetType, "video");
        assert.equal(extracted?.botFileId, undefined);
        assert.equal(extracted?.botFileRef?.telegramId, "5544332211");
        assert.equal(extracted?.botFileRef?.sourceMessageId, 777);

        const asset = await MediaService.registerMedia(owner, {
            mediaId: "intro_video",
            name: "Intro Walkthrough",
            assetType: extracted!.assetType,
            botFileRef: extracted!.botFileRef,
            mimeType: extracted!.mimeType
        });

        let calls = 0;
        const mockBotClient: any = {
            sendFile: async (_target: any, opts: any) => {
                calls++;
                if (calls === 1) {
                    throw new Error("FILE_REFERENCE_EXPIRED");
                }
                assert.equal(opts.supportsStreaming, true);
            },
            getMessages: async () => [
                {
                    id: 777,
                    media: {
                        className: "MessageMediaDocument",
                        document: {
                            id: "5544332211",
                            accessHash: "9988776655",
                            fileReference: Buffer.from("refreshed_ref"),
                            mimeType: "video/mp4",
                            attributes: [{ className: "DocumentAttributeVideo" }]
                        }
                    }
                }
            ]
        };

        const ok = await MediaService.deliverMediaWithFallback({
            client: mockBotClient,
            target: owner.userId,
            platform: "bot",
            media: asset
        });
        assert.equal(ok, true);
        assert.equal(calls, 2);
    });

    it("4. Hides empty platform categories and serves /faq & .faq directly", async () => {
        await CategoryService.createCategory(owner, {
            categoryId: "userbot_only_cat",
            name: "Userbot Only",
            order: 1
        });
        await CategoryService.createCategory(owner, {
            categoryId: "bot_cat",
            name: "Bot Commands",
            order: 2
        });
        await CommandService.createCommand(owner, {
            commandKey: "botping",
            commandName: "Bot Ping",
            shortDescription: "Ping on bot",
            categoryId: "bot_cat",
            targetAudience: "bot",
            syntax: "/botping",
            status: "PUBLISHED"
        });
        await GuideService.createGuide(owner, {
            guideId: "faq_guide",
            title: "Getting Started FAQ",
            intro: "Common questions",
            blocks: [
                {
                    type: "faq",
                    title: "How do I open Help?",
                    content: "Send /help in Bot DM or .help in Userbot."
                }
            ],
            status: "PUBLISHED"
        });

        const botCats = await HelpCenterEngine.listCategories({ platform: "bot", languageCode: "en" });
        assert.equal(botCats.length, 1);
        assert.equal(botCats[0].categoryId, "bot_cat");

        const sent: any[] = [];
        await BotEvents.handleMessageEvent(
            {
                message: {
                    text: "/faq",
                    isPrivate: true,
                    senderId: "7001",
                    peerId: { className: "PeerUser", userId: "7001" }
                }
            },
            { sendMessage: async (_t: any, opts: any) => sent.push(opts) } as any
        );
        assert.equal(sent.length, 1);
        assert.ok(sent[0].message.includes("How do I open Help?"));

        let userbotOutput = "";
        const mockUserClient: any = {
            editMessage: async (_chat: any, opts: any) => {
                userbotOutput = opts.text;
            },
            sendMessage: async (_chat: any, opts: any) => {
                userbotOutput = opts.message;
            }
        };
        const mockUserMsg: any = {
            id: 1,
            chatId: owner.userId,
            peerId: { className: "PeerUser", userId: owner.userId },
            text: ".faq",
            out: true,
            edit: async (opts: any) => {
                userbotOutput = opts.text;
            }
        };
        const mockIdentity: any = {
            userId: owner.userId,
            role: "OWNER",
            firstName: "Shivang",
            connectedAt: new Date()
        };
        await dispatchUserCommand(mockUserMsg, mockUserClient, mockIdentity, process.hrtime.bigint());
        await new Promise((r) => setTimeout(r, 40));
        assert.ok(userbotOutput.includes("Frequently Asked Questions") || userbotOutput.includes("How do I open Help?"));
    });

    it("5. Renders upgraded /panel live metrics + quick actions and /help Quick Start screen", async () => {
        const sent: any[] = [];
        let lastEdit: any = null;
        const fakeBot: any = {
            sendMessage: async (_target: any, opts: any) => {
                sent.push(opts);
            }
        };
        const ownerEvent = (text: string) => ({
            message: {
                text,
                isPrivate: true,
                senderId: owner.userId,
                peerId: { className: "PeerUser", userId: owner.userId },
                getSender: async () => ({ id: owner.userId, firstName: "Shivang", langCode: "en" })
            }
        });
        const btnEvent = (data: string) => ({
            data: Buffer.from(data),
            senderId: owner.userId,
            getSender: async () => ({ id: owner.userId, firstName: "Shivang", langCode: "en" }),
            answer: async () => {},
            edit: async (opts: any) => {
                lastEdit = opts;
            }
        });

        await BotEvents.handleMessageEvent(ownerEvent("/panel"), fakeBot);
        assert.equal(sent.length, 1);
        assert.ok(sent[0].message.includes("Samosa Owner Control Panel"));
        assert.ok(sent[0].message.includes("Active Userbots:"));
        const panelLabels = sent[0].buttons.flat().map((b: any) => b.text);
        assert.ok(panelLabels.some((t: string) => t.includes("DM /start Manager")));
        assert.ok(panelLabels.some((t: string) => t.includes("Sync Built-in Docs")));

        await BotEvents.handleMessageEvent(ownerEvent("/help"), fakeBot);
        assert.equal(sent.length, 2);
        assert.ok(sent[1].message.includes("SAMOSA HELP CENTER"));
        assert.ok(sent[1].message.includes("Live Catalog"));
        const helpLabels = sent[1].buttons.flat().map((b: any) => b.text);
        assert.ok(helpLabels.some((t: string) => t.includes("Quick Start")));

        await ButtonRouter.route(btnEvent("helpcenter:quickstart"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Quick Start") || lastEdit?.text.includes("Getting Started"));
    });
});
