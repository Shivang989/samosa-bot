import { Button } from "telegram/tl/custom/button";
import { ENV } from "../../../config/env";
import { BotEvents } from "../../../telegram/bot/events";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { BotMessageContext } from "../../../telegram/types";
import { HelpDocRepo } from "../../help/help.doc-repo";
import { FaqRepo } from "../../help/help.faq-repo";
import { HelpFlowStore } from "../../help/help.flow-store";
import { buildMatrixButtons, escapeTgText } from "../../help/help.matrix";
import { extractVideoFromMessage } from "../../help/help.media";
import { HelpSection } from "../../help/help.types";
import { editMenuMessage } from "../../menus/screens";

function isOwner(userId: string): boolean {
    return Boolean(userId && ENV.OWNER_IDS.includes(String(userId)));
}

export function buildDocManagerMenuView(): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const text = [
        `📚 **Documentation Manager**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Select a documentation section:`
    ].join("\n");

    const buttons = [
        [
            Button.inline("🤖 Bot", Buffer.from("docmgr:bot")),
            Button.inline("⚡ Userbot", Buffer.from("docmgr:userbot"))
        ],
        [Button.inline("❓ FAQs", Buffer.from("docmgr:faqs"))],
        [Button.inline("🔙 Back", Buffer.from("panel:home"))]
    ];

    return { text, buttons };
}

export function buildSectionActionMenuView(section: HelpSection): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const label = section === "bot" ? "Bot" : "Userbot";
    const text = [
        `${section === "bot" ? "🤖" : "⚡"} **${label} Documentation Management**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Choose an action:`
    ].join("\n");

    const buttons = [
        [
            Button.inline("➕ Add", Buffer.from(`docmgr:${section}:add`)),
            Button.inline("✏️ Edit", Buffer.from(`docmgr:${section}:edit:0`))
        ],
        [
            Button.inline("🗑 Delete", Buffer.from(`docmgr:${section}:delete`)),
            Button.inline("🔙 Back", Buffer.from("docmgr:home"))
        ]
    ];

    return { text, buttons };
}

export async function buildOwnerEditMatrixView(
    section: HelpSection,
    page: number
): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const label = section === "bot" ? "Bot" : "Userbot";
    const matrix = await HelpDocRepo.getMatrixPage(section, page, true);
    const buttons = buildMatrixButtons({
        section,
        page: matrix.page,
        totalPages: matrix.totalPages,
        slots: matrix.slots,
        itemPrefix: `docmgr:${section}:item`,
        pagePrefix: `docmgr:${section}:edit`,
        backCallback: `docmgr:${section}`
    });

    return {
        text: `✏️ **Edit ${label} Documentation (Page ${matrix.page + 1}/${matrix.totalPages})**\nSelect a populated button:`,
        buttons
    };
}

export async function buildOwnerDocItemView(
    section: HelpSection,
    docId: string,
    page: number
): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const doc = await HelpDocRepo.getById(docId);
    if (!doc || doc.section !== section) {
        return {
            text: "⚠️ Documentation entry not found.",
            buttons: [[Button.inline("🔙 Back", Buffer.from(`docmgr:${section}:edit:${page}`))]]
        };
    }

    const currentExplanation = doc.explanation ? escapeTgText(doc.explanation) : "No Explanation";
    const videoLine = doc.video ? "✅ Attached" : "⚪ None";

    const text = [
        `📘 **${escapeTgText(doc.displayName)}**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Slot:** Page ${doc.page + 1}, Slot ${doc.slot + 1}`,
        `• **Video:** ${videoLine}`,
        `• **Current Explanation:**`,
        currentExplanation
    ].join("\n");

    const buttons = [
        [
            Button.inline("📝 New Explanation", Buffer.from(`docmgr:${section}:exp:${doc.docId}:${page}`)),
            Button.inline("🎥 Video", Buffer.from(`docmgr:${section}:vid:${doc.docId}:${page}`))
        ],
        [Button.inline("🔙 Back", Buffer.from(`docmgr:${section}:edit:${page}`))]
    ];

    return { text, buttons };
}

export function buildFaqManagementMenuView(): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const text = [
        `❓ **FAQ Management**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Select an action:`
    ].join("\n");

    const buttons = [
        [
            Button.inline("🕒 Not Answered", Buffer.from("docmgr:faqs:unanswered:0")),
            Button.inline("✏️ Edit Answers", Buffer.from("docmgr:faqs:editlist:0"))
        ],
        [
            Button.inline("🗑 Delete Questions", Buffer.from("docmgr:faqs:delete")),
            Button.inline("🚫 Block User", Buffer.from("docmgr:faqs:block"))
        ],
        [Button.inline("🔙 Back", Buffer.from("docmgr:home"))]
    ];

    return { text, buttons };
}

export async function buildOwnerUnansweredFaqView(page: number): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const res = await FaqRepo.listUnansweredPage(page);
    const lines: string[] = [
        `🕒 **Not Answered Questions (Page ${res.page + 1}/${res.totalPages})**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    ];

    if (res.items.length === 0) {
        lines.push("_All submitted questions have been answered._");
    } else {
        for (const item of res.items) {
            lines.push(`Q${item.number}. ${escapeTgText(item.record.questionText)}\nA. Not Answered`, ``);
        }
    }

    const prevData = res.page > 0 ? `docmgr:faqs:unanswered:${res.page - 1}` : "help:noop";
    const nextData = res.page + 1 < res.totalPages ? `docmgr:faqs:unanswered:${res.page + 1}` : "help:noop";

    return {
        text: lines.join("\n").trim(),
        buttons: [
            [
                Button.inline("⬅️ Previous", Buffer.from(prevData)),
                Button.inline("Next ➡️", Buffer.from(nextData))
            ],
            [Button.inline("✍️ Answer", Buffer.from("docmgr:faqs:answer:start"))],
            [Button.inline("🔙 Back", Buffer.from("docmgr:faqs"))]
        ]
    };
}

export async function buildOwnerEditFaqListView(page: number): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const res = await FaqRepo.listPage(page);
    const lines: string[] = [
        `✏️ **Edit FAQ Answers (Page ${res.page + 1}/${res.totalPages})**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    ];

    if (res.items.length === 0) {
        lines.push("_No questions in database._");
    } else {
        for (const item of res.items) {
            const ans = item.record.answerText ? escapeTgText(item.record.answerText) : "Not Answered";
            lines.push(`Q${item.number}. ${escapeTgText(item.record.questionText)}\nA. ${ans}`, ``);
        }
    }

    const prevData = res.page > 0 ? `docmgr:faqs:editlist:${res.page - 1}` : "help:noop";
    const nextData = res.page + 1 < res.totalPages ? `docmgr:faqs:editlist:${res.page + 1}` : "help:noop";

    return {
        text: lines.join("\n").trim(),
        buttons: [
            [
                Button.inline("⬅️ Previous", Buffer.from(prevData)),
                Button.inline("Next ➡️", Buffer.from(nextData))
            ],
            [Button.inline("✏️ Edit", Buffer.from("docmgr:faqs:edit:start"))],
            [Button.inline("🔙 Back", Buffer.from("docmgr:faqs"))]
        ]
    };
}

function parseQuestionNumber(raw: string): number {
    const cleaned = String(raw || "").trim().replace(/^q/i, "");
    const num = Number(cleaned);
    return Number.isInteger(num) && num >= 1 ? num : 0;
}

export async function handleOwnerDocManagerInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    if (!isOwner(ctx.senderId)) return false;

    const flow = await HelpFlowStore.get(ctx.senderId);
    if (!flow || !flow.kind.startsWith("OWNER_")) return false;

    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        await HelpFlowStore.clear(ctx.senderId);
        const menu = buildDocManagerMenuView();
        await ctx.bot.sendMessage(ctx.replyTarget, { message: menu.text, buttons: menu.buttons });
        return true;
    }

    try {
        if (flow.kind === "OWNER_DOC_ADD" && flow.section) {
            await HelpFlowStore.clear(ctx.senderId);
            const created = await HelpDocRepo.addButton(flow.section, raw);
            const view = buildSectionActionMenuView(flow.section);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ Added **${escapeTgText(created.displayName)}** (Page ${created.page + 1}, Slot ${created.slot + 1}).\n\n${view.text}`,
                buttons: view.buttons
            });
            return true;
        }

        if (flow.kind === "OWNER_DOC_EXP" && flow.section && flow.docId) {
            const page = flow.page ?? 0;
            await HelpFlowStore.clear(ctx.senderId);
            await HelpDocRepo.updateExplanation(flow.docId, raw);
            const itemView = await buildOwnerDocItemView(flow.section, flow.docId, page);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ Explanation updated.\n\n${itemView.text}`,
                buttons: itemView.buttons
            });
            return true;
        }

        if (flow.kind === "OWNER_DOC_VID" && flow.section && flow.docId) {
            const page = flow.page ?? 0;
            const chatId = String(ctx.senderId);
            const video = extractVideoFromMessage(ctx.message, chatId);
            if (!video) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Please send a valid video file.",
                    buttons: [[Button.inline("❌ Cancel", Buffer.from(`docmgr:${flow.section}:item:${flow.docId}:${page}`))]]
                });
                return true;
            }
            await HelpFlowStore.clear(ctx.senderId);
            await HelpDocRepo.updateVideo(flow.docId, video);
            const itemView = await buildOwnerDocItemView(flow.section, flow.docId, page);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ Video saved.\n\n${itemView.text}`,
                buttons: itemView.buttons
            });
            return true;
        }

        if (flow.kind === "OWNER_DOC_DEL" && flow.section) {
            await HelpFlowStore.clear(ctx.senderId);
            const deleted = await HelpDocRepo.deleteByName(flow.section, raw);
            const view = buildSectionActionMenuView(flow.section);
            const prefix = deleted
                ? `🗑 Deleted **${escapeTgText(deleted.displayName)}** (Slot ${deleted.slot + 1} on Page ${deleted.page + 1} is now Empty).`
                : `⚠️ Button "${escapeTgText(raw)}" not found.`;
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `${prefix}\n\n${view.text}`,
                buttons: view.buttons
            });
            return true;
        }

        if (flow.kind === "OWNER_FAQ_ANS_NUM") {
            const num = parseQuestionNumber(raw);
            const found = await FaqRepo.getByVisibleNumber(num);
            if (!found) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Invalid question number. Send a valid question number:",
                    buttons: [[Button.inline("❌ Cancel", Buffer.from("docmgr:faqs"))]]
                });
                return true;
            }
            await HelpFlowStore.set({
                userId: ctx.senderId,
                kind: "OWNER_FAQ_ANS_TEXT",
                questionId: found.record.questionId,
                questionNumber: found.number
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "Send your answer.",
                buttons: [[Button.inline("❌ Cancel", Buffer.from("docmgr:faqs"))]]
            });
            return true;
        }

        if (flow.kind === "OWNER_FAQ_ANS_TEXT" && flow.questionId) {
            await HelpFlowStore.clear(ctx.senderId);
            await FaqRepo.setAnswerByQuestionId(flow.questionId, ctx.senderId, raw);
            const view = buildFaqManagementMenuView();
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ Saved answer for **Q${flow.questionNumber || ""}**.\n\n${view.text}`,
                buttons: view.buttons
            });
            return true;
        }

        if (flow.kind === "OWNER_FAQ_EDIT_NUM") {
            const num = parseQuestionNumber(raw);
            const found = await FaqRepo.getByVisibleNumber(num);
            if (!found) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Invalid question number. Send a valid question number:",
                    buttons: [[Button.inline("❌ Cancel", Buffer.from("docmgr:faqs"))]]
                });
                return true;
            }
            await HelpFlowStore.set({
                userId: ctx.senderId,
                kind: "OWNER_FAQ_EDIT_TEXT",
                questionId: found.record.questionId,
                questionNumber: found.number
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "Send your new answer.",
                buttons: [[Button.inline("❌ Cancel", Buffer.from("docmgr:faqs"))]]
            });
            return true;
        }

        if (flow.kind === "OWNER_FAQ_EDIT_TEXT" && flow.questionId) {
            await HelpFlowStore.clear(ctx.senderId);
            await FaqRepo.setAnswerByQuestionId(flow.questionId, ctx.senderId, raw);
            const view = buildFaqManagementMenuView();
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ Updated answer for **Q${flow.questionNumber || ""}**.\n\n${view.text}`,
                buttons: view.buttons
            });
            return true;
        }

        if (flow.kind === "OWNER_FAQ_DEL_NUM") {
            const num = parseQuestionNumber(raw);
            await HelpFlowStore.clear(ctx.senderId);
            const deleted = await FaqRepo.deleteByVisibleNumber(num);
            const view = buildFaqManagementMenuView();
            const prefix = deleted
                ? `🗑 Deleted **Q${num}** and recalculated sequential numbering.`
                : "⚠️ Invalid question number.";
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `${prefix}\n\n${view.text}`,
                buttons: view.buttons
            });
            return true;
        }

        if (flow.kind === "OWNER_FAQ_BLOCK_NUM") {
            const num = parseQuestionNumber(raw);
            await HelpFlowStore.clear(ctx.senderId);
            const blocked = await FaqRepo.blockUserByQuestionNumber(num, ctx.senderId);
            const view = buildFaqManagementMenuView();
            const prefix = blocked
                ? `🚫 Blocked user \`${blocked.blockedUserId}\` (submitter of **Q${blocked.questionNumber}**) from submitting FAQ questions.`
                : "⚠️ Invalid question number.";
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `${prefix}\n\n${view.text}`,
                buttons: view.buttons
            });
            return true;
        }

        if (flow.kind === "OWNER_FAQ_UNBLOCK_ID") {
            const targetId = raw.replace(/[^0-9]/g, "");
            await HelpFlowStore.clear(ctx.senderId);
            await FaqRepo.unblockUser(targetId);
            const view = buildFaqManagementMenuView();
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Now this user can use Add Question.\n\n${view.text}`,
                buttons: view.buttons
            });
            return true;
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Operation failed.";
        const menu = buildDocManagerMenuView();
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: `⚠️ ${escapeTgText(msg)}\n\n${menu.text}`,
            buttons: menu.buttons
        });
        return true;
    }

    return false;
}

export function registerDocManagerHandlers(): void {
    BotEvents.registerInterceptor(handleOwnerDocManagerInput);

    ButtonRouter.registerPrefix("docmgr:", async (ctx) => {
        if (!isOwner(ctx.userId)) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "⛔ Permission denied.", alert: true }).catch(() => {});
            }
            return;
        }

        if (ctx.data === "docmgr:home") {
            await HelpFlowStore.clear(ctx.userId);
            const view = buildDocManagerMenuView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:bot" || ctx.data === "docmgr:userbot") {
            await HelpFlowStore.clear(ctx.userId);
            const section = ctx.data.split(":")[1] as HelpSection;
            const view = buildSectionActionMenuView(section);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:bot:add" || ctx.data === "docmgr:userbot:add") {
            const section = ctx.data.split(":")[1] as HelpSection;
            const example = section === "bot" ? "/ping" : ".ping";
            const label = section === "bot" ? "Bot" : "Userbot";
            await HelpFlowStore.set({
                userId: ctx.userId,
                kind: "OWNER_DOC_ADD",
                section
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `Send name to create a button inside ${label} matrix.\n\nExample: ${example}`,
                [[Button.inline("❌ Cancel", Buffer.from(`docmgr:${section}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("docmgr:bot:edit:") || ctx.data.startsWith("docmgr:userbot:edit:")) {
            await HelpFlowStore.clear(ctx.userId);
            const parts = ctx.data.split(":");
            const section = parts[1] as HelpSection;
            const page = Number(parts[3] || "0") || 0;
            const view = await buildOwnerEditMatrixView(section, page);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("docmgr:bot:item:") || ctx.data.startsWith("docmgr:userbot:item:")) {
            await HelpFlowStore.clear(ctx.userId);
            const parts = ctx.data.split(":");
            const section = parts[1] as HelpSection;
            const docId = parts[3] || "";
            const page = Number(parts[4] || "0") || 0;
            const view = await buildOwnerDocItemView(section, docId, page);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("docmgr:bot:exp:") || ctx.data.startsWith("docmgr:userbot:exp:")) {
            const parts = ctx.data.split(":");
            const section = parts[1] as HelpSection;
            const docId = parts[3] || "";
            const page = Number(parts[4] || "0") || 0;
            const doc = await HelpDocRepo.getById(docId);
            if (!doc) return;
            await HelpFlowStore.set({
                userId: ctx.userId,
                kind: "OWNER_DOC_EXP",
                section,
                docId,
                page
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `Send your new ${escapeTgText(doc.displayName)} explanation.`,
                [[Button.inline("❌ Cancel", Buffer.from(`docmgr:${section}:item:${docId}:${page}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("docmgr:bot:vid:") || ctx.data.startsWith("docmgr:userbot:vid:")) {
            const parts = ctx.data.split(":");
            const section = parts[1] as HelpSection;
            const docId = parts[3] || "";
            const page = Number(parts[4] || "0") || 0;
            const doc = await HelpDocRepo.getById(docId);
            if (!doc) return;
            await HelpFlowStore.set({
                userId: ctx.userId,
                kind: "OWNER_DOC_VID",
                section,
                docId,
                page
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `Send your video for ${escapeTgText(doc.displayName)}.`,
                [[Button.inline("❌ Cancel", Buffer.from(`docmgr:${section}:item:${docId}:${page}`))]]
            );
            return;
        }

        if (ctx.data === "docmgr:bot:delete" || ctx.data === "docmgr:userbot:delete") {
            const section = ctx.data.split(":")[1] as HelpSection;
            await HelpFlowStore.set({
                userId: ctx.userId,
                kind: "OWNER_DOC_DEL",
                section
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                "Send name of button to be deleted.",
                [[Button.inline("❌ Cancel", Buffer.from(`docmgr:${section}`))]]
            );
            return;
        }

        if (ctx.data === "docmgr:faqs") {
            await HelpFlowStore.clear(ctx.userId);
            const view = buildFaqManagementMenuView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("docmgr:faqs:unanswered:")) {
            await HelpFlowStore.clear(ctx.userId);
            const page = Number(ctx.data.split(":")[3] || "0") || 0;
            const view = await buildOwnerUnansweredFaqView(page);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:faqs:answer:start") {
            await HelpFlowStore.set({
                userId: ctx.userId,
                kind: "OWNER_FAQ_ANS_NUM"
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                "Which question number do you want to answer?",
                [[Button.inline("❌ Cancel", Buffer.from("docmgr:faqs"))]]
            );
            return;
        }

        if (ctx.data.startsWith("docmgr:faqs:editlist:")) {
            await HelpFlowStore.clear(ctx.userId);
            const page = Number(ctx.data.split(":")[3] || "0") || 0;
            const view = await buildOwnerEditFaqListView(page);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "docmgr:faqs:edit:start") {
            await HelpFlowStore.set({
                userId: ctx.userId,
                kind: "OWNER_FAQ_EDIT_NUM"
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                "Which question number should be edited?",
                [[Button.inline("❌ Cancel", Buffer.from("docmgr:faqs"))]]
            );
            return;
        }

        if (ctx.data === "docmgr:faqs:delete") {
            await HelpFlowStore.set({
                userId: ctx.userId,
                kind: "OWNER_FAQ_DEL_NUM"
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                "Send question number to delete.",
                [[Button.inline("❌ Cancel", Buffer.from("docmgr:faqs"))]]
            );
            return;
        }

        if (ctx.data === "docmgr:faqs:block") {
            await HelpFlowStore.set({
                userId: ctx.userId,
                kind: "OWNER_FAQ_BLOCK_NUM"
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                "Send the question number to identify the user who submitted it:",
                [
                    [Button.inline("🔓 Unblock", Buffer.from("docmgr:faqs:unblock"))],
                    [Button.inline("🔙 Back", Buffer.from("docmgr:faqs"))]
                ]
            );
            return;
        }

        if (ctx.data === "docmgr:faqs:unblock") {
            await HelpFlowStore.set({
                userId: ctx.userId,
                kind: "OWNER_FAQ_UNBLOCK_ID"
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                "Send the user's Telegram ID to unblock:",
                [[Button.inline("❌ Cancel", Buffer.from("docmgr:faqs"))]]
            );
        }
    });
}

