import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { normalizeInternationalPhone } from "../../src/features/login/phone";
import { buildMainDashboard, buildHelpMenu } from "../../src/features/menus/screens";
import { registerAllFeatures } from "../../src/features/register";
import { dispatchUserCommand } from "../../src/telegram/router/commands";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { SpeedEngine } from "../../src/speed/engine";
import { SessionIdentity } from "../../src/telegram/types";

registerAllFeatures();

describe("Samosa Phase 6 Batch 1 — System, Menus, Login & Support Suite", () => {
    it("normalizes and validates international phone numbers accurately", () => {
        const india = normalizeInternationalPhone("+91 98765-43210");
        assert.equal(india.valid, true);
        assert.equal(india.e164, "+919876543210");
        assert.equal(india.countryIso, "IN");

        const cameroon = normalizeInternationalPhone("+237671234567");
        assert.equal(cameroon.valid, true);
        assert.equal(cameroon.e164, "+237671234567");

        // Ambiguous national number without country code triggers clarification instead of guessing
        const ambiguous = normalizeInternationalPhone("09876543210");
        assert.equal(ambiguous.valid, false);
        assert.equal(ambiguous.status, "NEEDS_COUNTRY");

        assert.equal(normalizeInternationalPhone("+91abc123").valid, false);
    });

    it("builds Samosa-branded dashboard and help menus", () => {
        const dash = buildMainDashboard({ userId: "12345", firstName: "Shivang", username: "shivang" });
        assert.ok(dash.text.includes("𝐒𝐀𝐌𝐎𝐒𝐀 𝐀𝐒𝐒𝐈𝐒𝐓𝐀𝐍𝐓"));
        assert.ok(dash.text.includes("Shivang"));
        assert.ok(dash.buttons.length >= 4);

        const help = buildHelpMenu();
        assert.ok(help.text.includes(".save <name>"));
        assert.ok(help.text.includes(".sticker"));
        assert.ok(help.text.includes(".speed"));
    });

    it("executes .ping, .id (group, private, reply, anonymous), and .speed commands accurately", async () => {
        const edits: string[] = [];
        const identity: SessionIdentity = { userId: "8210345021", firstName: "Syam", role: "USER", connectedAt: new Date() };

        const pingMsg = {
            text: ".ping",
            peerId: { userId: 8210345021 },
            edit: async (opts: { text: string }) => { edits.push(opts.text); }
        };
        const pingRes = await dispatchUserCommand(pingMsg, {} as any, identity, SpeedEngine.telemetry.nowNs());
        assert.equal(pingRes?.handled, true);
        const pingLines = (edits[0] || "").split("\n");
        assert.equal(pingLines.length, 3);
        assert.match(pingLines[0], /^🏓 Pong! \d+(?:\.\d+)? ms ⏱️$/);
        assert.equal(pingLines[1], "🚀 By: @TheSamosaBot");
        assert.equal(pingLines[2], "⚡ Fast. Smart. Reliable.");
        assert.ok(!edits[0].includes("8210345021"));
        assert.ok(!edits[0].includes("Samosa Runtime"));

        // 1. Standalone .id in a group (tap-to-copy code entity on Group ID)
        let groupEditPayload: any = null;
        const groupIdMsg = {
            text: ".id",
            chatId: BigInt("-1003730228669"),
            peerId: { className: "PeerChannel", channelId: BigInt("3730228669") },
            isPrivate: false,
            edit: async (opts: any) => { groupEditPayload = opts; edits.push(opts.text); }
        };
        const groupRes = await dispatchUserCommand(groupIdMsg, {} as any, identity, SpeedEngine.telemetry.nowNs());
        assert.equal(groupRes?.handled, true);
        assert.equal(
            edits[1],
            [
                "📍 Group ID: -1003730228669",
                "I━━━━━━━━━━━━━",
                "👤 My ID: 8210345021"
            ].join("\n")
        );
        assert.equal(groupEditPayload?.formattingEntities?.length, 1);
        const groupCodeEnt = groupEditPayload.formattingEntities[0];
        assert.equal(groupCodeEnt.className, "MessageEntityCode");
        assert.equal(edits[1].slice(groupCodeEnt.offset, groupCodeEnt.offset + groupCodeEnt.length), "-1003730228669");

        // 2. Standalone .id in a private chat (tap-to-copy code entity on Chat ID)
        let privateEditPayload: any = null;
        const privateIdMsg = {
            text: ".id",
            chatId: BigInt("8210345021"),
            peerId: { className: "PeerUser", userId: BigInt("8210345021") },
            isPrivate: true,
            edit: async (opts: any) => { privateEditPayload = opts; edits.push(opts.text); }
        };
        const privateRes = await dispatchUserCommand(privateIdMsg, {} as any, identity, SpeedEngine.telemetry.nowNs());
        assert.equal(privateRes?.handled, true);
        assert.equal(
            edits[2],
            [
                "📍 Chat ID: 8210345021",
                "I━━━━━━━━━━━━━",
                "👤 My ID: 8210345021"
            ].join("\n")
        );
        assert.equal(privateEditPayload?.formattingEntities?.length, 1);
        const privateCodeEnt = privateEditPayload.formattingEntities[0];
        assert.equal(privateCodeEnt.className, "MessageEntityCode");
        assert.equal(edits[2].slice(privateCodeEnt.offset, privateCodeEnt.offset + privateCodeEnt.length), "8210345021");

        // 3. Reply .id to message with emoji in name + negative channel/supergroup ID
        let replyEditPayload1: any = null;
        const replyIdMsg1 = {
            text: ".id",
            chatId: BigInt("-1003730228669"),
            peerId: { className: "PeerChannel", channelId: BigInt("3730228669") },
            isPrivate: false,
            isReply: true,
            replyTo: { replyToMsgId: 15440 },
            getReplyMessage: async () => ({
                id: 15440,
                senderId: BigInt("-1001696759792"),
                getSender: async () => ({
                    id: BigInt("1696759792"),
                    title: "A ^ S I L E N T~L E T T E R 💌"
                })
            }),
            edit: async (opts: any) => { replyEditPayload1 = opts; edits.push(opts.text); }
        };
        const replyRes1 = await dispatchUserCommand(replyIdMsg1, {} as any, identity, SpeedEngine.telemetry.nowNs());
        assert.equal(replyRes1?.handled, true);
        assert.equal(
            edits[3],
            [
                "I━━━━━━━━━━━━━",
                "👤 A ^ S I L E N T~L E T T E R 💌 ID: -1001696759792"
            ].join("\n")
        );
        assert.equal(replyEditPayload1?.formattingEntities?.length, 1);
        const replyCodeEnt1 = replyEditPayload1.formattingEntities[0];
        assert.equal(replyCodeEnt1.className, "MessageEntityCode");
        assert.equal(edits[3].slice(replyCodeEnt1.offset, replyCodeEnt1.offset + replyCodeEnt1.length), "-1001696759792");
        assert.ok(!edits[3].includes("8210345021"));
        assert.ok(!edits[3].includes("-1003730228669"));
        assert.ok(!edits[3].includes("15440"));

        // 4. Reply .id to standard user message ("Rose")
        let replyEditPayload2: any = null;
        const replyIdMsg2 = {
            text: ".id",
            chatId: BigInt("-1003730228669"),
            peerId: { className: "PeerChannel", channelId: BigInt("3730228669") },
            isPrivate: false,
            isReply: true,
            replyTo: { replyToMsgId: 15442 },
            getReplyMessage: async () => ({
                id: 15442,
                senderId: BigInt("609517172"),
                getSender: async () => ({
                    id: BigInt("609517172"),
                    firstName: "Rose"
                })
            }),
            edit: async (opts: any) => { replyEditPayload2 = opts; edits.push(opts.text); }
        };
        const replyRes2 = await dispatchUserCommand(replyIdMsg2, {} as any, identity, SpeedEngine.telemetry.nowNs());
        assert.equal(replyRes2?.handled, true);
        assert.equal(
            edits[4],
            [
                "I━━━━━━━━━━━━━",
                "👤 Rose ID: 609517172"
            ].join("\n")
        );
        assert.equal(replyEditPayload2?.formattingEntities?.length, 1);
        const replyCodeEnt2 = replyEditPayload2.formattingEntities[0];
        assert.equal(replyCodeEnt2.className, "MessageEntityCode");
        assert.equal(edits[4].slice(replyCodeEnt2.offset, replyCodeEnt2.offset + replyCodeEnt2.length), "609517172");

        // 5. Reply .id to anonymous admin / inaccessible sender without crashing
        let anonEditPayload: any = null;
        const anonReplyMsg = {
            text: ".id",
            chatId: BigInt("-1003730228669"),
            isPrivate: false,
            isReply: true,
            replyTo: { replyToMsgId: 15441 },
            getReplyMessage: async () => ({
                id: 15441,
                senderId: undefined,
                getSender: async () => null
            }),
            edit: async (opts: any) => { anonEditPayload = opts; edits.push(opts.text); }
        };
        const anonRes = await dispatchUserCommand(anonReplyMsg, {} as any, identity, SpeedEngine.telemetry.nowNs());
        assert.equal(anonRes?.handled, true);
        assert.equal(
            edits[5],
            [
                "I━━━━━━━━━━━━━",
                "👤 Anonymous ID: Unknown"
            ].join("\n")
        );
        assert.equal(anonEditPayload?.formattingEntities?.length, 0);
        assert.ok(!edits[5].includes("8210345021"));

        const speedMsg = {
            text: ".speed",
            peerId: { userId: 8210345021 },
            edit: async (opts: { text: string }) => { edits.push(opts.text); }
        };
        const speedRes = await dispatchUserCommand(speedMsg, {} as any, identity, SpeedEngine.telemetry.nowNs());
        assert.equal(speedRes?.handled, true);
        assert.ok(edits[6]?.includes("Response Speed Telemetry"));
        assert.ok(edits[6]?.includes(".ping"));
    });

    it("verifies Main Menu 4-row layout without Report/Feedback and swapped Settings/Profile", async () => {
        const dash = buildMainDashboard({ userId: "8888", firstName: "Tester", username: "tester" });
        assert.equal(dash.buttons.length, 4);
        assert.deepEqual(dash.buttons[0].map((b: any) => b.text), ["Connect 🧸"]);
        assert.deepEqual(dash.buttons[1].map((b: any) => b.text), ["📖 Help & Guide"]);
        assert.deepEqual(dash.buttons[2].map((b: any) => b.text), ["💎 Invite & Earn", "⚙️ Settings"]);
        assert.deepEqual(dash.buttons[3].map((b: any) => b.text), ["👤 Profile", "🌐 More"]);
        const flatTexts = dash.buttons.flat().map((b: any) => b.text);
        assert.ok(!flatTexts.includes("⚠️ Report"));
        assert.ok(!flatTexts.includes("💡 Feedback"));

        const expectedSnippets: Record<string, string> = {
            menu_connect: "Connect Your Assistant",
            menu_help: "SAMOSA HELP CENTER",
            menu_invite: "Samosa Referral & Invite Matrix",
            menu_settings: "Samosa Engine Settings",
            menu_profile: "Samosa Operator Profile",
            menu_more: "Samosa Platform Information"
        };
        for (const [cbData, snippet] of Object.entries(expectedSnippets)) {
            let screenText = "";
            const ok = await ButtonRouter.route(
                {
                    data: Buffer.from(cbData),
                    senderId: "8888",
                    messageId: 77,
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "8888" },
                    answer: async () => {},
                    edit: async (opts: { text?: string; message?: string }) => {
                        screenText = String(opts.text || opts.message || "");
                    }
                },
                {} as any,
                "SamosaBot"
            );
            assert.equal(ok, true, `Callback ${cbData} should route cleanly`);
            assert.ok(screenText.includes(snippet), `Callback ${cbData} should open original screen containing "${snippet}"`);
        }
    });

    it("routes inline dashboard and login callbacks cleanly", async () => {
        let editedText = "";
        const routed = await ButtonRouter.route(
            {
                data: Buffer.from("menu_connect"),
                senderId: "8888",
                messageId: 42,
                isPrivate: true,
                peerId: { className: "PeerUser", userId: "8888" },
                answer: async () => {},
                edit: async (opts: { text: string }) => { editedText = opts.text; }
            },
            {} as any,
            "SamosaBot"
        );
        assert.equal(routed, true);
        assert.ok(editedText.includes("Connect Your Assistant"));
    });
});
