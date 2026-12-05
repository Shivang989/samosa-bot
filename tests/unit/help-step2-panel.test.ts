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
import { BotEvents } from "../../src/telegram/bot/events";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { HelpPermissions } from "../../src/features/help/permissions/help-permissions";
import { HelpAudit } from "../../src/features/help/audit/help-audit";
import { setHelpDbForTests } from "../../src/features/help/shared/collections";
import { buildOwnerPanelMainMenu } from "../../src/features/panel/control/owner-panel";
import { buildDocManagerMainMenuView } from "../../src/features/panel/views/doc-manager";

registerAllFeatures();

describe("Samosa Unified Help System — Step 2 Owner Panel & Documentation Manager Suite", () => {
    beforeEach(() => {
        HelpPermissions.clearFallbackForTests();
        HelpAudit.clearFallbackForTests();
        setHelpDbForTests(null);
    });

    it("1. Renders Main Owner Panel Menu with all 7 required sections and enforces server-side authorization", async () => {
        const menu = buildOwnerPanelMainMenu();
        const flatLabels = menu.buttons.flat().map((b) => b.text);
        assert.ok(flatLabels.some((t) => t.includes("Overview")));
        assert.ok(flatLabels.some((t) => t.includes("General Settings")));
        assert.ok(flatLabels.some((t) => t.includes("User Management")));
        assert.ok(flatLabels.some((t) => t.includes("Security & Access")));
        assert.ok(flatLabels.some((t) => t.includes("Documentation Manager")));
        assert.ok(flatLabels.some((t) => t.includes("Database Management")));
        assert.ok(flatLabels.some((t) => t.includes("Analytics & Logs")));

        // Unauthorized user blocked from /panel
        const sentMsgs: any[] = [];
        const fakeBot: any = {
            sendMessage: async (_target: any, opts: any) => {
                sentMsgs.push(opts);
            }
        };

        await BotEvents.handleMessageEvent(
            {
                message: {
                    text: "/panel",
                    isPrivate: true,
                    senderId: "555000",
                    peerId: { className: "PeerUser", userId: "555000" },
                    getSender: async () => ({ id: "555000", firstName: "Guest" })
                }
            },
            fakeBot
        );
        assert.equal(sentMsgs.length, 1);
        assert.ok(sentMsgs[0].message.includes("Permission denied"));

        // Unauthorized callback rejected server-side
        let alertMsg = "";
        await ButtonRouter.route(
            {
                data: Buffer.from("panel:docs"),
                senderId: "555000",
                getSender: async () => ({ id: "555000", firstName: "Guest" }),
                answer: async (a: any) => {
                    alertMsg = a?.message || "";
                }
            },
            fakeBot,
            "SamosaBot"
        );
        assert.ok(alertMsg.includes("Permission denied"));
    });

    it("2. Documentation Manager Dashboard fetches live DB counts, quick actions, and real audit logs", async () => {
        const commandsData = [
            { commandKey: "ping", status: "PUBLISHED" },
            { commandKey: "speed", status: "PUBLISHED" },
            { commandKey: "draft_cmd", status: "DRAFT" }
        ];
        const guidesData = [{ guideId: "g_ping", status: "PUBLISHED" }];
        const tutorialsData = [
            { tutorialId: "t_vid", status: "PUBLISHED", kind: "VIDEO_WRITTEN" },
            { tutorialId: "t_quiz", status: "PUBLISHED", kind: "QUIZ" },
            { tutorialId: "t_step", status: "DRAFT", kind: "STEP_BY_STEP" }
        ];
        const auditData = [
            {
                auditId: "a1",
                actorId: "8210345021",
                actorName: "Shivang",
                action: "COMMAND_ADDED",
                entityType: "command",
                entityId: "ping",
                summary: "Added ping command documentation",
                createdAt: new Date("2026-12-05T15:00:00.000Z")
            }
        ];

        const mockDb: any = {
            collection: (name: string) => ({
                countDocuments: async (filter: any) => {
                    if (name === "help_commands") {
                        if (filter?.status === "PUBLISHED") return 2;
                        if (filter?.status === "DRAFT") return 1;
                        return commandsData.length;
                    }
                    if (name === "help_guides") return guidesData.length;
                    if (name === "help_tutorials") {
                        if (filter?.kind === "VIDEO_WRITTEN") return 1;
                        return 2;
                    }
                    return 0;
                },
                find: () => ({
                    sort: () => ({
                        skip: () => ({
                            limit: () => ({
                                toArray: async () => [...auditData]
                            })
                        })
                    })
                })
            })
        };

        setHelpDbForTests(mockDb);

        let lastEdit: any = null;
        await ButtonRouter.route(
            {
                data: Buffer.from("panel:docs"),
                senderId: "8210345021",
                getSender: async () => ({ id: "8210345021", firstName: "Shivang" }),
                answer: async () => {},
                edit: async (opts: any) => {
                    lastEdit = opts;
                }
            },
            {} as any,
            "SamosaBot"
        );

        assert.ok(lastEdit?.text.includes("Samosa Documentation Manager"));
        assert.ok(lastEdit?.text.includes("Total Commands:** `3`"));
        assert.ok(lastEdit?.text.includes("Published Commands:** `2`"));
        assert.ok(lastEdit?.text.includes("Draft Commands:** `1`"));
        assert.ok(lastEdit?.text.includes("Published Guides:** `1`"));
        assert.ok(lastEdit?.text.includes("Video Tutorials:** `1`"));
        assert.ok(lastEdit?.text.includes("Interactive Tutorials:** `2`"));
        assert.ok(lastEdit?.text.includes("Available Languages:** `1`"));
        assert.ok(lastEdit?.text.includes("COMMAND_ADDED"));
        assert.ok(lastEdit?.text.includes("Shivang"));

        const buttonLabels = lastEdit.buttons.flat().map((b: any) => b.text);
        assert.ok(buttonLabels.some((t: string) => t.includes("Add Command")));
        assert.ok(buttonLabels.some((t: string) => t.includes("Create Guide")));
        assert.ok(buttonLabels.some((t: string) => t.includes("Add Tutorial")));
        assert.ok(buttonLabels.some((t: string) => t.includes("Upload Media")));
        assert.ok(buttonLabels.some((t: string) => t.includes("Manage Translations")));
        assert.ok(buttonLabels.some((t: string) => t.includes("Publish Changes")));
    });

    it("3. Documentation Manager Main Menu renders all 11 sections and supports delegated sub-admin access", async () => {
        const menu = buildDocManagerMainMenuView();
        const labels = menu.buttons.flat().map((b) => b.text);

        const expectedSections = [
            "Command Manager",
            "Category Manager",
            "Guide Editor",
            "Media Library",
            "Language Manager",
            "Interactive Tutorials",
            "Search & Discovery",
            "Platform Visibility",
            "Revision History",
            "Publishing & Permissions",
            "Activity Log"
        ];
        for (const section of expectedSections) {
            assert.ok(labels.some((l) => l.includes(section)), `Missing section: ${section}`);
        }
        assert.ok(labels.some((l) => l.includes("Back")));
        assert.ok(labels.some((l) => l.includes("Cancel")));

        // Delegated sub-admin with help.command.create can open Documentation Manager
        const subAdmin = "99887766";
        await HelpPermissions.grantPermission("8210345021", subAdmin, "help.command.create");

        let lastEdit: any = null;
        await ButtonRouter.route(
            {
                data: Buffer.from("docmgr:menu"),
                senderId: subAdmin,
                getSender: async () => ({ id: subAdmin, firstName: "SubAdmin" }),
                answer: async () => {},
                edit: async (opts: any) => {
                    lastEdit = opts;
                }
            },
            {} as any,
            "SamosaBot"
        );
        assert.ok(lastEdit?.text.includes("Documentation Manager — Main Menu"));

        // Sub-admin WITHOUT help.guide.edit is blocked from Guide Editor
        let deniedAlert = "";
        await ButtonRouter.route(
            {
                data: Buffer.from("docmgr:sec:guide"),
                senderId: subAdmin,
                getSender: async () => ({ id: subAdmin, firstName: "SubAdmin" }),
                answer: async (a: any) => {
                    deniedAlert = a?.message || "";
                }
            },
            {} as any,
            "SamosaBot"
        );
        assert.ok(deniedAlert.includes("help.guide.edit"));
    });
});
