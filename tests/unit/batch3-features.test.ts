import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { Api } from "telegram";
import { PostgresStore } from "../../src/data/postgres/client";
import { operationsPostgresRepo } from "../../src/data/postgres/repos/operations.repo";
import { ENV } from "../../src/config/env";
import { registerAllFeatures } from "../../src/features/register";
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

    it("configures text with tags, validates malformed formatting, and restores default via /default", async () => {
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

        // Valid template is saved and flow is cleared
        const template = "Welcome {mention} ({first_name})! {b}Cash:{/b} {c}{balance}{/c} | {q}Kills: {kills}{/q}";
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

        // Safe runtime rendering escapes malicious tag syntax inside user first_name
        const rendered = renderDmStartText(template, {
            userId: "12345",
            firstName: "Alice {/b}{q}",
            balance: 250,
            kills: 9
        });
        assert.equal(rendered.text, "Welcome Alice  (Alice )! Cash: 250 | Kills: 9");
        assert.ok(rendered.entities.some((e) => e instanceof Api.MessageEntityBold));
        assert.ok(rendered.entities.some((e) => e instanceof Api.MessageEntityCode));
        assert.ok(rendered.entities.some((e) => e instanceof Api.MessageEntityBlockquote));
        assert.ok(rendered.entities.some((e) => e instanceof Api.MessageEntityMentionName));

        // Private /start sends configured text to ordinary users without owner controls
        const userStartRec = makeBotRecorder();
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
            userStartRec.bot
        );
        assert.equal(userStartRec.sentMessages.length, 1);
        assert.equal(userStartRec.sentMessages[0].opts.message, "Welcome Bob (Bob)! Cash: 0 | Kills: 0");
        assert.equal(userStartRec.sentMessages[0].opts.buttons, undefined);

        // /default outside text flow is ignored; inside text flow it restores default greeting
        await BotEvents.handleMessageEvent(
            {
                message: {
                    id: 44,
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
                    id: 45,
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

    it("saves supported media types, dispatches on private /start, and keeps group/channel /start isolated", async () => {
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

        // Private /start sends the saved photo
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

        // Sticker + configured text sends sticker and text as two separate messages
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
        assert.ok(groupStartRec.sentMessages[0]?.opts.message.includes("Start a DM to use all the features."));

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
                text: "Persistent greeting for {first_name}",
                updatedAt: new Date().toISOString(),
                updatedBy: "9001"
            });

            resetLocalDmuiConfigCache();

            const reloaded = await getDmStartConfig();
            assert.equal(reloaded.media?.mediaType, "video");
            assert.equal(reloaded.media?.telegramId, "777666555");
            assert.equal(reloaded.text, "Persistent greeting for {first_name}");
        } finally {
            (PostgresStore as any).isPrimaryReady = origReady;
            (operationsPostgresRepo as any).getSystemConfig = origGet;
            (operationsPostgresRepo as any).setSystemConfig = origSet;
        }
    });
});
