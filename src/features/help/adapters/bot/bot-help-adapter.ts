import { Button } from "telegram/tl/custom/button";
import { SpeedEngine } from "../../../../speed/engine";
import { BotEvents } from "../../../../telegram/bot/events";
import { ButtonRouter } from "../../../../telegram/router/buttons";
import { BotMessageContext } from "../../../../telegram/types";
import { editMenuMessage } from "../../../menus/screens";
import { HelpStorageUnavailableError } from "../../help.collections";
import { HelpDocRepo, normalizeCommandName } from "../../help.doc-repo";
import { FaqRepo } from "../../help.faq-repo";
import { HelpFlowStore } from "../../help.flow-store";
import { buildMatrixButtons, escapeTgText } from "../../help.matrix";
import { sendSavedDocVideo } from "../../help.media";
import { HelpSection } from "../../help.types";

export async function buildHelpLandingScreen(_params?: {
    userId?: string;
    detectedTelegramLang?: string;
}): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const text = [
        `📚 **SAMOSA HELP CENTER**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Choose an option below:`
    ].join("\n");

    const buttons = [
        [Button.inline("🔎 Search", Buffer.from("help:search"))],
        [
            Button.inline("🤖 Bot", Buffer.from("help:bot:0")),
            Button.inline("⚡ Userbot", Buffer.from("help:userbot:0"))
        ],
        [Button.inline("❓ FAQs", Buffer.from("help:faqs:0"))],
        [Button.inline("🔙 Back", Buffer.from("menu_home"))]
    ];

    return { text, buttons };
}

export const buildBotHelpLandingScreen = buildHelpLandingScreen;

export async function buildMatrixScreen(
    section: HelpSection,
    page: number
): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const matrix = await HelpDocRepo.getMatrixPage(section, page, false);
    const headerLines =
        section === "bot"
            ? [
                  `🤖 **Bot Commands — Choose the command you are interested in!**`,
                  `Page ${matrix.page + 1}/${matrix.totalPages}`
              ]
            : [
                  `⚡ **Userbot Commands — Choose the command you are interested in!**`,
                  `Both (.) and (#) prefixes work the same for every Userbot command.`,
                  `Example: Use .ping or #ping. Both work.`,
                  `Page ${matrix.page + 1}/${matrix.totalPages}`
              ];

    const buttons = buildMatrixButtons({
        section,
        page: matrix.page,
        totalPages: matrix.totalPages,
        slots: matrix.slots,
        itemPrefix: `help:doc:${section}`,
        pagePrefix: `help:${section}`,
        backCallback: "help:home"
    });

    return { text: headerLines.join("\n"), buttons };
}

export async function buildDocDetailScreen(
    section: HelpSection,
    docId: string,
    backCallback: string
): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const doc = await HelpDocRepo.getById(docId);
    if (!doc || doc.section !== section) {
        return {
            text: "⚠️ Documentation entry not found.",
            buttons: [[Button.inline("🔙 Back", Buffer.from(backCallback))]]
        };
    }

    const explanationText = doc.explanation
        ? escapeTgText(doc.explanation)
        : "No explanation published yet.";

    const text = [
        `📘 **${escapeTgText(doc.displayName)}**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        explanationText
    ].join("\n");

    const buttons: ReturnType<typeof Button.inline>[][] = [];
    if (doc.video) {
        buttons.push([Button.inline("🎥 Video", Buffer.from(`help:vid:${section}:${doc.docId}`))]);
    }
    buttons.push([Button.inline("🔙 Back", Buffer.from(backCallback))]);

    return { text, buttons };
}

export async function buildUserFaqScreen(
    userId: string,
    page: number
): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const [faqPage, blocked] = await Promise.all([
        FaqRepo.listPage(page),
        FaqRepo.isUserBlocked(userId)
    ]);

    const lines: string[] = [
        `❓ **Frequently Asked Questions (Page ${faqPage.page + 1}/${faqPage.totalPages})**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    ];

    if (faqPage.items.length === 0) {
        lines.push("_No questions submitted yet._");
    } else {
        for (const item of faqPage.items) {
            const qText = escapeTgText(item.record.questionText);
            const aText = item.record.answerText
                ? escapeTgText(item.record.answerText)
                : "Not Answered";
            lines.push(`Q${item.number}. ${qText}\nA. ${aText}`, ``);
        }
    }

    const prevData = faqPage.page > 0 ? `help:faqs:${faqPage.page - 1}` : "help:noop";
    const nextData = faqPage.page + 1 < faqPage.totalPages ? `help:faqs:${faqPage.page + 1}` : "help:noop";

    const buttons: ReturnType<typeof Button.inline>[][] = [
        [
            Button.inline("⬅️ Previous", Buffer.from(prevData)),
            Button.inline("Next ➡️", Buffer.from(nextData))
        ]
    ];

    if (!blocked) {
        buttons.push([Button.inline("➕ Add Question", Buffer.from("help:faq:add"))]);
    }

    buttons.push([Button.inline("🔙 Back", Buffer.from("help:home"))]);

    return { text: lines.join("\n").trim(), buttons };
}

function isKnownRuntimeCommand(normalized: string): { inBot: boolean; inUserbot: boolean } {
    const inBot = BotEvents.isCommandRegistered(normalized);
    const inUserbot = Boolean(SpeedEngine.registry.resolve(`.${normalized}`) || SpeedEngine.registry.resolve(normalized));
    return { inBot, inUserbot };
}

export async function handleUserHelpFlowInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const flow = await HelpFlowStore.get(ctx.senderId);
    if (!flow) return false;

    if (flow.kind !== "USER_SEARCH" && flow.kind !== "USER_FAQ_ADD") {
        return false;
    }

    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        await HelpFlowStore.clear(ctx.senderId);
        if (flow.kind === "USER_FAQ_ADD") {
            const faqView = await buildUserFaqScreen(ctx.senderId, 0);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: faqView.text,
                buttons: faqView.buttons
            });
        } else {
            const landing = await buildHelpLandingScreen();
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: landing.text,
                buttons: landing.buttons
            });
        }
        return true;
    }

    if (flow.kind === "USER_SEARCH") {
        await HelpFlowStore.clear(ctx.senderId);
        const normalized = normalizeCommandName(raw);
        if (!normalized) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: "This command not found\n\nContact for any help: @OG_the_OG",
                buttons: [
                    [Button.inline("🔎 Search Again", Buffer.from("help:search"))],
                    [Button.inline("🔙 Back", Buffer.from("help:home"))]
                ]
            });
            return true;
        }

        const docs = await HelpDocRepo.findByNormalizedCommand(normalized);
        const runtime = isKnownRuntimeCommand(normalized);

        if (docs.botPublished || docs.userbotPublished) {
            const buttons: ReturnType<typeof Button.inline>[][] = [];
            if (docs.botPublished) {
                const label = docs.botPublished.displayName.startsWith("/")
                    ? `${docs.botPublished.displayName} — Bot`
                    : `/${docs.botPublished.displayName} — Bot`;
                buttons.push([
                    Button.inline(
                        label,
                        Buffer.from(`help:doc:bot:${docs.botPublished.docId}:search`)
                    )
                ]);
            }
            if (docs.userbotPublished) {
                const label = /^[.#]/.test(docs.userbotPublished.displayName)
                    ? `${docs.userbotPublished.displayName} — Userbot`
                    : `.${docs.userbotPublished.displayName} — Userbot`;
                buttons.push([
                    Button.inline(
                        label,
                        Buffer.from(`help:doc:userbot:${docs.userbotPublished.docId}:search`)
                    )
                ]);
            }
            buttons.push([Button.inline("🔙 Back", Buffer.from("help:home"))]);

            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `🔎 **Search Results for \`${escapeTgText(normalized)}\`**`,
                buttons
            });
            return true;
        }

        if (docs.botDraft || docs.userbotDraft || runtime.inBot || runtime.inUserbot) {
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: [
                    `⚠️ **Documentation Not Published**`,
                    `The command \`${escapeTgText(normalized)}\` exists, but its documentation has not been published yet.`,
                    `Contact for any help: @OG_the_OG`
                ].join("\n"),
                buttons: [
                    [Button.inline("🔎 Search Again", Buffer.from("help:search"))],
                    [Button.inline("🔙 Back", Buffer.from("help:home"))]
                ]
            });
            return true;
        }

        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: "This command not found\n\nContact for any help: @OG_the_OG",
            buttons: [
                [Button.inline("🔎 Search Again", Buffer.from("help:search"))],
                [Button.inline("🔙 Back", Buffer.from("help:home"))]
            ]
        });
        return true;
    }

    if (flow.kind === "USER_FAQ_ADD") {
        await HelpFlowStore.clear(ctx.senderId);
        try {
            const created = await FaqRepo.submitQuestion(ctx.senderId, raw);
            const targetPage = Math.floor((created.number - 1) / 10);
            const faqView = await buildUserFaqScreen(ctx.senderId, targetPage);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ Question saved as **Q${created.number}**.\n\n${faqView.text}`,
                buttons: faqView.buttons
            });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "Could not save question.";
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `⛔ ${escapeTgText(msg)}`,
                buttons: [[Button.inline("🔙 Back", Buffer.from("help:faqs:0"))]]
            });
        }
        return true;
    }

    return false;
}

export function registerBotHelpCenterHandlers(): void {
    HelpFlowStore.initCoordinator();
    BotEvents.registerInterceptor(handleUserHelpFlowInput);

    BotEvents.registerGroupCommand("help", async (ctx) => {
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: "📚 **Samosa Help Center**\nStart a private DM with the bot and send `/help` to open Help & Guide.",
            replyTo: ctx.message?.id
        });
    });

    BotEvents.registerDmCommand("help", async (ctx) => {
        try {
            await HelpFlowStore.clear(ctx.senderId);
            const landing = await buildHelpLandingScreen();
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: landing.text,
                buttons: landing.buttons
            });
        } catch (err: unknown) {
            if (err instanceof HelpStorageUnavailableError) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ **Help Center Temporarily Unavailable**\nThe documentation database is currently offline."
                });
                return;
            }
            throw err;
        }
    });

    BotEvents.registerDmCommand("faq", async (ctx) => {
        try {
            await HelpFlowStore.clear(ctx.senderId);
            const view = await buildUserFaqScreen(ctx.senderId, 0);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: view.text,
                buttons: view.buttons
            });
        } catch (err: unknown) {
            if (err instanceof HelpStorageUnavailableError) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ **Help Center Temporarily Unavailable**\nThe documentation database is currently offline."
                });
                return;
            }
            throw err;
        }
    });

    ButtonRouter.registerPrefix("helpcenter:", async (ctx) => {
        await HelpFlowStore.clear(ctx.userId);
        const landing = await buildHelpLandingScreen();
        await editMenuMessage(ctx.event, ctx.bot, landing.text, landing.buttons);
    });

    ButtonRouter.registerPrefix("help:", async (ctx) => {
        try {
            if (ctx.data === "help:noop") {
                return;
            }

            if (ctx.data === "help:home" || ctx.data === "help:cancel") {
                await HelpFlowStore.clear(ctx.userId);
                const landing = await buildHelpLandingScreen();
                await editMenuMessage(ctx.event, ctx.bot, landing.text, landing.buttons);
                return;
            }

            if (ctx.data === "help:search") {
                await HelpFlowStore.set({
                    userId: ctx.userId,
                    kind: "USER_SEARCH"
                });
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    [
                        "🔎 **Search Command**",
                        "",
                        "Send any command which you want to understand.",
                        "Without prefix (without . or #)",
                        "Example: ping (not .ping or #ping)"
                    ].join("\n"),
                    [[Button.inline("❌ Cancel", Buffer.from("help:cancel"))]]
                );
                return;
            }

            if (ctx.data.startsWith("help:bot:")) {
                await HelpFlowStore.clear(ctx.userId);
                const page = Number(ctx.data.split(":")[2] || "0") || 0;
                const view = await buildMatrixScreen("bot", page);
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }

            if (ctx.data.startsWith("help:userbot:")) {
                await HelpFlowStore.clear(ctx.userId);
                const page = Number(ctx.data.split(":")[2] || "0") || 0;
                const view = await buildMatrixScreen("userbot", page);
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }

            if (ctx.data.startsWith("help:doc:")) {
                const parts = ctx.data.split(":");
                const section = parts[2] as HelpSection;
                const docId = parts[3] || "";
                const origin = parts[4] || "0";
                const backCb =
                    origin === "search" ? "help:home" : `help:${section}:${Number(origin) || 0}`;
                const view = await buildDocDetailScreen(section, docId, backCb);
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }

            if (ctx.data.startsWith("help:vid:")) {
                const parts = ctx.data.split(":");
                const section = parts[2] as HelpSection;
                const docId = parts[3] || "";
                const doc = await HelpDocRepo.getById(docId);
                if (!doc || doc.section !== section || !doc.video) {
                    await ctx.bot.sendMessage(ctx.userId, {
                        message: "Currently unavailable\n\nAsk @OG_the_OG"
                    });
                    return;
                }
                const sent = await sendSavedDocVideo(
                    ctx.bot,
                    ctx.userId,
                    doc.docId,
                    doc.video,
                    `🎥 ${doc.displayName}`
                );
                if (!sent) {
                    await ctx.bot.sendMessage(ctx.userId, {
                        message: "Currently unavailable\n\nAsk @OG_the_OG"
                    });
                }
                return;
            }

            if (ctx.data.startsWith("help:faqs:")) {
                await HelpFlowStore.clear(ctx.userId);
                const page = Number(ctx.data.split(":")[2] || "0") || 0;
                const view = await buildUserFaqScreen(ctx.userId, page);
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }

            if (ctx.data === "help:faq:add") {
                if (await FaqRepo.isUserBlocked(ctx.userId)) {
                    if (typeof ctx.event?.answer === "function") {
                        await ctx.event
                            .answer({
                                message: "⛔ You are blocked from submitting FAQ questions.",
                                alert: true
                            })
                            .catch(() => {});
                    }
                    return;
                }
                await HelpFlowStore.set({
                    userId: ctx.userId,
                    kind: "USER_FAQ_ADD"
                });
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    "Send your question.",
                    [[Button.inline("❌ Cancel", Buffer.from("help:faq:cancel"))]]
                );
                return;
            }

            if (ctx.data === "help:faq:cancel") {
                await HelpFlowStore.clear(ctx.userId);
                const view = await buildUserFaqScreen(ctx.userId, 0);
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
                return;
            }
        } catch (err: unknown) {
            if (err instanceof HelpStorageUnavailableError) {
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    "⚠️ **Help Center Temporarily Unavailable**\nThe documentation database is currently offline.",
                    [[Button.inline("🔙 Back", Buffer.from("menu_home"))]]
                );
                return;
            }
            throw err;
        }
    });
}

