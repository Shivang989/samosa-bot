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
import { CommandService } from "../../src/features/help/commands/command-service";
import { MediaService } from "../../src/features/help/media/media-service";
import { GuideService } from "../../src/features/help/guides/guide-service";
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
            if (k.includes(".")) {
                const [parentKey, childKey] = k.split(".");
                const arr = doc[parentKey];
                if (Array.isArray(arr)) {
                    if (!arr.some((item) => item && item[childKey] === v)) return false;
                    continue;
                }
            }
            const val = doc[k];
            if (v && typeof v === "object" && !(v instanceof RegExp)) {
                const cond = v as any;
                if ("$ne" in cond && val === cond.$ne) return false;
                if ("$in" in cond && !cond.$in.includes(val)) return false;
            } else if (v instanceof RegExp) {
                if (!v.test(String(val ?? ""))) return false;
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
                findOne: async (filter: any) => getList(name).find((d) => matches(d, filter)) || null,
                insertOne: async (doc: any) => {
                    getList(name).push({ ...doc });
                    return { insertedId: doc.guideId || doc.mediaId || doc.auditId || "id" };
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
                deleteOne: async (filter: any) => {
                    const list = getList(name);
                    const idx = list.findIndex((d) => matches(d, filter));
                    if (idx >= 0) {
                        list.splice(idx, 1);
                        return { deletedCount: 1 };
                    }
                    return { deletedCount: 0 };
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

describe("Samosa Unified Help System — Step 4 Guide Editor & Cross-Platform Media Library Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;

    beforeEach(() => {
        HelpCache.clearLocalForTests();
        HelpPermissions.clearFallbackForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);
    });

    it("1. Media Library stores separate Bot fileId and Userbot MTProto references under one shared mediaId, detects unused media, and prevents unsafe deletion", async () => {
        const asset = await MediaService.registerMedia(owner, {
            mediaId: "vault_demo_vid",
            name: "Vault Walkthrough Video",
            description: "Shows .save and .get in action",
            assetType: "video",
            botFileId: "BAACAgUAAxkBAAIBotFileId123",
            userbotFileRef: {
                telegramId: "9876543210",
                accessHash: "1122334455",
                fileReferenceBase64: Buffer.from("ref_bytes").toString("base64"),
                mimeType: "video/mp4"
            },
            webUrl: "https://cdn.example.com/vault-demo.mp4"
        });

        assert.equal(asset.mediaId, "vault_demo_vid");
        assert.equal(asset.botFileId, "BAACAgUAAxkBAAIBotFileId123");
        assert.equal(asset.userbotFileRef?.telegramId, "9876543210");

        // Initially unused
        const unusedBefore = await MediaService.findUnusedMedia();
        assert.equal(unusedBefore.length, 1);

        // Attach to a guide -> no longer unused, and unsafe deletion is blocked
        await GuideService.createGuide(owner, {
            guideId: "g_vault",
            title: "Using Personal Vault",
            intro: "Save and retrieve notes or media securely",
            blocks: [
                {
                    type: "video",
                    title: "Video Demo",
                    content: "Watch how .save works",
                    mediaId: "vault_demo_vid"
                }
            ]
        });

        const unusedAfter = await MediaService.findUnusedMedia();
        assert.equal(unusedAfter.length, 0);

        const delBlocked = await MediaService.deleteMediaSafely(owner, "vault_demo_vid");
        assert.equal(delBlocked.deleted, false);
        assert.deepEqual(delBlocked.blockedByReferences?.guideIds, ["g_vault"]);

        // Test resilient fallback delivery when media dispatch fails
        const brokenClient: any = {
            sendFile: async () => {
                throw new Error("TELEGRAM_MEDIA_ERROR");
            }
        };
        const delivered = await MediaService.deliverMediaWithFallback({
            client: brokenClient,
            target: "12345",
            platform: "bot",
            media: asset
        });
        assert.equal(delivered, false);
    });

    it("2. Guide Editor builds structured blocks, edits/reorders/deletes blocks, filters preview by platform, and validates references on publish", async () => {
        await CommandService.createCommand(owner, {
            commandKey: "assist",
            commandName: "AI Assistant",
            shortDescription: "Autonomous away reply assistant",
            syntax: ".assist on",
            status: "PUBLISHED"
        });

        const guide = await GuideService.createGuide(owner, {
            guideId: "assist_guide",
            title: "Autonomous AI Assistant Guide",
            intro: "Configure Samosa to reply intelligently while you are away.",
            relatedCommandKey: "assist",
            status: "DRAFT"
        });
        assert.equal(guide.status, "DRAFT");

        const { block: b1 } = await GuideService.addBlock(owner, "assist_guide", {
            type: "steps",
            title: "Setup Steps",
            content: "Enable assist; Set away persona",
            items: ["Run .assist on in any chat", "Set custom persona with .persona"]
        });

        const { block: b2 } = await GuideService.addBlock(owner, "assist_guide", {
            type: "code",
            title: "Userbot Prefix Syntax",
            content: ".assist on\n#assist off",
            platforms: ["userbot"]
        });

        const { block: b3 } = await GuideService.addBlock(owner, "assist_guide", {
            type: "note",
            title: "Bot DM Control",
            content: "Manage session status from the Bot DM dashboard.",
            platforms: ["bot"]
        });

        // Reorder b3 up above b2
        const reordered = await GuideService.moveBlock(owner, "assist_guide", b3.blockId, "up");
        assert.equal(reordered.blocks[1].blockId, b3.blockId);

        // Edit b1 content
        const edited = await GuideService.updateBlock(owner, "assist_guide", b1.blockId, {
            title: "Quick Start Steps"
        });
        assert.equal(edited.blocks[0].title, "Quick Start Steps");

        // Platform preview isolates platform-specific blocks accurately
        const botPreview = GuideService.renderGuideForPlatform(edited, "bot");
        assert.ok(botPreview.includes("Quick Start Steps"));
        assert.ok(botPreview.includes("Bot DM Control"));
        assert.ok(!botPreview.includes("Userbot Prefix Syntax"));

        const userbotPreview = GuideService.renderGuideForPlatform(edited, "userbot");
        assert.ok(userbotPreview.includes("Userbot Prefix Syntax"));
        assert.ok(!userbotPreview.includes("Bot DM Control"));

        // Sub-admin with help.guide.edit but WITHOUT help.publish cannot publish
        const editorAdmin = "55443322";
        await HelpPermissions.grantPermission(owner.userId, editorAdmin, "help.guide.edit");
        await assert.rejects(
            () => GuideService.publishGuide({ userId: editorAdmin, name: "Editor" }, "assist_guide"),
            /Missing required documentation permission: help\.publish/i
        );

        // Adding a broken media reference fails publish validation
        const { block: brokenBlk } = await GuideService.addBlock(owner, "assist_guide", {
            type: "image",
            content: "Missing image",
            mediaId: "nonexistent_media_id"
        });
        await assert.rejects(
            () => GuideService.publishGuide(owner, "assist_guide"),
            /does not exist in Media Library/i
        );

        // Removing the broken block allows publish to succeed and bumps cache version
        await GuideService.deleteBlock(owner, "assist_guide", brokenBlk.blockId);
        const vBefore = await HelpCache.getPublishedVersion();
        const published = await GuideService.publishGuide(owner, "assist_guide");
        const vAfter = await HelpCache.getPublishedVersion();
        assert.equal(published.status, "PUBLISHED");
        assert.ok(vAfter > vBefore);
    });

    it("3. Interactive Guide Editor and Media Library DM workflows execute end-to-end", async () => {
        let lastEdit: any = null;
        const fakeBot: any = {
            sendMessage: async () => {}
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

        await ButtonRouter.route(makeBtnEvent("guidemgr:create"), fakeBot, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Create Structured Guide"));

        await sendDmText("quick_start");
        await sendDmText("Samosa Quick Start");
        await sendDmText("Get started with Samosa in 60 seconds");
        await sendDmText("-");

        const created = await GuideService.getGuide("quick_start");
        assert.equal(created?.title, "Samosa Quick Start");
        assert.equal(created?.status, "DRAFT");

        // Register web media via Media Library DM flow
        await ButtonRouter.route(makeBtnEvent("mediamgr:upload"), fakeBot, "SamosaBot");
        await sendDmText("https://example.com/banner.png | Samosa Banner");

        const mediaList = await MediaService.listMedia();
        assert.equal(mediaList.total, 1);
        assert.equal(mediaList.items[0].name, "Samosa Banner");
        assert.equal(mediaList.items[0].webUrl, "https://example.com/banner.png");
    });
});
