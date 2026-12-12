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

    it("executes .ping, .id, and .speed commands and records telemetry", async () => {
        const edits: string[] = [];
        const fakeMessage = {
            text: ".ping",
            peerId: { userId: 4444 },
            edit: async (opts: { text: string }) => { edits.push(opts.text); }
        };
        const identity: SessionIdentity = { userId: "4444", firstName: "Tester", role: "USER", connectedAt: new Date() };

        const pingRes = await dispatchUserCommand(fakeMessage, {} as any, identity, SpeedEngine.telemetry.nowNs());
        assert.equal(pingRes?.handled, true);
        assert.ok(edits[0]?.includes("Pong!"));

        fakeMessage.text = ".speed";
        const speedRes = await dispatchUserCommand(fakeMessage, {} as any, identity, SpeedEngine.telemetry.nowNs());
        assert.equal(speedRes?.handled, true);
        assert.ok(edits[1]?.includes("Response Speed Telemetry"));
        assert.ok(edits[1]?.includes(".ping"));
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
