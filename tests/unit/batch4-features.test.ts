import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { registerAllFeatures } from "../../src/features/register";
import { evaluateSafeMathExpression, executeTool, ToolExecutionContext } from "../../src/features/ai/tools";
import { classifyStickerSemantics, detectStickerFormat } from "../../src/features/ai/packs";
import { redactAiSecrets } from "../../src/features/ai/llm";
import { dispatchUserCommand } from "../../src/telegram/router/commands";
import { SpeedEngine } from "../../src/speed/engine";
import { SessionIdentity } from "../../src/telegram/types";

registerAllFeatures();

const userIdentity: SessionIdentity = {
    userId: "8001",
    firstName: "Operator",
    role: "USER",
    connectedAt: new Date()
};

describe("Samosa Phase 6 Batch 4 — AI Assistant, Tools, Sticker Packs & Ownership Suite", () => {
    it("evaluates safe recursive-descent math expressions without eval", () => {
        assert.equal(evaluateSafeMathExpression("25 * (14 + 3) / 2"), 212.5);
        assert.equal(evaluateSafeMathExpression("sqrt(144) + pow(2, 5)"), 44);
        assert.throws(() => evaluateSafeMathExpression("10 / 0"), /Division by zero/);
    });

    it("enforces confirmation gate on sensitive telegram_operations send_dm tool", async () => {
        const ctx: ToolExecutionContext = {
            userId: "8001",
            role: "USER",
            chatId: "8001",
            peer: { userId: 8001 },
            client: {} as any,
            triggerMessage: {}
        };
        const res = await executeTool("telegram_operations", { operation: "send_dm", target: "@alice", text: "Hi" }, ctx, false);
        assert.equal(res.ok, true);
        assert.equal(res.requiresConfirmation, true);
    });

    it("classifies sticker semantics, redacts API keys, and dispatches Batch 4 commands", async () => {
        assert.ok(classifyStickerSemantics("😂", "Funny Memes").includes("laughter_humor"));
        assert.equal(detectStickerFormat("application/x-tgsticker"), "tgs");
        assert.equal(redactAiSecrets("https://example.com?key=SECRET123"), "https://example.com?key=[REDACTED]");

        const edits: string[] = [];
        const msg: any = {
            text: ".assist",
            peerId: { userId: 8001 },
            edit: async (opts: { text: string }) => { edits.push(opts.text); }
        };
        const outcome = await dispatchUserCommand(msg, {} as any, userIdentity, SpeedEngine.telemetry.nowNs());
        assert.equal(outcome?.handled, true);
        assert.ok(edits[0]?.includes("Samosa AI Assist"));
    });
});
