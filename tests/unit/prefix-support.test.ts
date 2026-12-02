import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { registerAllFeatures } from "../../src/features/register";
import { activeTagLoops } from "../../src/features/groups/moderation";
import { dispatchUserCommand, parseUserCommandTrigger } from "../../src/telegram/router/commands";
import { MongoStore } from "../../src/data/mongo/client";
import { SpeedEngine } from "../../src/speed/engine";
import { SessionIdentity } from "../../src/telegram/types";

registerAllFeatures();

const userIdentity: SessionIdentity = {
    userId: "9001",
    firstName: "Operator",
    role: "USER",
    connectedAt: new Date()
};

const ownerIdentity: SessionIdentity = {
    userId: "1001",
    firstName: "Owner",
    role: "OWNER",
    connectedAt: new Date()
};

describe("Samosa Dual Command Prefix Support ('.' and '#')", () => {
    it("produces identical results for .ping and #ping", async () => {
        const dotEdits: string[] = [];
        const hashEdits: string[] = [];

        const dotMsg: any = {
            text: ".ping",
            chatId: "5001",
            peerId: { userId: 5001 },
            edit: async (opts: { text: string }) => {
                dotEdits.push(opts.text);
            }
        };
        const hashMsg: any = {
            text: "#ping",
            chatId: "5001",
            peerId: { userId: 5001 },
            edit: async (opts: { text: string }) => {
                hashEdits.push(opts.text);
            }
        };

        const dotOutcome = await dispatchUserCommand(dotMsg, {} as any, userIdentity, SpeedEngine.telemetry.nowNs());
        const hashOutcome = await dispatchUserCommand(hashMsg, {} as any, userIdentity, SpeedEngine.telemetry.nowNs());

        assert.equal(dotOutcome?.handled, true);
        assert.equal(hashOutcome?.handled, true);
        assert.equal(dotOutcome?.commandName, ".ping");
        assert.equal(hashOutcome?.commandName, ".ping");
        assert.ok(dotEdits[0]?.includes("Pong!"));
        assert.ok(hashEdits[0]?.includes("Pong!"));
    });

    it("executes .set and #set identically with arguments", async () => {
        const scheduledCalls: any[] = [];
        const mockClient: any = {
            invoke: async (req: any) => {
                scheduledCalls.push(req);
            }
        };

        const futureDate = "05/12/2099";
        const futureTime = "15:30";

        const dotMsg: any = {
            text: `.set ${futureDate} ${futureTime} 2 60 HelloFromDot`,
            chatId: "5002",
            peerId: { userId: 5002 },
            edit: async () => {}
        };
        const hashMsg: any = {
            text: `#set ${futureDate} ${futureTime} 2 60 HelloFromHash`,
            chatId: "5002",
            peerId: { userId: 5002 },
            edit: async () => {}
        };

        const dotRes = await dispatchUserCommand(dotMsg, mockClient, userIdentity, SpeedEngine.telemetry.nowNs());
        const hashRes = await dispatchUserCommand(hashMsg, mockClient, userIdentity, SpeedEngine.telemetry.nowNs());

        assert.equal(dotRes?.handled, true);
        assert.equal(hashRes?.handled, true);
        assert.equal(dotRes?.commandName, ".set");
        assert.equal(hashRes?.commandName, ".set");
        assert.equal(scheduledCalls.length, 4);
        assert.equal(scheduledCalls[0].message, "HelloFromDot");
        assert.equal(scheduledCalls[2].message, "HelloFromHash");
    });

    it("enforces owner-only permissions identically for both '.' and '#'", async () => {
        const nonOwnerEdits: string[] = [];
        const nonOwnerMsg: any = {
            text: "#owner",
            chatId: "5003",
            peerId: { userId: 5003 },
            edit: async (opts: { text: string }) => {
                nonOwnerEdits.push(opts.text);
            }
        };

        const denied = await dispatchUserCommand(nonOwnerMsg, {} as any, userIdentity, SpeedEngine.telemetry.nowNs());
        assert.equal(denied?.handled, true);
        assert.ok(nonOwnerEdits[0]?.includes("Owner permission is required"));

        const ownerEdits: string[] = [];
        const ownerMsg: any = {
            text: "#owner",
            chatId: "5003",
            peerId: { userId: 5003 },
            edit: async (opts: { text: string }) => {
                ownerEdits.push(opts.text);
            }
        };

        const fakeCol = {
            find: () => ({ sort: () => ({ toArray: async () => [] }) }),
            findOne: async () => null,
            updateOne: async () => ({}),
            countDocuments: async () => 0
        };
        const origDescriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(MongoStore), "collections");
        Object.defineProperty(MongoStore, "collections", {
            configurable: true,
            get: () => ({ vault: { db: { collection: () => fakeCol } } })
        });
        try {
            const mockOwnerClient: any = { getMe: async () => ({ id: "1001", firstName: "Owner" }) };
            const allowed = await dispatchUserCommand(ownerMsg, mockOwnerClient, ownerIdentity, SpeedEngine.telemetry.nowNs());
            assert.equal(allowed?.handled, true);
            assert.equal(allowed?.error, undefined);
            assert.equal(ownerEdits.length, 1);
        } finally {
            if (origDescriptor) {
                Object.defineProperty(MongoStore, "collections", origDescriptor);
            } else {
                delete (MongoStore as any).collections;
            }
        }
    });

    it("supports existing command aliases with both '.' and '#'", async () => {
        const dotEdits: string[] = [];
        const hashEdits: string[] = [];

        await dispatchUserCommand(
            {
                text: ".s",
                chatId: "5004",
                peerId: { userId: 5004 },
                isReply: false,
                edit: async (opts: { text: string }) => {
                    dotEdits.push(opts.text);
                }
            },
            {} as any,
            userIdentity,
            SpeedEngine.telemetry.nowNs()
        );

        await dispatchUserCommand(
            {
                text: "#s",
                chatId: "5004",
                peerId: { userId: 5004 },
                isReply: false,
                edit: async (opts: { text: string }) => {
                    hashEdits.push(opts.text);
                }
            },
            {} as any,
            userIdentity,
            SpeedEngine.telemetry.nowNs()
        );

        assert.equal(dotEdits[0], hashEdits[0]);
        assert.ok(hashEdits[0]?.includes("Reply to an image"));

        activeTagLoops.set("-100999", true);
        await dispatchUserCommand(
            {
                text: "#stop",
                chatId: "-100999",
                peerId: { channelId: 999 },
                edit: async () => {}
            },
            {} as any,
            userIdentity,
            SpeedEngine.telemetry.nowNs()
        );
        assert.equal(activeTagLoops.get("-100999"), false);
    });

    it("does not mistake ordinary hashtags or non-commands for commands", async () => {
        const nonCommands = [
            "Loving this #ping vibe today",
            "#trending now in India",
            "#12345",
            "##ping",
            "# ping",
            "/start",
            "hello world"
        ];

        for (const sample of nonCommands) {
            const edits: string[] = [];
            const outcome = await dispatchUserCommand(
                {
                    text: sample,
                    chatId: "5005",
                    peerId: { userId: 5005 },
                    edit: async (opts: { text: string }) => {
                        edits.push(opts.text);
                    }
                },
                {} as any,
                userIdentity,
                SpeedEngine.telemetry.nowNs()
            );

            assert.ok(outcome === null || outcome.handled === false, `Expected '${sample}' not to be handled`);
            assert.equal(edits.length, 0);
        }

        assert.equal(parseUserCommandTrigger("text #ping"), null);
        assert.equal(parseUserCommandTrigger("#123"), null);
        assert.equal(parseUserCommandTrigger("##ping"), null);
        assert.deepEqual(parseUserCommandTrigger("#PING argOne ArgTwo"), {
            prefix: "#",
            canonicalCommand: ".ping",
            normalizedArgs: [".ping", "argOne", "ArgTwo"],
            normalizedRawText: ".ping argOne ArgTwo"
        });
    });
});
