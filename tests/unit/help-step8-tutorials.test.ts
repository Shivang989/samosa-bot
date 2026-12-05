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
import { TutorialService } from "../../src/features/help/tutorials/tutorial-service";
import { clearTutorialRunnerStateForTests } from "../../src/features/help/tutorials/tutorial-runner";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { dispatchUserCommand } from "../../src/telegram/router/commands";
import { SpeedEngine } from "../../src/speed/engine";
import { SessionIdentity } from "../../src/telegram/types";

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
                        if (update.$addToSet) {
                            for (const [k, val] of Object.entries(update.$addToSet)) {
                                const arr = Array.isArray(list[idx][k]) ? list[idx][k] : [];
                                if (!arr.includes(val)) arr.push(val);
                                list[idx][k] = arr;
                            }
                        }
                        return { modifiedCount: 1 };
                    }
                    if (opts?.upsert) {
                        const created: any = {
                            ...(update.$setOnInsert || {}),
                            ...(update.$set || {})
                        };
                        if (update.$addToSet) {
                            for (const [k, val] of Object.entries(update.$addToSet)) {
                                created[k] = [val];
                            }
                        }
                        list.push(created);
                        return { upsertedCount: 1 };
                    }
                    return { modifiedCount: 0 };
                },
                countDocuments: async (filter: any) =>
                    getList(name).filter((d) => matches(d, filter)).length,
                find: (filter: any) => {
                    let rows = getList(name).filter((d) => matches(d, filter));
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

describe("Samosa Unified Help System — Step 8 Interactive Tutorials System Suite", () => {
    const owner = { userId: "8210345021", name: "Shivang" };
    let memDb: ReturnType<typeof createInMemoryHelpDb>;

    beforeEach(() => {
        HelpCache.clearLocalForTests();
        HelpPermissions.clearFallbackForTests();
        clearTutorialRunnerStateForTests();
        memDb = createInMemoryHelpDb();
        setHelpDbForTests(memDb.db);
    });

    it("1. Validates tutorial structure, quiz options, and media references prior to publishing", async () => {
        const tut = await TutorialService.createTutorial(owner, {
            tutorialId: "invalid_tut",
            title: "Incomplete Tutorial",
            summary: "Missing steps initially",
            kind: "QUIZ",
            status: "DRAFT"
        });
        assert.equal(tut.status, "DRAFT");

        // Publishing with 0 steps is blocked
        await assert.rejects(
            () => TutorialService.publishTutorial(owner, "invalid_tut"),
            /at least one step/i
        );

        // Adding a quiz step with an invalid correctOptionId is blocked on publish
        await TutorialService.addStep(owner, "invalid_tut", {
            title: "Broken Quiz",
            body: "Test",
            isQuiz: true,
            question: "What prefix runs Samosa commands?",
            options: [
                { optionId: "A", label: "." },
                { optionId: "B", label: "!" }
            ],
            correctOptionId: "Z"
        });

        await assert.rejects(
            () => TutorialService.publishTutorial(owner, "invalid_tut"),
            /invalid or missing correctOptionId/i
        );
    });

    it("2. Executes end-to-end Bot inline tutorial + server-side quiz validation without leaking answer keys", async () => {
        await CommandService.createCommand(owner, {
            commandKey: "save",
            commandName: "Vault Save",
            shortDescription: "Save notes and media to encrypted vault",
            syntax: ".save <name>",
            status: "PUBLISHED"
        });

        await TutorialService.createTutorial(owner, {
            tutorialId: "vault_mastery",
            title: "Vault Mastery Walkthrough",
            summary: "Learn how to store and retrieve encrypted vault items.",
            kind: "WORKFLOW",
            relatedCommandKey: "save",
            steps: [
                {
                    title: "Saving a Note",
                    body: "Reply to any text or media message with `.save my_note`."
                },
                {
                    title: "Knowledge Check",
                    body: "Verify your understanding of Vault vs Sticker commands.",
                    isQuiz: true,
                    question: "Which command converts a photo to a sticker instead of saving to the vault?",
                    options: [
                        { optionId: "A", label: ".s my_photo" },
                        { optionId: "B", label: ".s (with no name)" },
                        { optionId: "C", label: ".get my_photo" }
                    ],
                    correctOptionId: "B",
                    explanation: "`.s` alone converts a replied photo into a sticker, while `.s <name>` saves it to your vault."
                }
            ],
            status: "PUBLISHED"
        });

        // Public view strips correctOptionId so clients never receive the answer key
        const publicView = await TutorialService.getLocalizedTutorialForUser(
            "vault_mastery",
            "bot",
            "en"
        );
        assert.ok(publicView);
        assert.equal((publicView.steps[1] as any).correctOptionId, undefined);

        let lastEdit: any = null;
        const makeBtnEvent = (data: string) => ({
            data: Buffer.from(data),
            senderId: "7701",
            getSender: async () => ({ id: "7701", firstName: "Kabir" }),
            answer: async () => {},
            edit: async (opts: any) => {
                lastEdit = opts;
            }
        });

        // 1. Start tutorial -> Step 1
        await ButtonRouter.route(makeBtnEvent("helptut:start:vault_mastery"), {} as any, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Vault Mastery Walkthrough"));
        assert.ok(lastEdit?.text.includes("Step 1: Saving a Note"));

        // 2. Advance to Step 2 (Quiz) -> Complete button is NOT unlocked until quiz is solved
        await ButtonRouter.route(makeBtnEvent("helptut:step:vault_mastery:1"), {} as any, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Knowledge Check"));
        const labelsBeforeSolve = lastEdit.buttons.flat().map((b: any) => b.text);
        assert.ok(!labelsBeforeSolve.some((l: string) => l.includes("Complete Tutorial")));

        // 3. Submit wrong answer 'A' -> rejected server-side, Complete Tutorial stays locked
        await ButtonRouter.route(makeBtnEvent("helptut:ans:vault_mastery:1:A"), {} as any, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Not quite"));
        const labelsAfterWrong = lastEdit.buttons.flat().map((b: any) => b.text);
        assert.ok(!labelsAfterWrong.some((l: string) => l.includes("Complete Tutorial")));

        // 4. Submit right answer 'B' -> accepted server-side, Complete Tutorial unlocks
        await ButtonRouter.route(makeBtnEvent("helptut:ans:vault_mastery:1:B"), {} as any, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Correct!"));
        const labelsAfterRight = lastEdit.buttons.flat().map((b: any) => b.text);
        assert.ok(labelsAfterRight.some((l: string) => l.includes("Complete Tutorial")));

        // 5. Complete tutorial -> saved to user progress
        await ButtonRouter.route(makeBtnEvent("helptut:done:vault_mastery"), {} as any, "SamosaBot");
        assert.ok(lastEdit?.text.includes("Tutorial Completed"));
        const completed = await TutorialService.getUserCompletedTutorials("7701");
        assert.deepEqual(completed, ["vault_mastery"]);
    });

    it("3. Supports Userbot `.help tutorial <id> [step] [answer]` interactive progression and completion tracking", async () => {
        await TutorialService.createTutorial(owner, {
            tutorialId: "ub_basics",
            title: "Userbot Basics",
            summary: "Master . and # prefixes",
            kind: "STEP_BY_STEP",
            steps: [
                {
                    title: "Dual Prefixes",
                    body: "Every userbot command works with both `.` and `#`."
                },
                {
                    title: "Prefix Quiz",
                    body: "Test prefix rules",
                    isQuiz: true,
                    question: "Are .ping and #ping equivalent?",
                    options: [
                        { optionId: "A", label: "Yes, both trigger ping" },
                        { optionId: "B", label: "No, #ping is disabled" }
                    ],
                    correctOptionId: "A",
                    explanation: "Both `.` and `#` normalize to the same command handler."
                }
            ],
            status: "PUBLISHED"
        });

        const identity: SessionIdentity = {
            userId: "8802",
            firstName: "Meera",
            role: "USER",
            connectedAt: new Date()
        };

        const edits: string[] = [];
        const runCmd = async (text: string) => {
            const msg = {
                text,
                peerId: { userId: 8802 },
                edit: async (opts: { text: string }) => {
                    edits.push(opts.text);
                }
            };
            return dispatchUserCommand(msg, {} as any, identity, SpeedEngine.telemetry.nowNs());
        };

        await runCmd(".help tutorial ub_basics");
        assert.ok(edits[0].includes("Step 1: Dual Prefixes"));

        await runCmd(".help tutorial ub_basics 2 B");
        assert.ok(edits[1].includes("Incorrect choice"));

        await runCmd(".help tutorial ub_basics 2 A");
        assert.ok(edits[2].includes("Correct!"));
        assert.ok(edits[2].includes("Tutorial Completed!"));

        const completed = await TutorialService.getUserCompletedTutorials("8802");
        assert.deepEqual(completed, ["ub_basics"]);
    });
});
