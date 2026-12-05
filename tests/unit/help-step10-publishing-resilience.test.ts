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
import { HelpPermissions } from "../../src/features/help/permissions/help-permissions";
import { CategoryService } from "../../src/features/help/categories/category-service";
import { CommandService } from "../../src/features/help/commands/command-service";
import { GuideService } from "../../src/features/help/guides/guide-service";
import { RevisionService } from "../../src/features/help/publishing/revision-service";
import { HelpCenterEngine } from "../../src/features/help/shared/help-engine";
import { SearchService, clearSearchRateLimitForTests } from "../../src/features/help/search/search-service";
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
        for (const [k, v] of Object.entries(filter)) {
            if (k.startsWith("visibility.")) {
                const sub = k.split(".")[1];
                if (Boolean(doc.visibility?.[sub]) !== Boolean(v)) return false;
                continue;
            }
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
                updateOne: async (filter: any, update: any, opts?: any) => {
                    const list = getList(name);
                    const idx = list.findIndex((d) => matches(d, filter));
                    if (idx >= 0) {
                        if (update.$set) list[idx] = { ...list[idx], ...update.$set };
                        return { modifiedCount: 1 };
                    }
                    if (opts?.upsert) {
                        list.push({ ...(update.$setOnInsert || {}), ...(update.$set || {}) });
                        return { upsertedCount: 1 };
                    }
                    return { modifiedCount: 0 };
                },
                countDocuments: async (filter: any) =>
                    getList(name).filter((d) => matches(d, filter)).length,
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
                                limit: (l: number) => ({
                                    toArray: async () => rows.slice(0, l)
                                }),
                                toArray: async () => rows
                            };
                        },
                        limit: (l: number) => ({
                            toArray: async () => rows.slice(0, l)
                        }),
                        toArray: async () => rows
                    };
                }
            })
        } as any
    };
}

describe("Samosa Unified Help System — Step 10 Publishing, Revisions, Visibility & Resilience Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;

    beforeEach(() => {
        HelpCache.clearLocalForTests();
        HelpPermissions.clearFallbackForTests();
        clearSearchRateLimitForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);
    });

    it("1. Records revision snapshots and executes safe rollback with RBAC enforcement and cache invalidation", async () => {
        await CommandService.createCommand(owner, {
            commandKey: "speed",
            commandName: "Speed Benchmark v1",
            shortDescription: "Original v1 description",
            syntax: ".speed",
            status: "PUBLISHED"
        });

        await CommandService.updateCommand(owner, "speed", {
            commandName: "Speed Benchmark v2 (Broken Edit)",
            shortDescription: "Accidental overwrite"
        });

        const v2Detail = await HelpCenterEngine.getCommandDetails({
            platform: "userbot",
            commandKey: "speed"
        });
        assert.equal(v2Detail?.commandName, "Speed Benchmark v2 (Broken Edit)");

        const revList = await RevisionService.listRevisions({
            entityType: "command",
            entityId: "speed"
        });
        const v1Rev = revList.items.find((r) => r.version === 1);
        assert.ok(v1Rev);

        // Unauthorized sub-admin without help.revision.restore cannot restore
        const editorAdmin = "99001122";
        await HelpPermissions.grantPermission(owner.userId, editorAdmin, "help.command.edit");
        await assert.rejects(
            () =>
                RevisionService.restoreRevision(
                    { userId: editorAdmin, name: "Editor" },
                    v1Rev!.revisionId
                ),
            /Missing required documentation permission: help\.revision\.restore/i
        );

        // Owner restores v1 -> creates v3 and invalidates cached v2 immediately
        const restored = await RevisionService.restoreRevision(owner, v1Rev!.revisionId);
        assert.equal(restored.newRevision.version, 3);

        const afterRestoreDetail = await HelpCenterEngine.getCommandDetails({
            platform: "userbot",
            commandKey: "speed"
        });
        assert.equal(afterRestoreDetail?.commandName, "Speed Benchmark v1");
        assert.equal(afterRestoreDetail?.shortDescription, "Original v1 description");
    });

    it("2. Platform Visibility Manager toggles Bot, Userbot, and Web visibility independently and bulk-publishes valid drafts", async () => {
        await CategoryService.createCategory(owner, {
            categoryId: "ops",
            name: "Operations",
            status: "DRAFT"
        });

        await CommandService.createCommand(owner, {
            commandKey: "clean",
            commandName: "Chat Cleaner",
            shortDescription: "Purge messages quickly",
            categoryId: "ops",
            syntax: ".clean",
            status: "DRAFT"
        });

        // Invalid guide draft (broken command reference) should be skipped during bulk publish
        await GuideService.createGuide(owner, {
            guideId: "broken_guide",
            title: "Broken Guide",
            intro: "References missing command",
            relatedCommandKey: "nonexistent_cmd_xyz",
            status: "DRAFT"
        });

        const bulkRes = await RevisionService.publishAllReadyDrafts(owner);
        assert.equal(bulkRes.publishedCount, 2); // 'ops' category + 'clean' command
        assert.equal(bulkRes.skipped.length, 1);
        assert.equal(bulkRes.skipped[0].entityId, "broken_guide");

        // Initially visible on Bot, Userbot, and Web
        assert.ok(
            await HelpCenterEngine.getCommandDetails({ platform: "web", commandKey: "clean" })
        );

        // Hide 'clean' on Website while keeping Bot & Userbot visible
        await RevisionService.setEntityPlatformVisibility(owner, "command", "clean", {
            bot: true,
            userbot: true,
            web: false
        });

        assert.equal(
            await HelpCenterEngine.getCommandDetails({ platform: "web", commandKey: "clean" }),
            null
        );
        assert.ok(
            await HelpCenterEngine.getCommandDetails({ platform: "bot", commandKey: "clean" })
        );
        assert.ok(
            await HelpCenterEngine.getCommandDetails({ platform: "userbot", commandKey: "clean" })
        );
    });

    it("3. Owner Panel sub-admin delegation workflow and failure resilience degrade gracefully", async () => {
        const fakeBot: any = { sendMessage: async () => {} };
        const makeBtnEvent = (data: string) => ({
            data: Buffer.from(data),
            senderId: owner.userId,
            getSender: async () => ({ id: owner.userId, firstName: owner.name }),
            answer: async () => {},
            edit: async () => {}
        });

        // Grant sub-admin access via Owner Panel UI flow
        await ButtonRouter.route(makeBtnEvent("pubmgr:grant"), fakeBot, "SamosaBot");
        await BotEvents.handleMessageEvent(
            {
                message: {
                    text: "66554433",
                    isPrivate: true,
                    senderId: owner.userId,
                    peerId: { className: "PeerUser", userId: owner.userId },
                    getSender: async () => ({ id: owner.userId, firstName: owner.name })
                }
            },
            fakeBot
        );

        assert.equal(await HelpPermissions.hasPermission("66554433", "help.guide.edit"), true);
        assert.equal(await HelpPermissions.hasPermission("66554433", "help.publish"), false);

        // Revoke sub-admin access via Owner Panel button
        await ButtonRouter.route(makeBtnEvent("pubmgr:revoke:66554433"), fakeBot, "SamosaBot");
        assert.equal(await HelpPermissions.hasPermission("66554433", "help.guide.edit"), false);

        // Failure resilience: search rate-limit protection handles rapid bursts safely without crashing
        for (let i = 0; i < 45; i++) {
            await SearchService.search({
                query: "ping",
                platform: "web",
                actorId: "burst_client"
            });
        }
        await assert.rejects(
            () =>
                SearchService.search({
                    query: "ping",
                    platform: "web",
                    actorId: "burst_client"
                }),
            /rate limit/i
        );
    });
});
