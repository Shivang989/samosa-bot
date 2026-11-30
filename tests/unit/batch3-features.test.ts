import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { ENV } from "../../src/config/env";
import { registerAllFeatures } from "../../src/features/register";
import { parseIstDateTimeToEpoch } from "../../src/features/tasks/scheduler";
import { activeTagLoops } from "../../src/features/groups/moderation";
import { renderDmuiView } from "../../src/features/panel/dmui";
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

describe("Samosa Phase 6 Batch 3 — Group Moderation, Tasks, Archiver & DMUI Suite", () => {
    it("converts IST (UTC+5:30) date and time strings accurately to UTC epoch", () => {
        // 05/12/2026 15:30 IST === 05/12/2026 10:00 UTC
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
            edit: async (opts: { text: string }) => { edits.push(opts.text); }
        };

        await dispatchUserCommand(msg, {} as any, testIdentity, SpeedEngine.telemetry.nowNs());
        assert.equal(activeTagLoops.get("-100123456"), false);
        assert.ok(edits[0]?.includes("Tagging sequence stopped"));
    });

    it("renders Samosa DMUI views and routes dmui: callbacks for authorized operators", async () => {
        const homeView = renderDmuiView("home", "9001");
        assert.ok(homeView.text.includes("𝐒𝐀𝐌𝐎𝐒𝐀 𝐃𝐌𝐔𝐈 𝐂𝐎𝐍𝐓𝐑𝐎𝐋"));
        assert.ok(homeView.buttons.length >= 3);

        if (!ENV.OWNER_IDS.includes("9001")) ENV.OWNER_IDS.push("9001");
        let editedText = "";
        const routed = await ButtonRouter.route(
            {
                data: Buffer.from("dmui:view:telemetry"),
                senderId: "9001",
                messageId: 77,
                answer: async () => {},
                edit: async (opts: { text: string }) => { editedText = opts.text; }
            },
            {} as any,
            "SamosaBot"
        );
        assert.equal(routed, true);
        assert.ok(editedText.includes("System Telemetry"));
    });
});
