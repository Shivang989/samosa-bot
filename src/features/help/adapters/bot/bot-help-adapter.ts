import { Button } from "telegram/tl/custom/button";
import { ENV } from "../../../../config/env";
import { BotEvents } from "../../../../telegram/bot/events";
import { DmFlowCoordinator } from "../../../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../../../telegram/router/buttons";
import { BotMessageContext } from "../../../../telegram/types";
import { editMenuMessage } from "../../../menus/screens";
import { MediaService } from "../../media/media-service";
import { SearchService } from "../../search/search-service";
import { decodeSafeCallback, encodeSafeCallback } from "../../shared/callback-codec";
import { HelpStorageUnavailableError } from "../../shared/collections";
import { HelpCenterEngine } from "../../shared/help-engine";
import { TranslationService } from "../../translations/translation-service";

const botHelpSearchFlows = new Map<string, number>();

function resolveBotRole(userId: string): "OWNER" | "USER" {
    return ENV.OWNER_IDS.includes(userId) ? "OWNER" : "USER";
}

function getTelegramLangCode(sender: any): string | undefined {
    return sender?.langCode || sender?.lang_code || undefined;
}

export async function buildBotHelpLandingScreen(params: {
    userId: string;
    detectedTelegramLang?: string;
}): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const lang = await TranslationService.getOrDetectUserLanguage(
        params.userId,
        params.detectedTelegramLang
    );
    const role = resolveBotRole(params.userId);
    const landing = await HelpCenterEngine.getLandingData({
        platform: "bot",
        languageCode: lang,
        actorRole: role
    });

    const text = [
        `🥟 **SAMOSA HELP CENTER**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Interactive documentation, command syntax, video guides, and FAQs for Samosa Bot & Userbot.`,
        ``,
        `📊 **Live Catalog:**`,
        `• **Bot Commands:** \`${landing.commandCount}\` | **Categories:** \`${landing.categoryCount}\``,
        `• **Guides:** \`${landing.guideCount}\` | **Tutorials:** \`${landing.tutorialCount}\` | **Videos:** \`${landing.videoCount}\``,
        `• **Active Language:** \`${lang.toUpperCase()}\``,
        ``,
        `💡 _Tip: Send \`/help <command>\` for instant syntax, \`/faq\` for answers, or \`.help\` / \`#help\` in any userbot chat._`
    ].join("\n");

    const buttons = [
        [
            Button.inline("🔎 Search", Buffer.from("helpcenter:search")),
            Button.inline("⚡ Quick Start", Buffer.from("helpcenter:quickstart"))
        ],
        [
            Button.inline("📚 All Commands", Buffer.from("helpcenter:cmds:0")),
            Button.inline("🗂 Categories", Buffer.from("helpcenter:cats:0"))
        ],
        [
            Button.inline("🎓 Tutorials", Buffer.from("helpcenter:tuts:0")),
            Button.inline("🎥 Video Guides", Buffer.from("helpcenter:vids:0"))
        ],
        [
            Button.inline("❓ FAQs", Buffer.from("helpcenter:faqs:0")),
            Button.inline("🌐 Language", Buffer.from("helpcenter:lang"))
        ],
        [Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]
    ];

    return { text, buttons };
}

export async function buildBotAllCommandsScreen(params: {
    userId: string;
    page: number;
    categoryId?: string;
}): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const lang = await TranslationService.getOrDetectUserLanguage(params.userId);
    const role = resolveBotRole(params.userId);
    const pageSize = 5;
    const res = await HelpCenterEngine.listCommands({
        platform: "bot",
        languageCode: lang,
        actorRole: role,
        categoryId: params.categoryId,
        page: params.page,
        pageSize
    });

    const lines: string[] = [
        params.categoryId
            ? `🗂 **Category Commands (\`${params.categoryId}\`) — Page ${res.page + 1}**`
            : `📚 **All Samosa Bot Commands — Page ${res.page + 1}**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    ];

    if (res.items.length === 0) {
        lines.push("_No published Bot commands available in this section yet._");
    } else {
        for (const item of res.items) {
            lines.push(
                `• **${item.commandName}** — \`${item.syntax}\`\n  ${item.shortDescription} _(${item.availablePlatformsLabel} · Perm: ${item.requiredPermissions})_`
            );
        }
    }

    const buttons: ReturnType<typeof Button.inline>[][] = res.items.map((item) => [
        Button.inline(
            `📘 ${item.commandName} (${item.syntax})`,
            Buffer.from(encodeSafeCallback("helpcenter:cmd:", [item.commandKey]))
        )
    ]);

    const nav: ReturnType<typeof Button.inline>[] = [];
    const prefix = params.categoryId ? `helpcenter:catcmds:${params.categoryId}` : "helpcenter:cmds";
    if (res.page > 0) {
        nav.push(Button.inline("⬅️ Prev", Buffer.from(`${prefix}:${res.page - 1}`)));
    }
    if ((res.page + 1) * pageSize < res.total) {
        nav.push(Button.inline("Next ➡️", Buffer.from(`${prefix}:${res.page + 1}`)));
    }
    if (nav.length > 0) buttons.push(nav);

    buttons.push([
        Button.inline(
            params.categoryId ? "⬅️ Categories" : "⬅️ Help Center",
            Buffer.from(params.categoryId ? "helpcenter:cats:0" : "helpcenter:home")
        )
    ]);

    return { text: lines.join("\n"), buttons };
}

export async function buildBotCommandDetailScreen(params: {
    userId: string;
    commandKey: string;
}): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const lang = await TranslationService.getOrDetectUserLanguage(params.userId);
    const role = resolveBotRole(params.userId);
    const detail = await HelpCenterEngine.getCommandDetails({
        platform: "bot",
        languageCode: lang,
        actorRole: role,
        commandKey: params.commandKey
    });

    if (!detail) {
        return {
            text: `⚠️ Command \`${params.commandKey}\` is not available on Samosa Bot.`,
            buttons: [[Button.inline("⬅️ All Commands", Buffer.from("helpcenter:cmds:0"))]]
        };
    }

    const lines: string[] = [
        `📘 **${detail.commandName}**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `${detail.shortDescription}`,
        ``,
        `• **Correct Syntax:** \`${detail.syntax}\``,
        `• **Category:** ${detail.categoryName}`,
        `• **Available On:** ${detail.availablePlatformsLabel}`,
        `• **Required Permission:** \`${detail.requiredPermissions}\``
    ];

    if (detail.alternativeSyntax.length > 0) {
        lines.push(`• **Alternative Syntax:** ${detail.alternativeSyntax.map((s) => `\`${s}\``).join(", ")}`);
    }
    if (detail.aliases.length > 0) {
        lines.push(`• **Aliases:** ${detail.aliases.map((a) => `\`${a}\``).join(", ")}`);
    }
    if (detail.usageInstructions) {
        lines.push(`• **Platform Instructions:** ${detail.usageInstructions}`);
    }
    if (detail.permissionNote) {
        lines.push(`• **Permission Note:** ${detail.permissionNote}`);
    }
    if (detail.explanation) {
        lines.push(``, `📖 **Explanation:**\n${detail.explanation}`);
    }
    if (detail.usageExample) {
        lines.push(``, `💻 **Usage Example:**\n\`\`\`\n${detail.usageExample}\n\`\`\``);
    }
    if (detail.importantNotes) {
        lines.push(``, `💡 **Important Notes:** ${detail.importantNotes}`);
    }
    if (detail.relatedCommands.length > 0) {
        const rel = detail.relatedCommands.map((r) => `\`${r.syntax}\``).join(", ");
        lines.push(``, `🔗 **Related Commands:** ${rel}`);
    }

    const buttons: ReturnType<typeof Button.inline>[][] = [];
    const actionRow: ReturnType<typeof Button.inline>[] = [];
    if (detail.relatedGuideId) {
        actionRow.push(
            Button.inline("📖 Detailed Guide", Buffer.from(encodeSafeCallback("helpcenter:guide:", [detail.relatedGuideId])))
        );
    }
    if (detail.relatedTutorialId) {
        actionRow.push(
            Button.inline("🎓 Start Tutorial", Buffer.from(encodeSafeCallback("helptut:start:", [detail.relatedTutorialId])))
        );
    }
    if (actionRow.length > 0) {
        buttons.push(actionRow);
    }

    buttons.push([
        Button.inline("⬅️ All Commands", Buffer.from("helpcenter:cmds:0")),
        Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))
    ]);

    return { text: lines.join("\n"), buttons };
}

export async function handleBotHelpSearchInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const expiresAt = botHelpSearchFlows.get(ctx.senderId);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
        botHelpSearchFlows.delete(ctx.senderId);
        return false;
    }

    botHelpSearchFlows.delete(ctx.senderId);
    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        const landing = await buildBotHelpLandingScreen({ userId: ctx.senderId });
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: landing.text,
            buttons: landing.buttons
        });
        return true;
    }

    const lang = await TranslationService.getOrDetectUserLanguage(ctx.senderId);
    const role = resolveBotRole(ctx.senderId);
    const results = await SearchService.search({
        query: raw,
        platform: "bot",
        languageCode: lang,
        actorRole: role,
        actorId: ctx.senderId,
        page: 0,
        pageSize: 6
    });

    const lines: string[] = [
        `🔎 **Help Center Search Results for \`${raw}\`**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    ];

    if (results.commands.length === 0 && results.guides.length === 0) {
        lines.push("_No matching published commands or guides found._");
    } else {
        for (const c of results.commands) {
            lines.push(`• \`${c.syntax}\` — **${c.commandName}**: ${c.shortDescription}`);
        }
        for (const g of results.guides) {
            lines.push(`• 📖 **Guide:** ${g.title} — ${g.intro}`);
        }
    }

    const buttons: ReturnType<typeof Button.inline>[][] = [
        ...results.commands.map((c) => [
            Button.inline(`📘 ${c.commandName} (${c.syntax})`, Buffer.from(encodeSafeCallback("helpcenter:cmd:", [c.commandKey])))
        ]),
        ...results.guides.map((g) => [
            Button.inline(`📖 ${g.title}`, Buffer.from(encodeSafeCallback("helpcenter:guide:", [g.guideId])))
        ]),
        [
            Button.inline("🔎 Search Again", Buffer.from("helpcenter:search")),
            Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))
        ]
    ];

    await ctx.bot.sendMessage(ctx.replyTarget, {
        message: lines.join("\n"),
        buttons
    });
    return true;
}

export function registerBotHelpCenterHandlers(): void {
    DmFlowCoordinator.register("bot_help_search", (userId) => {
        if (userId) botHelpSearchFlows.delete(userId);
        else botHelpSearchFlows.clear();
    });
    BotEvents.registerInterceptor(handleBotHelpSearchInput);

    const openBotFaqScreen = async (ctx: BotMessageContext) => {
        try {
            const lang = await TranslationService.getOrDetectUserLanguage(ctx.senderId);
            const faqs = await HelpCenterEngine.listFaqs({
                platform: "bot",
                languageCode: lang
            });
            const pageSize = 4;
            const totalPages = Math.max(1, Math.ceil(faqs.length / pageSize));
            const slice = faqs.slice(0, pageSize);
            const lines = [
                `❓ **Frequently Asked Questions (${faqs.length}) — Page 1/${totalPages}**`,
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                ...(slice.length === 0
                    ? ["_No published FAQs available yet._"]
                    : slice.map(
                          (f, idx) =>
                              `${idx + 1}. **Q: ${f.question}**\n   **A:** ${f.answer}\n   _Guide: ${f.guideTitle}_`
                      ))
            ];
            const buttons: ReturnType<typeof Button.inline>[][] = [];
            if (faqs.length > pageSize) {
                buttons.push([Button.inline("Next ➡️", Buffer.from("helpcenter:faqs:1"))]);
            }
            buttons.push([Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: lines.join("\n"),
                buttons
            });
        } catch (err: unknown) {
            if (err instanceof HelpStorageUnavailableError) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ **Help Center Temporarily Unavailable**\nThe documentation database is currently offline. Please try again in a moment."
                });
                return;
            }
            throw err;
        }
    };

    BotEvents.registerDmCommand("faq", openBotFaqScreen);

    BotEvents.registerGroupCommand("help", async (ctx) => {
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: `📚 **Samosa Help Center**\nStart a private DM with the bot and send \`/help\` to browse interactive commands, guides, and tutorials.`,
            replyTo: ctx.message?.id
        });
    });

    BotEvents.registerDmCommand("help", async (ctx, argText) => {
        try {
        const sender =
            typeof ctx.message?.getSender === "function"
                ? await ctx.message.getSender().catch(() => null)
                : null;
        const detectedLang = getTelegramLangCode(sender);
        await TranslationService.getOrDetectUserLanguage(ctx.senderId, detectedLang);

        if (argText) {
            const detail = await buildBotCommandDetailScreen({
                userId: ctx.senderId,
                commandKey: argText.replace(/^[/.#]+/, "")
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: detail.text,
                buttons: detail.buttons
            });
            return;
        }

        const landing = await buildBotHelpLandingScreen({
            userId: ctx.senderId,
            detectedTelegramLang: detectedLang
        });
        await ctx.bot.sendMessage(ctx.replyTarget, { message: landing.text, buttons: landing.buttons });
        } catch (err: unknown) {
            if (err instanceof HelpStorageUnavailableError) {
                await ctx.bot.sendMessage(ctx.replyTarget, { message: "⚠️ **Help Center Temporarily Unavailable**\nThe documentation database is currently offline. Please try again in a moment." });
                return;
            }
            throw err;
        }
    });

    ButtonRouter.registerPrefix("helpcenter:", async (ctx) => {
        // helpcenter_db_unavailable_guard
        try {
        const sender =
            typeof ctx.event?.getSender === "function"
                ? await ctx.event.getSender().catch(() => null)
                : null;
        const detectedLang = getTelegramLangCode(sender);

        if (ctx.data === "helpcenter:home") {
            botHelpSearchFlows.delete(ctx.userId);
            const landing = await buildBotHelpLandingScreen({
                userId: ctx.userId,
                detectedTelegramLang: detectedLang
            });
            await editMenuMessage(ctx.event, ctx.bot, landing.text, landing.buttons);
            return;
        }

        if (ctx.data === "helpcenter:search") {
            await DmFlowCoordinator.activate(ctx.userId, "bot_help_search");
            botHelpSearchFlows.set(ctx.userId, Date.now() + 5 * 60 * 1000);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🔎 **Search Samosa Help Center**\n\nSend a command name, alias, syntax, category, or keyword (or \`/cancel\`):`,
                [[Button.inline("❌ Cancel", Buffer.from("helpcenter:home"))]]
            );
            return;
        }

        if (ctx.data === "helpcenter:quickstart") {
            const lang = await TranslationService.getOrDetectUserLanguage(ctx.userId, detectedLang);
            const guide = await HelpCenterEngine.getGuideDetails({
                platform: "bot",
                languageCode: lang,
                guideId: "getting_started"
            });
            if (guide) {
                const buttons: ReturnType<typeof Button.inline>[][] = [];
                if (guide.tutorialIds.length > 0) {
                    buttons.push([
                        Button.inline(
                            "🎓 Start Interactive Tutorial",
                            Buffer.from(encodeSafeCallback("helptut:start:", [guide.tutorialIds[0]]))
                        )
                    ]);
                }
                buttons.push([
                    Button.inline("📚 Browse Commands", Buffer.from("helpcenter:cmds:0")),
                    Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))
                ]);
                await editMenuMessage(ctx.event, ctx.bot, guide.renderedBody, buttons);
                return;
            }
            const fallback = [
                `⚡ **Samosa Quick Start Guide**`,
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                `1. **Connect Account:** Tap **⚡ Connect** on the main dashboard (\`/start\`) to link your Telegram session with AES-256-GCM encryption.`,
                `2. **Run Userbot Commands:** Type \`.ping\`, \`.help\`, or \`#help\` in any chat once connected.`,
                `3. **Explore Bot Docs:** Use **All Commands**, **Categories**, or **FAQs** below.`
            ].join("\n");
            await editMenuMessage(ctx.event, ctx.bot, fallback, [
                [
                    Button.inline("📚 All Commands", Buffer.from("helpcenter:cmds:0")),
                    Button.inline("❓ FAQs", Buffer.from("helpcenter:faqs:0"))
                ],
                [Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]
            ]);
            return;
        }

        if (ctx.data.startsWith("helpcenter:cmds:")) {
            const page = Number(ctx.data.split(":")[2] || "0") || 0;
            const view = await buildBotAllCommandsScreen({ userId: ctx.userId, page });
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("helpcenter:catcmds:")) {
            const parts = decodeSafeCallback("helpcenter:catcmds:", ctx.data) || [];
            const categoryId = parts[0] || "";
            const page = Number(parts[1] || "0") || 0;
            const view = await buildBotAllCommandsScreen({
                userId: ctx.userId,
                page,
                categoryId
            });
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("helpcenter:cats:")) {
            const lang = await TranslationService.getOrDetectUserLanguage(ctx.userId, detectedLang);
            const role = resolveBotRole(ctx.userId);
            const categories = await HelpCenterEngine.listCategories({
                platform: "bot",
                languageCode: lang,
                actorRole: role
            });

            const lines = [
                `🗂 **Samosa Help Center — Categories**`,
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                ...(categories.length === 0
                    ? ["_No published categories available yet._"]
                    : categories.map(
                          (c) => `• ${c.icon} **${c.name}** (\`${c.commandCount}\`) — ${c.description}`
                      ))
            ];

            const buttons = categories.map((c) => [
                Button.inline(
                    `${c.icon} ${c.name} (${c.commandCount})`,
                    Buffer.from(encodeSafeCallback("helpcenter:catcmds:", [c.categoryId, 0]))
                )
            ]);
            buttons.push([Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]);

            await editMenuMessage(ctx.event, ctx.bot, lines.join("\n"), buttons);
            return;
        }

        if (ctx.data.startsWith("helpcenter:cmd:")) {
            const _cmdP = decodeSafeCallback("helpcenter:cmd:", ctx.data);
            const commandKey = _cmdP ? _cmdP.join(":") : ctx.data.slice("helpcenter:cmd:".length);
            const view = await buildBotCommandDetailScreen({ userId: ctx.userId, commandKey });
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("helpcenter:guide:")) {
            const _gP = decodeSafeCallback("helpcenter:guide:", ctx.data);
            const guideId = _gP ? _gP.join(":") : ctx.data.slice("helpcenter:guide:".length);
            const lang = await TranslationService.getOrDetectUserLanguage(ctx.userId, detectedLang);
            const guide = await HelpCenterEngine.getGuideDetails({
                platform: "bot",
                languageCode: lang,
                guideId
            });

            if (!guide) {
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    `⚠️ Guide \`${guideId}\` is not available.`,
                    [[Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]]
                );
                return;
            }

            // Attempt media delivery if attached; never fail text display if media fails
            for (const asset of guide.mediaAssets) {
                if (asset.botFileId || asset.botFileRef || asset.webUrl) {
                    await MediaService.deliverMediaWithFallback({
                        client: ctx.bot,
                        target: ctx.userId,
                        platform: "bot",
                        media: asset,
                        caption: `${guide.title} — ${asset.name}`
                    });
                }
            }

            const buttons: ReturnType<typeof Button.inline>[][] = [];
            if (guide.tutorialIds.length > 0) {
                buttons.push([
                    Button.inline(
                        "🎓 Launch Interactive Tutorial",
                        Buffer.from(encodeSafeCallback("helptut:start:", [guide.tutorialIds[0]]))
                    )
                ]);
            }
            if (guide.relatedCommandKey) {
                buttons.push([
                    Button.inline(
                        `📘 Back to Command`,
                        Buffer.from(encodeSafeCallback("helpcenter:cmd:", [guide.relatedCommandKey]))
                    )
                ]);
            }
            buttons.push([Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]);

            await editMenuMessage(ctx.event, ctx.bot, guide.renderedBody, buttons);
            return;
        }

        if (ctx.data.startsWith("helpcenter:tuts:") || ctx.data.startsWith("helpcenter:vids:")) {
            const videoOnly = ctx.data.startsWith("helpcenter:vids:");
            const lang = await TranslationService.getOrDetectUserLanguage(ctx.userId, detectedLang);
            const list = await HelpCenterEngine.listTutorials({
                platform: "bot",
                languageCode: lang,
                videoOnly
            });

            const lines = [
                videoOnly
                    ? `🎥 **Samosa Video Guides**`
                    : `🎓 **Samosa Interactive Tutorials**`,
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                ...(list.length === 0
                    ? ["_No published tutorials available yet._"]
                    : list.map(
                          (t) =>
                              `• **${t.title}** (${t.stepCount} steps) — ${t.summary}`
                      ))
            ];

            const buttons = list.map((t) => [
                Button.inline(
                    `${videoOnly ? "🎥" : "🎓"} ${t.title}`,
                    Buffer.from(encodeSafeCallback("helptut:start:", [t.tutorialId]))
                )
            ]);
            buttons.push([Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]);

            await editMenuMessage(ctx.event, ctx.bot, lines.join("\n"), buttons);
            return;
        }

        if (ctx.data.startsWith("helpcenter:faqs:")) {
            const page = Math.max(0, Number(ctx.data.slice("helpcenter:faqs:".length) || "0") || 0);
            const pageSize = 4;
            const lang = await TranslationService.getOrDetectUserLanguage(ctx.userId, detectedLang);
            const faqs = await HelpCenterEngine.listFaqs({
                platform: "bot",
                languageCode: lang
            });
            const totalPages = Math.max(1, Math.ceil(faqs.length / pageSize));
            const safePage = Math.min(page, totalPages - 1);
            const slice = faqs.slice(safePage * pageSize, (safePage + 1) * pageSize);

            const lines = [
                `❓ **Frequently Asked Questions (${faqs.length}) — Page ${safePage + 1}/${totalPages}**`,
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                ...(slice.length === 0
                    ? ["_No published FAQs available yet._"]
                    : slice.map(
                          (f, idx) =>
                              `${safePage * pageSize + idx + 1}. **Q: ${f.question}**\n   **A:** ${f.answer}\n   _Guide: ${f.guideTitle}_${f.relatedCommandKey ? ` (\`/${f.relatedCommandKey}\`)` : ""}`
                      ))
            ];

            const seenGuides = new Set<string>();
            const faqButtons: ReturnType<typeof Button.inline>[][] = [];
            for (const f of slice) {
                if (seenGuides.has(f.guideId)) continue;
                seenGuides.add(f.guideId);
                faqButtons.push([
                    Button.inline(
                        `📖 Open Guide: ${f.guideTitle.slice(0, 28)}`,
                        Buffer.from(encodeSafeCallback("helpcenter:guide:", [f.guideId]))
                    )
                ]);
            }

            const nav: ReturnType<typeof Button.inline>[] = [];
            if (safePage > 0) {
                nav.push(Button.inline("⬅️ Prev", Buffer.from(`helpcenter:faqs:${safePage - 1}`)));
            }
            if ((safePage + 1) * pageSize < faqs.length) {
                nav.push(Button.inline("Next ➡️", Buffer.from(`helpcenter:faqs:${safePage + 1}`)));
            }
            if (nav.length > 0) faqButtons.push(nav);
            faqButtons.push([Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]);

            await editMenuMessage(ctx.event, ctx.bot, lines.join("\n"), faqButtons);
            return;
        }

        if (ctx.data === "helpcenter:lang") {
            const currentLang = await TranslationService.getOrDetectUserLanguage(
                ctx.userId,
                detectedLang
            );
            const langs = await TranslationService.listLanguages({ enabledOnly: true });

            const buttons = langs.map((l) => [
                Button.inline(
                    `${l.code === currentLang ? "✅ " : ""}${l.name} (${l.nativeName})`,
                    Buffer.from(`helpcenter:setlang:${l.code}`)
                )
            ]);
            buttons.push([Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]);

            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🌐 **Select Help Center Language**\n\nCurrent active language: \`${currentLang.toUpperCase()}\``,
                buttons
            );
            return;
        }

        if (ctx.data.startsWith("helpcenter:setlang:")) {
            const code = ctx.data.slice("helpcenter:setlang:".length);
            await TranslationService.setUserManualLanguage(ctx.userId, code);
            const landing = await buildBotHelpLandingScreen({ userId: ctx.userId });
            await editMenuMessage(ctx.event, ctx.bot, landing.text, landing.buttons);
        }
        } catch (err: unknown) {
            if (err instanceof HelpStorageUnavailableError) {
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    "⚠️ **Help Center Temporarily Unavailable**\nThe documentation database is currently offline. Please try again in a moment.",
                    [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
                );
                return;
            }
            throw err;
        }
    });
}
