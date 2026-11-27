import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { extractTelegramId, SessionIdentity } from "../../src/telegram/types";
import { dispatchUserCommand } from "../../src/telegram/router/commands";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { SpeedEngine } from "../../src/speed/engine";
import { decodeStoredSession, UserAccounts } from "../../src/telegram/user/accounts";
import { encryptField } from "../../src/security/encrypt";

describe("Samosa Phase 5 Step 2 — Core Telegram Runtime Suite", () => {
    it("normalizes primitive and nested Telegram peer IDs safely", () => {
        assert.equal(extractTelegramId(8210345021n), "8210345021");
        assert.equal(extractTelegramId({ userId: 123456 }), "123456");
        assert.equal(extractTelegramId({ channelId: 987654321 }), "987654321");
        assert.equal(extractTelegramId(null), "");
    });

    it("decrypts enc:v1: stored session strings and preserves plaintext sessions", () => {
        const rawSession = "1BVtsOHIBu7_sample_telegram_session_string";
        const encrypted = encryptField(rawSession);
        assert.equal(decodeStoredSession(encrypted), rawSession);
        assert.equal(decodeStoredSession(rawSession), rawSession);
    });

    it("routes userbot commands through SpeedEngine and enforces OWNER permissions", async () => {
        let ownerExecuted = false;
        let editedMessage = "";

        SpeedEngine.registerCommand({
            name: ".owner_test",
            mode: "INSTANT",
            requiredRole: "OWNER",
            description: "Test owner command",
            handler: async () => {
                ownerExecuted = true;
            }
        });

        const fakeMessage = {
            text: ".owner_test",
            peerId: { userId: 555 },
            edit: async (opts: { text: string }) => {
                editedMessage = opts.text;
            }
        };

        const regularUser: SessionIdentity = {
            userId: "555",
            firstName: "Regular",
            role: "USER",
            connectedAt: new Date()
        };

        const deniedOutcome = await dispatchUserCommand(
            fakeMessage,
            {} as any,
            regularUser,
            SpeedEngine.telemetry.nowNs()
        );

        assert.equal(deniedOutcome?.handled, true);
        assert.equal(ownerExecuted, false);
        assert.ok(editedMessage.includes("Owner permission is required"));

        const ownerUser: SessionIdentity = {
            userId: "8210345021",
            firstName: "Owner",
            role: "OWNER",
            connectedAt: new Date()
        };

        const allowedOutcome = await dispatchUserCommand(
            fakeMessage,
            {} as any,
            ownerUser,
            SpeedEngine.telemetry.nowNs()
        );

        assert.equal(allowedOutcome?.handled, true);
        assert.equal(ownerExecuted, true);
    });

    it("routes exact and prefix inline button callbacks with server-side role resolution", async () => {
        let capturedPrefixData = "";
        let capturedRole = "";

        ButtonRouter.registerPrefix("panel:", async (ctx) => {
            capturedPrefixData = ctx.data;
            capturedRole = ctx.role;
        });

        const routed = await ButtonRouter.route(
            {
                data: Buffer.from("panel:view:home"),
                senderId: "777777",
                answer: async () => {}
            },
            {} as any,
            "SamosaBot"
        );

        assert.equal(routed, true);
        assert.equal(capturedPrefixData, "panel:view:home");
        assert.equal(capturedRole, "USER");
        assert.equal(UserAccounts.getActiveUserIds().length, 0);
    });
});
