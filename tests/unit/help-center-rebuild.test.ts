import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";
process.env.OWNER_IDS = "8210345021";

import { setHelpDbForTests } from "../../src/features/help/help.collections";
import { HelpDocRepo } from "../../src/features/help/help.doc-repo";
import { FaqRepo } from "../../src/features/help/help.faq-repo";
import { HelpFlowStore } from "../../src/features/help/help.flow-store";
import { registerAllFeatures } from "../../src/features/register";
import { SpeedEngine } from "../../src/speed/engine";
import { BotEvents } from "../../src/telegram/bot/events";
import { ButtonRouter } from "../../src/telegram/router/buttons";

registerAllFeatures();

function createInMemoryDb() {
    const store = new Map<string, any[]>();
    const list = (name: string) => {
        if (!store.has(name)) store.set(name, []);
        return store.get(name)!;
    };
    const matches = (doc: any, filter: any) =>
        Object.entries(filter || {}).every(([k, v]) => doc[k] === v);

    return {
        collection: (name: string) => ({
            createIndex: async () => {},
            findOne: async (filter: any) => list(name).find((d) => matches(d, filter)) || null,
            find: (filter: any) => ({
                toArray: async () => list(name).filter((d) => matches(d, filter))
            }),
            insertOne: async (doc: any) => {
                list(name).push({ ...doc });
                return { insertedId: doc.docId || doc.questionId || doc.userId };
            },
            updateOne: async (filter: any, update: any, opts?: any) => {
                const rows = list(name);
                const idx = rows.findIndex((d) => matches(d, filter));
                if (idx >= 0) {
                    if (update.$set) rows[idx] = { ...rows[idx], ...update.$set };
                    return { modifiedCount: 1 };
                }
                if (opts?.upsert && update.$set) {
                    rows.push({ ...update.$set });
                    return { upsertedCount: 1 };
                }
                return { modifiedCount: 0 };
            },
            deleteOne: async (filter: any) => {
                const rows = list(name);
                const idx = rows.findIndex((d) => matches(d, filter));
                if (idx >= 0) {
                    rows.splice(idx, 1);
                    return { deletedCount: 1 };
                }
                return { deletedCount: 0 };
            }
        })
    } as any;
}

describe("Samosa Help Center & Owner Documentation Manager — Complete Rebuild Suite", () => {
    const ownerId = "8210345021";
    const userA = "100001";
    const userB = "100002";

    beforeEach(() => {
        HelpFlowStore.clearAllForTests();
        setHelpDbForTests(createInMemoryDb());
    });

    function dmEvent(senderId: string, text: string, media?: any) {
        return {
            message: {
                id: Math.floor(Math.random() * 100000),
                text,
                media,
                isPrivate: true,
                senderId,
                peerId: { className: "PeerUser", userId: senderId },
                getSender: async () => ({ id: senderId, firstName: "Tester" })
            }
        };
    }

    function btnEvent(senderId: string, data: string, onEdit: (opts: any) => void) {
        return {
            data: Buffer.from(data),
            senderId,
            getSender: async () => ({ id: senderId, firstName: "Tester" }),
            answer: async () => {},
            edit: async (opts: any) => onEdit(opts)
        };
    }

    it("1. Help & Guide displays ONLY the exact 5 options (Search, Bot, Userbot, FAQs, Back)", async () => {
        const sent: any[] = [];
        const bot: any = { sendMessage: async (_t: any, o: any) => sent.push(o) };

        await BotEvents.handleMessageEvent(dmEvent(userA, "/help"), bot);
        assert.equal(sent.length, 1);
        const labels = sent[0].buttons.flat().map((b: any) => b.text);
        assert.deepEqual(labels, ["🔎 Search", "🤖 Bot", "⚡ Userbot", "❓ FAQs", "🔙 Back"]);
    });

    it("2-6. Search detects Bot-only, Userbot-only, dual-platform commands, unpublished commands, and unknown commands", async () => {
        const sent: any[] = [];
        let lastEdit: any = null;
        const bot: any = { sendMessage: async (_t: any, o: any) => sent.push(o) };

        SpeedEngine.registry.register({
            name: ".unpubtest",
            mode: "INSTANT",
            requiredRole: "USER",
            description: "Test",
            handler: async () => {}
        });

        await HelpDocRepo.addButton("bot", "/start");
        await HelpDocRepo.addButton("userbot", ".afk");
        await HelpDocRepo.addButton("bot", "/ping");
        await HelpDocRepo.addButton("userbot", ".ping");

        await ButtonRouter.route(btnEvent(userA, "help:search", (o) => (lastEdit = o)), bot, "SamosaBot");
        assert.ok(lastEdit.text.includes("Send any command which you want to understand."));
        await BotEvents.handleMessageEvent(dmEvent(userA, "PING"), bot);
        const dualLabels = sent.at(-1).buttons.flat().map((b: any) => b.text);
        assert.ok(dualLabels.includes("/ping — Bot"));
        assert.ok(dualLabels.includes(".ping — Userbot"));

        await ButtonRouter.route(btnEvent(userA, "help:search", (o) => (lastEdit = o)), bot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmEvent(userA, "start"), bot);
        assert.ok(sent.at(-1).buttons.flat().some((b: any) => b.text === "/start — Bot"));

        await ButtonRouter.route(btnEvent(userA, "help:search", (o) => (lastEdit = o)), bot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmEvent(userA, "#afk"), bot);
        assert.ok(sent.at(-1).buttons.flat().some((b: any) => b.text === ".afk — Userbot"));

        await ButtonRouter.route(btnEvent(userA, "help:search", (o) => (lastEdit = o)), bot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmEvent(userA, "unpubtest"), bot);
        assert.ok(sent.at(-1).message.includes("Documentation Not Published"));

        await ButtonRouter.route(btnEvent(userA, "help:search", (o) => (lastEdit = o)), bot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmEvent(userA, "nonexistentxyz"), bot);
        assert.ok(sent.at(-1).message.includes("This command not found"));
        assert.ok(sent.at(-1).message.includes("Contact for any help: @OG_the_OG"));
    });

    it("7-14. Bot & Userbot 7x3=21 matrices, Empty slots, 22nd entry next page, Explanation, Video delivery, Missing video, Back", async () => {
        const sent: any[] = [];
        let lastEdit: any = null;
        const bot: any = {
            sendMessage: async (_t: any, o: any) => sent.push(o),
            sendFile: async (_t: any, o: any) => sent.push(o)
        };

        for (let i = 1; i <= 22; i++) {
            await HelpDocRepo.addButton("bot", `/cmd${i}`);
        }
        await HelpDocRepo.addButton("userbot", ".ub1");

        await ButtonRouter.route(btnEvent(userA, "help:bot:0", (o) => (lastEdit = o)), bot, "SamosaBot");
        assert.equal(lastEdit.buttons.length, 9);
        assert.equal(lastEdit.buttons.slice(0, 7).flat().length, 21);
        assert.equal(lastEdit.buttons[7][0].text, "⬅️ Previous");
        assert.equal(lastEdit.buttons[7][1].text, "Next ➡️");
        assert.equal(lastEdit.buttons[8][0].text, "🔙 Back");

        await ButtonRouter.route(btnEvent(userA, "help:bot:1", (o) => (lastEdit = o)), bot, "SamosaBot");
        const p1Matrix = lastEdit.buttons.slice(0, 7).flat();
        assert.equal(p1Matrix.length, 21);
        assert.equal(p1Matrix[0].text, "/cmd22");
        assert.equal(p1Matrix[1].text, "Empty");
        assert.equal(p1Matrix[1].data.toString(), "help:noop");

        await ButtonRouter.route(btnEvent(userA, "help:userbot:0", (o) => (lastEdit = o)), bot, "SamosaBot");
        assert.ok(lastEdit.text.includes("Both (.) and (#) prefixes work the same"));
        assert.equal(lastEdit.buttons.slice(0, 7).flat().length, 21);
        assert.equal(lastEdit.buttons[0][0].text, ".ub1");

        const docs = await HelpDocRepo.listSectionDocs("bot", true);
        const cmd1 = docs[0];
        await HelpDocRepo.updateExplanation(cmd1.docId, "Starts the bot cleanly.");

        await ButtonRouter.route(btnEvent(userA, `help:vid:bot:${cmd1.docId}`, () => {}), bot, "SamosaBot");
        assert.ok(sent.at(-1).message.includes("Currently unavailable"));
        assert.ok(sent.at(-1).message.includes("Ask @OG_the_OG"));

        await HelpDocRepo.updateVideo(cmd1.docId, {
            assetType: "video",
            botFileId: "BAACAgIAAxkBAAIBotVideoFileId",
            telegramId: "12345",
            accessHash: "67890",
            fileReferenceBase64: "AQID"
        });
        await ButtonRouter.route(btnEvent(userA, `help:doc:bot:${cmd1.docId}:0`, (o) => (lastEdit = o)), bot, "SamosaBot");
        assert.ok(lastEdit.text.includes("Starts the bot cleanly."));
        assert.ok(lastEdit.buttons.flat().some((b: any) => b.text === "🎥 Video"));
        assert.equal(lastEdit.buttons.at(-1)[0].data.toString(), "help:bot:0");

        const editBeforeVid = lastEdit.text;
        await ButtonRouter.route(btnEvent(userA, `help:vid:bot:${cmd1.docId}`, (o) => (lastEdit = o)), bot, "SamosaBot");
        assert.equal(lastEdit.text, editBeforeVid);
        assert.equal(sent.at(-1).file, "BAACAgIAAxkBAAIBotVideoFileId");
    });

    it("15-21. User FAQ submission, 10-per-page pagination, Owner answering/editing, deletion shifting without mismatch, and Block/Unblock", async () => {
        const sent: any[] = [];
        let lastEdit: any = null;
        const bot: any = { sendMessage: async (_t: any, o: any) => sent.push(o) };

        for (let i = 1; i <= 12; i++) {
            const author = i === 3 ? userB : userA;
            await FaqRepo.submitQuestion(author, `Question number ${i}?`);
        }

        await ButtonRouter.route(btnEvent(userA, "help:faqs:0", (o) => (lastEdit = o)), bot, "SamosaBot");
        assert.ok(lastEdit.text.includes("Q1. Question number 1?"));
        assert.ok(lastEdit.text.includes("A. Not Answered"));
        assert.ok(lastEdit.text.includes("Q10. Question number 10?"));
        assert.ok(!lastEdit.text.includes("Q11."));

        await ButtonRouter.route(btnEvent(userA, "help:faqs:1", (o) => (lastEdit = o)), bot, "SamosaBot");
        assert.ok(lastEdit.text.includes("Q11. Question number 11?"));
        assert.ok(lastEdit.text.includes("Q12. Question number 12?"));

        await ButtonRouter.route(btnEvent(ownerId, "docmgr:faqs:answer:start", (o) => (lastEdit = o)), bot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmEvent(ownerId, "3"), bot);
        await BotEvents.handleMessageEvent(dmEvent(ownerId, "Answer for original Q3"), bot);

        await ButtonRouter.route(btnEvent(ownerId, "docmgr:faqs:answer:start", (o) => (lastEdit = o)), bot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmEvent(ownerId, "4"), bot);
        await BotEvents.handleMessageEvent(dmEvent(ownerId, "Answer for original Q4"), bot);

        await ButtonRouter.route(btnEvent(ownerId, "docmgr:faqs:delete", (o) => (lastEdit = o)), bot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmEvent(ownerId, "3"), bot);

        const q3AfterDelete = await FaqRepo.getByVisibleNumber(3);
        assert.equal(q3AfterDelete?.record.questionText, "Question number 4?");
        assert.equal(q3AfterDelete?.record.answerText, "Answer for original Q4");

        await ButtonRouter.route(btnEvent(ownerId, "docmgr:faqs:block", (o) => (lastEdit = o)), bot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmEvent(ownerId, "1"), bot);

        await ButtonRouter.route(btnEvent(userA, "help:faqs:0", (o) => (lastEdit = o)), bot, "SamosaBot");
        assert.ok(!lastEdit.buttons.flat().some((b: any) => b.text.includes("Add Question")));
        await assert.rejects(() => FaqRepo.submitQuestion(userA, "Blocked attempt"));

        await ButtonRouter.route(btnEvent(ownerId, "docmgr:faqs:unblock", (o) => (lastEdit = o)), bot, "SamosaBot");
        await BotEvents.handleMessageEvent(dmEvent(ownerId, userA), bot);
        assert.ok(sent.at(-1).message.includes("Now this user can use Add Question."));

        await ButtonRouter.route(btnEvent(userA, "help:faqs:0", (o) => (lastEdit = o)), bot, "SamosaBot");
        assert.ok(lastEdit.buttons.flat().some((b: any) => b.text.includes("Add Question")));
    });

    it("22-23. Non-owners are blocked from /panel & docmgr, and Owner /panel renders exact 5 modules", async () => {
        const sent: any[] = [];
        let alertMsg = "";
        const bot: any = { sendMessage: async (_t: any, o: any) => sent.push(o) };

        await BotEvents.handleMessageEvent(dmEvent(userA, "/panel"), bot);
        assert.ok(sent.at(-1).message.includes("Permission denied"));

        await ButtonRouter.route(
            {
                data: Buffer.from("docmgr:home"),
                senderId: userA,
                getSender: async () => ({ id: userA, firstName: "User" }),
                answer: async (a: any) => {
                    alertMsg = a?.message || "";
                }
            },
            bot,
            "SamosaBot"
        );
        assert.ok(alertMsg.includes("Permission denied"));

        await BotEvents.handleMessageEvent(dmEvent(ownerId, "/panel"), bot);
        const panelLabels = sent.at(-1).buttons.flat().map((b: any) => b.text);
        assert.deepEqual(panelLabels, [
            "📊 Overview",
            "👥 User Management",
            "📚 Documentation Manager",
            "🗄️ Database Management",
            "❌ Close Panel"
        ]);
    });
});

