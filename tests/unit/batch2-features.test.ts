import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { registerAllFeatures } from "../../src/features/register";
import { getAfkState } from "../../src/features/presence/status";
import { dispatchUserCommand } from "../../src/telegram/router/commands";
import { SpeedEngine } from "../../src/speed/engine";
import { SessionIdentity } from "../../src/telegram/types";

registerAllFeatures();

const testIdentity: SessionIdentity = {
    userId: "7001",
    firstName: "Operator",
    role: "USER",
    connectedAt: new Date()
};

describe("Samosa Phase 6 Batch 2 — Cleanup, Presence, Profile, Contacts, Vault & Media Suite", () => {
    it("toggles .afk state and invalidates L1 micro-cache immediately", async () => {
        const edits: string[] = [];
        const msg: any = {
            text: ".afk In a meeting",
            peerId: { userId: 7001 },
            edit: async (opts: { text: string }) => { edits.push(opts.text); }
        };

        await dispatchUserCommand(msg, {} as any, testIdentity, SpeedEngine.telemetry.nowNs());
        assert.ok(edits[0]?.includes("AFK Mode Enabled"));
        assert.equal(getAfkState("7001")?.reason, "In a meeting");

        msg.text = ".afk off";
        await dispatchUserCommand(msg, {} as any, testIdentity, SpeedEngine.telemetry.nowNs());
        assert.ok(edits[1]?.includes("AFK Mode Disabled"));
        assert.equal(getAfkState("7001"), undefined);
    });
    it("disambiguates smart `.s <name>` (vault save) vs `.s` (sticker conversion)", async () => {
        const edits: string[] = [];
        const msg: any = {
            text: ".s mynote",
            peerId: { userId: 7001 },
            getReplyMessage: async () => null,
            edit: async (opts: { text: string }) => { edits.push(opts.text); }
        };

        await dispatchUserCommand(msg, {} as any, testIdentity, SpeedEngine.telemetry.nowNs());
        assert.ok(edits[0]?.includes("Reply to the message or media you want to save"));

        msg.text = ".s";
        await dispatchUserCommand(msg, {} as any, testIdentity, SpeedEngine.telemetry.nowNs());
        assert.ok(edits[1]?.includes("Reply to an image or photo"));
    });

    it("deletes replied + command messages on `.d`", async () => {
        let deletedIds: number[] = [];
        const msg: any = {
            id: 502,
            text: ".d",
            peerId: { userId: 7001 },
            getReplyMessage: async () => ({ id: 501 })
        };
        const fakeClient: any = {
            deleteMessages: async (_peer: any, ids: number[]) => {
                deletedIds = ids;
            }
        };

        const outcome = await dispatchUserCommand(msg, fakeClient, testIdentity, SpeedEngine.telemetry.nowNs());
        assert.equal(outcome?.handled, true);
        assert.deepEqual(deletedIds, [501, 502]);
    });
});
