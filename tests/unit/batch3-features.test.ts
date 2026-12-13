import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { Api } from "telegram";
import { ENV, loadEnv } from "../../src/config/env";
import { PostgresStore } from "../../src/data/postgres/client";
import { operationsPostgresRepo } from "../../src/data/postgres/repos/operations.repo";
import { registerAllFeatures } from "../../src/features/register";
import { buildGroupStartResponse, toGroupStartStylizedText } from "../../src/features/menus/group-start";
import { setRuntimeBotUsername } from "../../src/telegram/bot/links";
import { parseIstDateTimeToEpoch } from "../../src/features/tasks/scheduler";
import { activeTagLoops } from "../../src/features/groups/moderation";
import {
    buildDmuiMainMenu,
    DMUI_MEDIA_PROMPT,
    DMUI_TEXT_PROMPT
} from "../../src/features/panel/dmui";
import {
    clearDmuiFlow,
    getActiveDmuiFlow,
    getDmStartConfig,
    resetLocalDmuiConfigCache,
    saveDmStartConfig,
    startDmuiFlow
} from "../../src/features/panel/dmui.storage";
import { renderDmStartText, validateDmStartText } from "../../src/features/panel/dmui.formatter";
import { BotEvents } from "../../src/telegram/bot/events";
import { dispatchUserCommand } from "../../src/telegram/router/commands";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { UserAccounts } from "../../src/telegram/user/accounts";
import { SpeedEngine } from "../../src/speed/engine";
import { SessionIdentity } from "../../src/telegram/types";

registerAllFeatures();

const testIdentity: SessionIdentity = {
    userId: "9001",
    firstName: "Operator",
    role: "USER",
    connectedAt: new Date()
};

function makeBotRecorder() {
    const sentMessages: Array<{ target: any; opts: any }> = [];
    const sentFiles: Array<{ target: any; opts: any }> = [];
    const editedMessages: Array<{ target: any; opts: any }> = [];

    const bot: any = {
        sendMessage: async (target: any, opts: any) => {
            sentMessages.push({ target, opts });
            return { id: sentMessages.length };
        },
        sendFile: async (target: any, opts: any) => {
            sentFiles.push({ target, opts });
            return { id: sentFiles.length };
        },
        editMessage: async (target: any, opts: any) => {
            editedMessages.push({ target, opts });
        }
    };

    return { bot, sentMessages, sentFiles, editedMessages };
}

function extractButtonLabels(buttons: any): string[] {
    if (!Array.isArray(buttons)) return [];
    return buttons.flat().map((b: any) => String(b?.text || ""));
}

describe("Samosa Phase 6 Batch 3 — Group Moderation, Tasks & DM /start Message Manager", () => {
    beforeEach(async () => {
        if (!ENV.OWNER_IDS.includes("9001")) {
            ENV.OWNER_IDS.push("9001");
        }
        await clearDmuiFlow("9001");
        await saveDmStartConfig({
            media: null,
            text: null,
            updatedAt: new Date().toISOString(),
            updatedBy: "test_reset"
        });
    });

    it("converts IST (UTC+5:30) date and time strings accurately to UTC epoch", () => {
        const parsed = parseIstDateTimeToEpoch("05/12/2026", "15:30");
        const expectedUtc = Math.floor(Date.UTC(2026, 11, 5, 10, 0) / 1000);
        assert.equal(parsed, expectedUtc);
        assert.equal(parseIstDateTimeToEpoch("invalid", "10:00"), null);
    });

    it("stops active .tagall loops via .stop command", async () => {
        activeTagLoops.set("-100123456", true);
        const edits: string[] = [];
        const msg: any = {
            text: ".stop",
            chatId: "-100123456",
            peerId: { channelId: 123456 },
            edit: async (opts: { text: string }) => {
                edits.push(opts.text);
            }
        };

        await dispatchUserCommand(msg, {} as any, testIdentity, SpeedEngine.telemetry.nowNs());
        assert.equal(activeTagLoops.get("-100123456"), false);
        assert.ok(edits[0]?.includes("Tagging sequence stopped"));
    });

    it("enforces owner-only and private-DM-only access for /dmui and renders exact Media and Text buttons", async () => {
        const menu = buildDmuiMainMenu();
        const flatButtons = menu.buttons.flat();
        assert.equal(flatButtons.length, 2);
        assert.equal(flatButtons[0].text, "Media");
        assert.equal(flatButtons[1].text, "Text");

        // Non-owner rejected in DM
        const nonOwnerRec = makeBotRecorder();
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 1,
                    text: "/dmui",
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "8888" },
                    senderId: "8888"
                }
            },
            nonOwnerRec.bot
        );
        assert.ok(nonOwnerRec.sentMessages[0]?.opts.message.includes("Permission denied"));

        // Owner rejected in group and channel
        const groupRec = makeBotRecorder();
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 2,
                    text: "/dmui",
                    isGroup: true,
                    peerId: { className: "PeerChat", chatId: "555" },
                    senderId: "9001"
                }
            },
            groupRec.bot
        );
        assert.ok(groupRec.sentMessages[0]?.opts.message.includes("available only in the owner's private DM"));

        const channelRec = makeBotRecorder();
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 3,
                    text: "/dmui",
                    isChannel: true,
                    peerId: { className: "PeerChannel", channelId: "777" },
                    senderId: "9001"
                }
            },
            channelRec.bot
        );
        assert.ok(channelRec.sentMessages[0]?.opts.message.includes("available only in the owner's private DM"));

        // Old DMUI routes are completely removed
        assert.equal(ButtonRouter.resolveHandler("open_dmui"), undefined);
        let oldCallbackEdited = false;
        await ButtonRouter.route(
            {
                data: Buffer.from("dmui:view:telemetry"),
                senderId: "9001",
                answer: async () => {},
                edit: async () => {
                    oldCallbackEdited = true;
                }
            },
            {} as any,
            "SamosaBot"
        );
        assert.equal(oldCallbackEdited, false);

        // Non-owner callback rejected
        let nonOwnerAlert = "";
        await ButtonRouter.route(
            {
                data: Buffer.from("dmui:media"),
                senderId: "8888",
                answer: async (opts: any) => {
                    nonOwnerAlert = opts?.message || "";
                }
            },
            {} as any,
            "SamosaBot"
        );
        assert.ok(nonOwnerAlert.includes("Permission denied"));
    });

    it("renders supported DM /start tags, reflects per-user connection status, removes balance/kills, and restores user buttons", async () => {
        const rec = makeBotRecorder();
        let editedPrompt = "";
        await ButtonRouter.route(
            {
                data: Buffer.from("dmui:text"),
                senderId: "9001",
                messageId: 40,
                answer: async () => {},
                edit: async (opts: { text: string }) => {
                    editedPrompt = opts.text;
                }
            },
            rec.bot,
            "SamosaBot"
        );
        assert.equal(editedPrompt, DMUI_TEXT_PROMPT);
        assert.ok(!editedPrompt.includes("{balance}"));
        assert.ok(!editedPrompt.includes("{kills}"));
        assert.ok(editedPrompt.includes('"{mention}"'));
        assert.ok(editedPrompt.includes('"{first_name}"'));
        assert.ok(editedPrompt.includes('"{id}"'));
        assert.ok(editedPrompt.includes('"{username}"'));
        assert.ok(editedPrompt.includes('"{status}"'));

        // Unclosed formatting tag is rejected and flow remains active
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 41,
                    text: "Hello {b}unclosed",
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "9001" },
                    senderId: "9001"
                }
            },
            rec.bot
        );
        assert.ok(rec.sentMessages.at(-1)?.opts.message.includes("Unclosed formatting tag"));
        assert.ok(await getActiveDmuiFlow("9001"));

        // Valid template with all supported tags is saved and flow is cleared
        const template =
            "Hi {mention} ({first_name})! {b}ID:{/b} {c}{id}{/c} | {q}User: {username} | Status: {status}{/q}";
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 42,
                    text: template,
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "9001" },
                    senderId: "9001"
                }
            },
            rec.bot
        );
        assert.equal(await getActiveDmuiFlow("9001"), null);
        const saved = await getDmStartConfig();
        assert.equal(saved.text, template);

        // Safe runtime rendering escapes malicious tag syntax inside user first_name and defaults missing username to "None"
        const renderedDisconnected = renderDmStartText(template, {
            userId: "12345",
            firstName: "Alice {/b}{q}",
            username: undefined,
            isConnected: false
        });
        assert.equal(
            renderedDisconnected.text,
            "Hi Alice  (Alice )! ID: 12345 | User: None | Status: Disconnected"
        );
        assert.ok(renderedDisconnected.entities.some((e) => e instanceof Api.MessageEntityBold));
        assert.ok(renderedDisconnected.entities.some((e) => e instanceof Api.MessageEntityCode));
        assert.ok(renderedDisconnected.entities.some((e) => e instanceof Api.MessageEntityBlockquote));
        assert.ok(renderedDisconnected.entities.some((e) => e instanceof Api.MessageEntityMentionName));

        // {balance} and {kills} are no longer replaced
        const legacyTagsTest = renderDmStartText("B:{balance} K:{kills} S:{status}", {
            userId: "12345",
            firstName: "Alice",
            username: "alice",
            isConnected: true
        });
        assert.equal(legacyTagsTest.text, "B:{balance} K:{kills} S:Connected");

        // Private /start reflects per-user connection status and preserves all user-facing dashboard buttons
        const origIsConnected = UserAccounts.isUserConnected.bind(UserAccounts);
        (UserAccounts as any).isUserConnected = (uid: string) => uid === "7008";

        try {
            const disconnectedStartRec = makeBotRecorder();
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        id: 43,
                        text: "/start",
                        isPrivate: true,
                        peerId: { className: "PeerUser", userId: "7007" },
                        senderId: "7007",
                        getSender: async () => ({ id: "7007", firstName: "Bob" })
                    }
                },
                disconnectedStartRec.bot
            );
            assert.equal(disconnectedStartRec.sentMessages.length, 1);
            assert.equal(
                disconnectedStartRec.sentMessages[0].opts.message,
                "Hi Bob (Bob)! ID: 7007 | User: None | Status: Disconnected"
            );
            const discLabels = extractButtonLabels(disconnectedStartRec.sentMessages[0].opts.buttons);
            assert.deepEqual(discLabels, ["Connect 🧸", "📖 Help & Guide", "💎 Invite & Earn", "⚙️ Settings", "👤 Profile", "🌐 More"]);

            const connectedStartRec = makeBotRecorder();
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        id: 44,
                        text: "/start",
                        isPrivate: true,
                        peerId: { className: "PeerUser", userId: "7008" },
                        senderId: "7008",
                        getSender: async () => ({ id: "7008", firstName: "Sara", username: "sara_dev" })
                    }
                },
                connectedStartRec.bot
            );
            assert.equal(connectedStartRec.sentMessages.length, 1);
            assert.equal(
                connectedStartRec.sentMessages[0].opts.message,
                "Hi Sara (Sara)! ID: 7008 | User: @sara_dev | Status: Connected"
            );
            const connLabels = extractButtonLabels(connectedStartRec.sentMessages[0].opts.buttons);
            assert.equal(connLabels[0], "🟢 Manage Session");
            assert.equal(connLabels.length, 6);

            // Existing user-facing button callback still works
            let helpEdited = "";
            const helpRouted = await ButtonRouter.route(
                {
                    data: Buffer.from("menu_help"),
                    senderId: "7008",
                    answer: async () => {},
                    edit: async (opts: { text: string }) => {
                        helpEdited = opts.text;
                    }
                },
                {} as any,
                "SamosaBot"
            );
            assert.equal(helpRouted, true);
            assert.ok(helpEdited.includes("SAMOSA HELP CENTER") || helpEdited.includes("Help Center Temporarily Unavailable"));
        } finally {
            (UserAccounts as any).isUserConnected = origIsConnected;
        }

        // /default outside text flow is ignored; inside text flow it restores default greeting
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 45,
                    text: "/default",
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "9001" },
                    senderId: "9001"
                }
            },
            rec.bot
        );
        assert.equal((await getDmStartConfig()).text, template);

        await ButtonRouter.route(
            {
                data: Buffer.from("dmui:text"),
                senderId: "9001",
                answer: async () => {},
                edit: async () => {}
            },
            rec.bot,
            "SamosaBot"
        );
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 46,
                    text: "/default",
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "9001" },
                    senderId: "9001"
                }
            },
            rec.bot
        );
        assert.equal((await getDmStartConfig()).text, null);
    });

    it("saves supported media types, dispatches on private /start with user buttons, and keeps group/channel /start isolated", async () => {
        const rec = makeBotRecorder();
        let promptShown = "";
        await ButtonRouter.route(
            {
                data: Buffer.from("dmui:media"),
                senderId: "9001",
                answer: async () => {},
                edit: async (opts: { text: string }) => {
                    promptShown = opts.text;
                }
            },
            rec.bot,
            "SamosaBot"
        );
        assert.equal(promptShown, DMUI_MEDIA_PROMPT);

        // Unsupported plain text keeps media flow active
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 50,
                    text: "not a media file",
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "9001" },
                    senderId: "9001"
                }
            },
            rec.bot
        );
        assert.ok(rec.sentMessages.at(-1)?.opts.message.includes("Unsupported media type"));
        assert.ok(await getActiveDmuiFlow("9001"));

        // Captionless photo is captured and saved
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 51,
                    text: "",
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "9001" },
                    senderId: "9001",
                    media: {
                        className: "MessageMediaPhoto",
                        photo: {
                            id: "999888777",
                            accessHash: "1122334455",
                            fileReference: Buffer.from("ref_bytes")
                        }
                    }
                }
            },
            rec.bot
        );
        assert.equal(await getActiveDmuiFlow("9001"), null);
        const cfgAfterPhoto = await getDmStartConfig();
        assert.equal(cfgAfterPhoto.media?.mediaType, "photo");
        assert.equal(cfgAfterPhoto.media?.telegramId, "999888777");

        // Private /start sends the saved photo WITH user-facing buttons
        const startRec = makeBotRecorder();
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 52,
                    text: "/start",
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "7007" },
                    senderId: "7007",
                    getSender: async () => ({ id: "7007", firstName: "Bob" })
                }
            },
            startRec.bot
        );
        assert.equal(startRec.sentFiles.length, 1);
        assert.equal(extractButtonLabels(startRec.sentFiles[0].opts.buttons).length, 6);

        // Sticker + configured text sends sticker and text (with user-facing buttons) as two separate messages
        await saveDmStartConfig({
            media: {
                mediaType: "sticker",
                supportsCaption: false,
                telegramId: "444333222",
                accessHash: "99887766",
                fileReferenceBase64: Buffer.from("sticker_ref").toString("base64")
            },
            text: "Hello {first_name}",
            updatedAt: new Date().toISOString(),
            updatedBy: "9001"
        });
        const comboRec = makeBotRecorder();
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 53,
                    text: "/start",
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "7007" },
                    senderId: "7007",
                    getSender: async () => ({ id: "7007", firstName: "Bob" })
                }
            },
            comboRec.bot
        );
        assert.equal(comboRec.sentFiles.length, 1);
        assert.equal(comboRec.sentFiles[0].opts.caption, "");
        assert.equal(comboRec.sentMessages.length, 1);
        assert.equal(comboRec.sentMessages[0].opts.message, "Hello Bob");
        assert.equal(extractButtonLabels(comboRec.sentMessages[0].opts.buttons).length, 6);

        // Group and channel /start remain completely unaffected by DM configuration
        const groupStartRec = makeBotRecorder();
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 54,
                    text: "/start",
                    isGroup: true,
                    peerId: { className: "PeerChat", chatId: "555" },
                    senderId: "7007",
                    getSender: async () => ({ id: "7007", firstName: "Bob" })
                }
            },
            groupStartRec.bot
        );
        assert.equal(groupStartRec.sentFiles.length, 0);
        assert.equal(
            groupStartRec.sentMessages[0]?.opts.message,
            "𝙷𝖾ᥣᥣⱺ, 𝙱ⱺ𝖻 💕\n\n𝚂𝗍α𝗋𝗍 α 𝙳𝙼 𝗍ⱺ υ𝗌𝖾 αᥣᥣ 𝗍ɦ𝖾 𝖿𝖾α𝗍υ𝗋𝖾𝗌."
        );
        assert.equal(groupStartRec.sentMessages[0]?.opts.formattingEntities?.[0]?.className, "MessageEntityBlockquote");

        const channelStartRec = makeBotRecorder();
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 55,
                    text: "/start",
                    isChannel: true,
                    peerId: { className: "PeerChannel", channelId: "777" }
                }
            },
            channelStartRec.bot
        );
        assert.equal(channelStartRec.sentFiles.length, 0);
        assert.ok(channelStartRec.sentMessages[0]?.opts.message.includes("Start a DM with the bot"));
    });

    it("safely handles cancellation, expired states, and stale callback nonces", async () => {
        const flow1 = await startDmuiFlow("9001", "TEXT");
        const flow2 = await startDmuiFlow("9001", "MEDIA");

        // Stale nonce from flow1 cannot cancel flow2
        let staleAlert = "";
        await ButtonRouter.route(
            {
                data: Buffer.from(`dmui:cancel:${flow1.nonce}`),
                senderId: "9001",
                answer: async (opts: any) => {
                    staleAlert = opts?.message || "";
                }
            },
            {} as any,
            "SamosaBot"
        );
        assert.ok(staleAlert.includes("expired"));
        assert.equal((await getActiveDmuiFlow("9001"))?.nonce, flow2.nonce);

        // Valid nonce cancels active flow
        await ButtonRouter.route(
            {
                data: Buffer.from(`dmui:cancel:${flow2.nonce}`),
                senderId: "9001",
                answer: async () => {},
                edit: async () => {}
            },
            {} as any,
            "SamosaBot"
        );
        assert.equal(await getActiveDmuiFlow("9001"), null);

        // Validate length bounds
        assert.equal(validateDmStartText("x".repeat(5000)).valid, false);
    });

    it("persists DM /start configuration in system_config across simulated restarts", async () => {
        const kvStore = new Map<string, string>();
        const origReady = PostgresStore.isPrimaryReady.bind(PostgresStore);
        const origGet = operationsPostgresRepo.getSystemConfig.bind(operationsPostgresRepo);
        const origSet = operationsPostgresRepo.setSystemConfig.bind(operationsPostgresRepo);

        (PostgresStore as any).isPrimaryReady = () => true;
        (operationsPostgresRepo as any).getSystemConfig = async (k: string) => kvStore.get(k) ?? null;
        (operationsPostgresRepo as any).setSystemConfig = async (k: string, v: string) => {
            kvStore.set(k, v);
        };

        try {
            await saveDmStartConfig({
                media: {
                    mediaType: "video",
                    supportsCaption: true,
                    telegramId: "777666555",
                    accessHash: "123123123",
                    fileReferenceBase64: Buffer.from("vid_ref").toString("base64")
                },
                text: "Persistent greeting for {first_name} ({status})",
                updatedAt: new Date().toISOString(),
                updatedBy: "9001"
            });

            resetLocalDmuiConfigCache();

            const reloaded = await getDmStartConfig();
            assert.equal(reloaded.media?.mediaType, "video");
            assert.equal(reloaded.media?.telegramId, "777666555");
            assert.equal(reloaded.text, "Persistent greeting for {first_name} ({status})");
        } finally {
            (PostgresStore as any).isPrimaryReady = origReady;
            (operationsPostgresRepo as any).getSystemConfig = origGet;
            (operationsPostgresRepo as any).setSystemConfig = origSet;
        }
    });

    it("renders exact mixed Unicode blockquote and Add / Start URL buttons for group /start while keeping DM /start isolated", async () => {
        setRuntimeBotUsername("TheSamosaBot");

        const groupRec = makeBotRecorder();
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 91,
                    text: "/start@TheSamosaBot",
                    isGroup: true,
                    peerId: { className: "PeerChat", chatId: "8801" },
                    senderId: "7010",
                    getSender: async () => ({ id: "7010", firstName: "Gaurantee {q}«»" })
                }
            },
            groupRec.bot
        );

        assert.equal(groupRec.sentMessages.length, 1);
        const sent = groupRec.sentMessages[0];
        const expectedText = "𝙷𝖾ᥣᥣⱺ, 𝙶αυ𝗋α𐓣𝗍𝖾𝖾 💕\n\n𝚂𝗍α𝗋𝗍 α 𝙳𝙼 𝗍ⱺ υ𝗌𝖾 αᥣᥣ 𝗍ɦ𝖾 𝖿𝖾α𝗍υ𝗋𝖾𝗌.";
        assert.equal(toGroupStartStylizedText("Gaurantee"), "𝙶αυ𝗋α𐓣𝗍𝖾𝖾");
        assert.equal(sent.opts.message, expectedText);
        assert.ok(!sent.opts.message.includes("«"));
        assert.ok(!sent.opts.message.includes("»"));
        assert.ok(!sent.opts.message.includes("{q}"));
        assert.equal(sent.opts.replyTo, 91);

        // Must render inside Telegram MessageEntityBlockquote spanning the full text
        assert.equal(sent.opts.formattingEntities?.length, 1);
        assert.equal(sent.opts.formattingEntities[0].className, "MessageEntityBlockquote");
        assert.equal(sent.opts.formattingEntities[0].offset, 0);
        assert.equal(sent.opts.formattingEntities[0].length, expectedText.length);

        // Exactly one row with two functional URL buttons: [➕ Add] [💬 Start DM]
        const rows = sent.opts.buttons;
        assert.equal(rows.length, 1);
        assert.equal(rows[0].length, 2);
        const addBtn = rows[0][0].button ?? rows[0][0];
        const dmBtn = rows[0][1].button ?? rows[0][1];
        assert.equal(addBtn.text, "➕ Add");
        assert.equal(addBtn.url, "https://t.me/TheSamosaBot?startgroup=true");
        assert.ok(!String(addBtn.url).includes("admin="));
        assert.equal(dmBtn.text, "💬 Start");
        assert.equal(dmBtn.url, "https://t.me/TheSamosaBot?start=start");

        // Startup BOT_USERNAME validation rejects malformed usernames and falls back safely
        const prevBotUser = process.env.BOT_USERNAME;
        try {
            process.env.BOT_USERNAME = "bad username!";
            assert.throws(() => loadEnv(), /CONFIG_ERROR: 'BOT_USERNAME'/);
        } finally {
            if (prevBotUser === undefined) delete process.env.BOT_USERNAME;
            else process.env.BOT_USERNAME = prevBotUser;
        }

        const fallbackBuilt = buildGroupStartResponse({ firstName: "Aarav", botUsername: "invalid@@" });
        assert.equal(fallbackBuilt.buttons[0][0].url, "https://t.me/TheSamosaBot?startgroup=true");
        assert.equal(fallbackBuilt.buttons[0][1].url, "https://t.me/TheSamosaBot?start=start");

        // Repeated group /start does not mutate or create DM /start configuration
        const beforeDmCfg = await getDmStartConfig();
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 92,
                    text: "/start",
                    isGroup: true,
                    peerId: { className: "PeerChat", chatId: "8801" },
                    senderId: "7010",
                    getSender: async () => ({ id: "7010", firstName: "Shivang" })
                }
            },
            groupRec.bot
        );
        const afterDmCfg = await getDmStartConfig();
        assert.deepEqual(afterDmCfg, beforeDmCfg);
    });
});
