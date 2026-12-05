import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";
process.env.OWNER_IDS = "8210345021";

import { loadHelpPermissionsMigrationSql } from "../../src/data/postgres/client";
import { HelpCache } from "../../src/features/help/cache/help-cache";
import { HelpPermissions } from "../../src/features/help/permissions/help-permissions";
import { HelpAudit } from "../../src/features/help/audit/help-audit";
import { ensureHelpIndexes, setHelpDbForTests } from "../../src/features/help/shared/collections";

describe("Samosa Unified Help System — Step 1 Foundation Suite", () => {
    beforeEach(() => {
        HelpCache.clearLocalForTests();
        HelpPermissions.clearFallbackForTests();
        HelpAudit.clearFallbackForTests();
        setHelpDbForTests(null);
    });

    it("1. Loads versioned PostgreSQL help_admin_permissions migration SQL cleanly", () => {
        const sql = loadHelpPermissionsMigrationSql();
        assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS help_admin_permissions"));
        assert.ok(sql.includes("PRIMARY KEY (user_id, permission)"));
    });

    it("2. Enforces granular RBAC permissions, root owner authority, and prevents admin self-escalation", async () => {
        const rootOwner = "8210345021";
        const subAdmin = "99001122";
        const regularUser = "44556677";

        assert.equal(await HelpPermissions.hasPermission(rootOwner, "help.publish"), true);
        assert.equal(await HelpPermissions.hasPermission(subAdmin, "help.command.create"), false);

        // Root owner grants command creation + permission management to subAdmin
        await HelpPermissions.grantPermission(rootOwner, subAdmin, "help.command.create");
        await HelpPermissions.grantPermission(rootOwner, subAdmin, "help.permission.manage");
        assert.equal(await HelpPermissions.hasPermission(subAdmin, "help.command.create"), true);

        // SubAdmin CANNOT grant additional permissions to themselves (self-escalation blocked)
        await assert.rejects(
            () => HelpPermissions.grantPermission(subAdmin, subAdmin, "help.publish"),
            /cannot grant additional permissions to themselves/i
        );

        // Regular user cannot create commands or manage permissions
        await assert.rejects(
            () => HelpPermissions.requirePermission(regularUser, "help.command.create"),
            /Missing required documentation permission/i
        );

        // Root owner cannot have permissions revoked
        await assert.rejects(
            () => HelpPermissions.revokePermission(rootOwner, rootOwner, "help.publish"),
            /cannot be revoked/i
        );
    });

    it("3. Versioned cache invalidates stale entries atomically when published version bumps", async () => {
        let dbReads = 0;
        const v1 = await HelpCache.getOrLoad("commands:bot:en", async () => {
            dbReads += 1;
            return ["ping_v1"];
        });
        assert.deepEqual(v1, ["ping_v1"]);
        assert.equal(dbReads, 1);

        // Cached read does not re-query DB
        const cached = await HelpCache.getOrLoad("commands:bot:en", async () => {
            dbReads += 1;
            return ["should_not_run"];
        });
        assert.deepEqual(cached, ["ping_v1"]);
        assert.equal(dbReads, 1);

        // Publishing bumps version -> loads fresh v2 data
        await HelpCache.bumpPublishedVersion();
        const v2 = await HelpCache.getOrLoad("commands:bot:en", async () => {
            dbReads += 1;
            return ["ping_v2"];
        });
        assert.deepEqual(v2, ["ping_v2"]);
        assert.equal(dbReads, 2);
    });

    it("4. Creates all MongoDB documentation indexes and records audit entries gracefully", async () => {
        const createdIndexes: Array<{ col: string; spec: any; opts: any }> = [];
        const insertedAudits: any[] = [];

        const mockDb: any = {
            collection: (name: string) => ({
                createIndex: async (spec: any, opts: any) => {
                    createdIndexes.push({ col: name, spec, opts });
                    return `${name}_idx`;
                },
                insertOne: async (doc: any) => {
                    insertedAudits.push(doc);
                    return { insertedId: doc.auditId };
                },
                find: () => ({
                    sort: () => ({
                        skip: () => ({
                            limit: () => ({
                                toArray: async () => [...insertedAudits]
                            })
                        })
                    })
                })
            })
        };

        setHelpDbForTests(mockDb);
        await ensureHelpIndexes();
        assert.ok(createdIndexes.length >= 14);
        assert.ok(
            createdIndexes.some(
                (i) => i.col === "help_translations" && i.opts?.unique === true
            )
        );

        await HelpAudit.record({
            actorId: "8210345021",
            actorName: "Owner",
            action: "COMMAND_CREATED",
            entityType: "command",
            entityId: "ping",
            summary: "Created command documentation for ping"
        });

        const recent = await HelpAudit.listRecent(5);
        assert.equal(recent.length, 1);
        assert.equal(recent[0].entityId, "ping");
        assert.equal(recent[0].actorId, "8210345021");
    });
});
