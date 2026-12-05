import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";
process.env.OWNER_IDS = "8210345021";

import { registerAllFeatures } from "../../src/features/register";
import { setHelpDbForTests } from "../../src/features/help/shared/collections";
import { HelpCache } from "../../src/features/help/cache/help-cache";
import { CommandService } from "../../src/features/help/commands/command-service";
import {
    BUILTIN_COMMANDS,
    seedDefaultDocumentation,
    SYSTEM_SEEDER_ACTOR_ID
} from "../../src/features/help/seeder/default-docs-seeder";
import { SpeedEngine } from "../../src/speed/engine";

registerAllFeatures();

function createInMemoryHelpDb() {
    const stores = new Map<string, any[]>();
    const getList = (name: string) => {
        if (!stores.has(name)) stores.set(name, []);
        return stores.get(name)!;
    };

    const matches = (doc: any, filter: any): boolean => {
        if (!filter || Object.keys(filter).length === 0) return true;
        for (const [k, v] of Object.entries(filter)) {
            const val = doc[k];
            if (v && typeof v === "object" && !(v instanceof RegExp)) {
                const cond = v as any;
                if ("$ne" in cond && val === cond.$ne) return false;
                if ("$in" in cond && !cond.$in.includes(val)) return false;
            } else if (val !== v) {
                return false;
            }
        }
        return true;
    };

    return {
        stores,
        db: {
            collection: (name: string) => ({
                findOne: async (filter: any) => getList(name).find((d) => matches(d, filter)) || null,
                insertOne: async (doc: any) => {
                    getList(name).push({ ...doc });
                    return { insertedId: "id" };
                },
                updateOne: async (filter: any, update: any) => {
                    const list = getList(name);
                    const idx = list.findIndex((d) => matches(d, filter));
                    if (idx >= 0) {
                        if (update.$set) list[idx] = { ...list[idx], ...update.$set };
                        return { modifiedCount: 1 };
                    }
                    return { modifiedCount: 0 };
                },
                countDocuments: async (filter: any) =>
                    getList(name).filter((d) => matches(d, filter)).length,
                find: (filter: any) => {
                    const rows = getList(name).filter((d) => matches(d, filter));
                    return {
                        sort: () => ({
                            skip: (n: number) => ({
                                limit: (l: number) => ({
                                    toArray: async () => rows.slice(n, n + l)
                                })
                            }),
                            toArray: async () => rows
                        }),
                        toArray: async () => rows
                    };
                }
            })
        } as any
    };
}

describe("Samosa Built-in Default Documentation Seeder Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;

    beforeEach(() => {
        HelpCache.clearLocalForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);
    });

    it("1. Seeds all built-in Samosa commands, categories, guides, and tutorials with zero unmapped runtime commands", async () => {
        const firstRun = await seedDefaultDocumentation();

        assert.equal(firstRun.seededCommands.length, BUILTIN_COMMANDS.length);
        assert.equal(firstRun.unmappedRuntimeCommands.length, 0);
        assert.equal(firstRun.documentationOnlyCommands.length, 0);
        assert.equal(firstRun.implementedRuntimeCommands.length, BUILTIN_COMMANDS.length);

        // Verify Bot vs Userbot platform metadata accuracy
        const pingCmd = await CommandService.getCommand("ping");
        assert.equal(pingCmd?.targetAudience, "userbot");
        assert.equal(pingCmd?.visibility.userbot, true);
        assert.equal(pingCmd?.visibility.bot, false);
        assert.equal(pingCmd?.createdBy, SYSTEM_SEEDER_ACTOR_ID);

        const helpCmd = await CommandService.getCommand("help");
        assert.equal(helpCmd?.targetAudience, "both");
        assert.equal(helpCmd?.visibility.bot, true);
        assert.equal(helpCmd?.visibility.userbot, true);
        assert.equal(helpCmd?.visibility.web, true);

        const panelCmd = await CommandService.getCommand("panel");
        assert.equal(panelCmd?.targetAudience, "bot");
        assert.equal(panelCmd?.requiredPermissions, "OWNER");
        assert.equal(panelCmd?.visibility.bot, true);
        assert.equal(panelCmd?.visibility.userbot, false);
    });

    it("2. Is strictly idempotent across repeated runs and NEVER overwrites Owner-edited documentation", async () => {
        // Initial seed
        await seedDefaultDocumentation();

        // Owner customizes `.ping` description and syntax
        await CommandService.updateCommand(owner, "ping", {
            commandName: "Custom Owner Ping Title",
            shortDescription: "Owner customized description — must never be overwritten",
            syntax: ".ping --verbose"
        });

        // Re-run seeder multiple times
        const secondRun = await seedDefaultDocumentation();
        const thirdRun = await seedDefaultDocumentation();

        assert.equal(secondRun.seededCommands.length, 0);
        assert.equal(thirdRun.seededCommands.length, 0);
        assert.ok(secondRun.skippedOwnerEditedCommands.includes("ping"));

        // Verify zero duplicate records in help_commands
        const storedCommands = memDb.stores.get("help_commands") || [];
        assert.equal(storedCommands.length, BUILTIN_COMMANDS.length);

        // Verify Owner edits remain 100% intact
        const afterPing = await CommandService.getCommand("ping");
        assert.equal(afterPing?.commandName, "Custom Owner Ping Title");
        assert.equal(
            afterPing?.shortDescription,
            "Owner customized description — must never be overwritten"
        );
        assert.equal(afterPing?.syntax, ".ping --verbose");
        assert.equal(afterPing?.updatedBy, owner.userId);
    });

    it("3. Reports unmapped runtime commands transparently instead of inventing descriptions or syntax", async () => {
        // Register an experimental runtime command that has no curated seeder entry
        SpeedEngine.registerCommand({
            name: ".experimental_unmapped_cmd",
            mode: "INSTANT",
            requiredRole: "USER",
            description: "Experimental plugin command",
            handler: async () => {}
        });

        const report = await seedDefaultDocumentation();

        const unmapped = report.unmappedRuntimeCommands.find(
            (u) => u.commandKey === "experimental_unmapped_cmd"
        );
        assert.ok(unmapped);
        assert.deepEqual(unmapped.platforms, ["userbot"]);
        assert.match(unmapped.reason, /skipped instead of inventing documentation/i);

        // Confirm no fabricated doc entry was inserted for the unmapped command
        const stored = await CommandService.getCommand("experimental_unmapped_cmd");
        assert.equal(stored, null);
    });
});
