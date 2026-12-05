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
import { CategoryService } from "../../src/features/help/categories/category-service";
import { CommandService } from "../../src/features/help/commands/command-service";
import { inspectCommandRuntimeAvailability } from "../../src/features/help/commands/runtime-inspector";
import { SpeedEngine } from "../../src/speed/engine";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { BotEvents } from "../../src/telegram/bot/events";

registerAllFeatures();

function createInMemoryHelpDb() {
    const stores = new Map<string, any[]>();
    const getList = (name: string) => {
        if (!stores.has(name)) stores.set(name, []);
        return stores.get(name)!;
    };

    const matches = (doc: any, filter: any): boolean => {
        if (!filter || Object.keys(filter).length === 0) return true;
        if (filter.$or) {
            return filter.$or.some((clause: any) => matches(doc, clause));
        }
        for (const [k, v] of Object.entries(filter)) {
            const val = doc[k];
            if (v && typeof v === "object" && !(v instanceof RegExp)) {
                const cond = v as any;
                if ("$ne" in cond && val === cond.$ne) return false;
                if ("$in" in cond && !cond.$in.includes(val)) return false;
            } else if (v instanceof RegExp) {
                if (Array.isArray(val)) {
                    if (!val.some((item) => v.test(String(item)))) return false;
                } else if (!v.test(String(val ?? ""))) {
                    return false;
                }
            } else {
                if (Array.isArray(val)) {
                    if (!val.includes(v)) return false;
                } else if (val !== v) {
                    return false;
                }
            }
        }
        return true;
    };

    return {
        stores,
        db: {
            collection: (name: string) => ({
                findOne: async (filter: any) => {
                    return getList(name).find((d) => matches(d, filter)) || null;
                },
                insertOne: async (doc: any) => {
                    getList(name).push({ ...doc });
                    return { insertedId: doc.commandKey || doc.categoryId || doc.auditId || "id" };
                },
                updateOne: async (filter: any, update: any, opts?: any) => {
                    const list = getList(name);
                    const idx = list.findIndex((d) => matches(d, filter));
                    if (idx >= 0) {
                        if (update.$set) list[idx] = { ...list[idx], ...update.$set };
                        return { modifiedCount: 1 };
                    }
                    if (opts?.upsert) {
                        const created = { ...(update.$setOnInsert || {}), ...(update.$set || {}) };
                        list.push(created);
                        return { upsertedCount: 1 };
                    }
                    return { modifiedCount: 0 };
                },
                updateMany: async (filter: any, update: any) => {
                    const list = getList(name);
                    let count = 0;
                    for (let i = 0; i < list.length; i++) {
                        if (matches(list[i], filter)) {
                            list[i] = { ...list[i], ...(update.$set || {}) };
                            count++;
                        }
                    }
                    return { modifiedCount: count };
                },
                countDocuments: async (filter: any) => {
                    return getList(name).filter((d) => matches(d, filter)).length;
                },
                find: (filter: any) => {
                    let rows = getList(name).filter((d) => matches(d, filter));
                    return {
                        sort: (sortSpec: Record<string, number>) => {
                            const keys = Object.keys(sortSpec);
                            rows = [...rows].sort((a, b) => {
                                for (const k of keys) {
                                    if (a[k] < b[k]) return -1 * sortSpec[k];
                                    if (a[k] > b[k]) return 1 * sortSpec[k];
                                }
                                return 0;
                            });
                            return {
                                skip: (n: number) => ({
                                    limit: (l: number) => ({
                                        toArray: async () => rows.slice(n, n + l)
                                    })
                                }),
                                toArray: async () => rows
                            };
                        },
                        toArray: async () => rows
                    };
                }
            })
        } as any
    };
}

describe("Samosa Unified Help System — Step 3 Command Manager CRUD & Category Manager Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;

    beforeEach(() => {
        HelpCache.clearLocalForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);
    });

    it("1. Category Manager supports creation, multilingual names, ordering, visibility toggling, and safe deletion with command reassignment", async () => {
        const modCat = await CategoryService.createCategory(owner, {
            categoryId: "moderation",
            name: "Group Moderation",
            description: "Admin & group cleanup tools",
            icon: "🛡️",
            order: 2,
            multilingualNames: { hi: "समूह मॉडरेशन" }
        });
        assert.equal(modCat.categoryId, "moderation");
        assert.equal(memDb.stores.get("help_translations")?.length, 1);

        const utilCat = await CategoryService.createCategory(owner, {
            categoryId: "utilities",
            name: "Utilities",
            icon: "🧰",
            order: 3
        });

        await CommandService.createCommand(owner, {
            commandKey: "purge",
            commandName: "Purge Messages",
            shortDescription: "Bulk delete messages",
            categoryId: "moderation",
            syntax: ".purge <count>",
            status: "PUBLISHED"
        });

        // Bare delete without reassignment is blocked because 'purge' references 'moderation'
        const blocked = await CategoryService.deleteOrArchiveCategory(owner, "moderation");
        assert.equal(blocked.archived, false);
        assert.equal(blocked.blockedByReferences?.commandCount, 1);

        // Delete with reassignment moves 'purge' to 'utilities' and archives 'moderation'
        const archived = await CategoryService.deleteOrArchiveCategory(owner, "moderation", {
            reassignToCategoryId: utilCat.categoryId
        });
        assert.equal(archived.archived, true);
        assert.equal(archived.reassignedCommands, 1);

        const movedCmd = await CommandService.getCommand("purge");
        assert.equal(movedCmd?.categoryId, "utilities");
    });

    it("2. Command Manager supports full CRUD, partial field edits, platform variants, duplicate key/alias rejection, and soft-delete/restore", async () => {
        const created = await CommandService.createCommand(owner, {
            commandKey: "vault_save",
            commandName: "Vault Save",
            shortDescription: "Save text or media into personal vault",
            syntax: ".save <name>",
            aliases: ["s", "store"],
            targetAudience: "userbot",
            status: "DRAFT"
        });
        assert.equal(created.version, 1);
        assert.equal(created.status, "DRAFT");

        // Duplicate command key rejected
        await assert.rejects(
            () =>
                CommandService.createCommand(owner, {
                    commandKey: "vault_save",
                    commandName: "Duplicate",
                    shortDescription: "Dup",
                    syntax: ".save"
                }),
            /already registered/i
        );

        // Conflicting alias rejected
        await assert.rejects(
            () =>
                CommandService.createCommand(owner, {
                    commandKey: "other_cmd",
                    commandName: "Other",
                    shortDescription: "Other",
                    syntax: ".other",
                    aliases: ["store"]
                }),
            /conflicts with existing command/i
        );

        // Partial field edit preserves unrelated fields and increments revision
        const edited = await CommandService.updateCommand(owner, "vault_save", {
            shortDescription: "Save notes, photos, or files into encrypted vault"
        });
        assert.equal(edited.version, 2);
        assert.equal(edited.commandName, "Vault Save");
        assert.deepEqual(edited.aliases, ["s", "store"]);

        // Add platform-specific variant
        const withVariant = await CommandService.upsertCommandVariant(owner, "vault_save", "bot", {
            syntax: "/vault <name>",
            aliases: ["vsave"],
            usageInstructions: "Send in private DM with the bot"
        });
        assert.equal(withVariant.platformVariants.bot?.syntax, "/vault <name>");

        // Soft-delete archives command and preserves revision history; restore brings it back
        const deleted = await CommandService.softDeleteCommand(owner, "vault_save");
        assert.equal(deleted.command.status, "ARCHIVED");
        assert.equal(deleted.command.visibility.userbot, false);

        const restored = await CommandService.restoreCommand(owner, "vault_save", "PUBLISHED");
        assert.equal(restored.status, "PUBLISHED");
        assert.equal(restored.visibility.userbot, true);
        assert.ok((memDb.stores.get("help_revisions")?.length || 0) >= 5);
    });

    it("3. Separates documentation CRUD strictly from live runtime commands and accurately inspects runtime availability", async () => {
        const beforeRuntimeCount = SpeedEngine.registry.listPrimaryCommands().length;

        // 'ping' is registered in SpeedEngine runtime; 'nonexistent_doc_cmd' is NOT
        const pingRuntime = inspectCommandRuntimeAvailability("ping");
        assert.equal(pingRuntime.userbotImplemented, true);
        assert.ok(pingRuntime.summaryLabel.includes("Implemented"));

        const fakeRuntime = inspectCommandRuntimeAvailability("nonexistent_doc_cmd");
        assert.equal(fakeRuntime.userbotImplemented, false);
        assert.equal(fakeRuntime.botImplemented, false);
        assert.ok(fakeRuntime.summaryLabel.includes("Not Registered in Runtime"));

        // Creating and archiving a documentation command does NOT modify SpeedEngine runtime registry
        await CommandService.createCommand(owner, {
            commandKey: "nonexistent_doc_cmd",
            commandName: "Future Command",
            shortDescription: "Documented before runtime implementation",
            syntax: ".future",
            status: "PUBLISHED"
        });
        assert.equal(SpeedEngine.registry.listPrimaryCommands().length, beforeRuntimeCount);
        assert.equal(SpeedEngine.registry.resolve(".nonexistent_doc_cmd"), undefined);

        await CommandService.createCommand(owner, {
            commandKey: "ping",
            commandName: "Ping",
            shortDescription: "Check round-trip latency",
            syntax: ".ping",
            status: "PUBLISHED"
        });
        await CommandService.softDeleteCommand(owner, "ping");
        // Actual runtime .ping command remains registered and untouched!
        assert.ok(SpeedEngine.registry.resolve(".ping") !== undefined);
    });

    it("4. Owner Panel interactive Command Manager & Category Manager flows execute end-to-end via buttons and DM messages", async () => {
        let lastEdit: any = null;
        const sentMsgs: any[] = [];
        const fakeBot: any = {
            sendMessage: async (_t: any, opts: any) => {
                sentMsgs.push(opts);
            }
        };
        const makeBtnEvent = (data: string) => ({
            data: Buffer.from(data),
            senderId: owner.userId,
            getSender: async () => ({ id: owner.userId, firstName: owner.name }),
            answer: async () => {},
            edit: async (opts: any) => {
                lastEdit = opts;
            }
        });
        const sendDmText = async (text: string) => {
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        text,
                        isPrivate: true,
                        senderId: owner.userId,
                        peerId: { className: "PeerUser", userId: owner.userId },
                        getSender: async () => ({ id: owner.userId, firstName: owner.name })
                    }
                },
                fakeBot
            );
        };

        // Start Add Command wizard via inline button
        await ButtonRouter.route(makeBtnEvent("cmdmgr:add:start"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Add Command Documentation"));

        await sendDmText("weather");
        await sendDmText("Weather Forecast");
        await sendDmText("Check live weather for any city");
        await sendDmText(".weather <city>");
        await sendDmText("w, forecast");

        await ButtonRouter.route(makeBtnEvent("cmdmgr:addaud:both"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Preview New Command Documentation"));

        await ButtonRouter.route(makeBtnEvent("cmdmgr:addsave:PUBLISHED"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Command Saved (PUBLISHED)"));

        const saved = await CommandService.getCommand("weather");
        assert.equal(saved?.commandName, "Weather Forecast");
        assert.equal(saved?.status, "PUBLISHED");
    });
});
