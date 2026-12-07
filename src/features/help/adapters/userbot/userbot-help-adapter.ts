import { TelegramClient } from "telegram";
import { logger } from "../../../../core/logger";
import { HelpStorageUnavailableError } from "../../shared/collections";
import { SpeedEngine } from "../../../../speed/engine";
import { UserCommandPayload } from "../../../../telegram/types";
import { MediaService } from "../../media/media-service";
import { SearchService } from "../../search/search-service";
import { HelpCenterEngine } from "../../shared/help-engine";
import { getConfiguredPlatformPrefixes } from "../../shared/prefix-config";
import { TranslationService } from "../../translations/translation-service";
import { renderUserbotTutorialStepText } from "../../tutorials/tutorial-runner";

const MAX_TELEGRAM_MESSAGE_CHARS = 3900;

function isBenignEditError(err: unknown): boolean { return /MESSAGE_NOT_MODIFIED/i.test(err instanceof Error ? err.message : String(err)); }
async function safeSendUserbotChunk(client: TelegramClient, peerId: any, text: string, chunkIndex: number): Promise<void> {
    if (!peerId || typeof client?.sendMessage !== "function") return;
    try { await client.sendMessage(peerId, { message: text }); } catch (err: unknown) { logger.error("userbot_help", "send_message_failed", { chunkIndex, message: err instanceof Error ? err.message : String(err) }); }
}
async function sendOrEditUserbotText(client: TelegramClient, message: any, text: string): Promise<void> {
    const chunks: string[] = []; let rem = text;
    while (rem.length > MAX_TELEGRAM_MESSAGE_CHARS) { let idx = rem.lastIndexOf("\n", MAX_TELEGRAM_MESSAGE_CHARS); if (idx <= 0) idx = MAX_TELEGRAM_MESSAGE_CHARS; chunks.push(rem.slice(0, idx)); rem = rem.slice(idx).replace(/^\n+/, ""); }
    if (rem.length > 0 || chunks.length === 0) chunks.push(rem);
    if (typeof message?.edit === "function") {
        try { await message.edit({ text: chunks[0] }); for (let i = 1; i < chunks.length; i++) await safeSendUserbotChunk(client, message?.peerId, chunks[i], i); return; }
        catch (err: unknown) { if (isBenignEditError(err)) return; logger.warn("userbot_help", "edit_fallback_to_send", { messageId: message?.id ?? null, message: err instanceof Error ? err.message : String(err) }); }
    }
    for (let i = 0; i < chunks.length; i++) await safeSendUserbotChunk(client, message?.peerId, chunks[i], i);
}

export async function renderUserbotLandingText(params: {
    userId: string;
    role: "OWNER" | "USER";
}): Promise<string> {
    const [lang, prefixes] = await Promise.all([
        TranslationService.getOrDetectUserLanguage(params.userId),
        getConfiguredPlatformPrefixes()
    ]);
    const p = prefixes.userbot[0] || ".";
    const altPrefixes = prefixes.userbot.join(" or ");

    const landing = await HelpCenterEngine.getLandingData({
        platform: "userbot",
        languageCode: lang,
        actorRole: params.role
    });

    return [
        `📚 **SAMOSA USERBOT HELP CENTER**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Userbot Commands:** \`${landing.commandCount}\` | **Categories:** \`${landing.categoryCount}\``,
        `• **Guides:** \`${landing.guideCount}\` | **Tutorials:** \`${landing.tutorialCount}\` | **Videos:** \`${landing.videoCount}\``,
        `• **Active Prefixes:** \`${altPrefixes}\` | **Language:** \`${lang.toUpperCase()}\``,
        ``,
        `🧭 **Navigation Commands:**`,
        `• \`${p}help commands [page]\` — Browse all Userbot commands`,
        `• \`${p}help categories\` — Browse command categories`,
        `• \`${p}help category <id> [page]\` — View commands in a category`,
        `• \`${p}help search <keyword>\` — Search commands & guides`,
        `• \`${p}help <command>\` — Inspect full syntax, aliases & examples`,
        `• \`${p}help guide <guide_id>\` — Read detailed guide`,
        `• \`${p}help tutorials\` — View interactive & video tutorials`,
        `• \`${p}help faqs\` — Read Frequently Asked Questions`,
        `• \`${p}help lang [code]\` — View or switch language`
    ].join("\n");
}

export async function renderUserbotCommandsText(params: {
    userId: string;
    role: "OWNER" | "USER";
    page: number;
    categoryId?: string;
}): Promise<string> {
    const [lang, prefixes] = await Promise.all([
        TranslationService.getOrDetectUserLanguage(params.userId),
        getConfiguredPlatformPrefixes()
    ]);
    const p = prefixes.userbot[0] || ".";
    const pageSize = 8;

    const res = await HelpCenterEngine.listCommands({
        platform: "userbot",
        languageCode: lang,
        actorRole: params.role,
        categoryId: params.categoryId,
        page: params.page,
        pageSize
    });

    const totalPages = Math.max(1, Math.ceil(res.total / pageSize));
    const lines: string[] = [
        params.categoryId
            ? `🗂 **Category \`${params.categoryId}\` Commands (Page ${res.page + 1}/${totalPages})**`
            : `📚 **Userbot Commands (Page ${res.page + 1}/${totalPages})**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    ];

    if (res.items.length === 0) {
        lines.push("_No published Userbot commands found in this section._");
    } else {
        for (const item of res.items) {
            const badges = [
                item.hasGuide ? "📖" : null,
                item.hasTutorial ? "🎓" : null
            ]
                .filter(Boolean)
                .join("");
            lines.push(
                `• \`${item.syntax}\` — **${item.commandName}** ${badges}\n  ${item.shortDescription} _(Perm: ${item.requiredPermissions})_`
            );
        }
    }

    lines.push(
        ``,
        `💡 _Inspect any command:_ \`${p}help <command>\``
    );
    if ((res.page + 1) * pageSize < res.total) {
        const nextCmd = params.categoryId
            ? `${p}help category ${params.categoryId} ${res.page + 2}`
            : `${p}help commands ${res.page + 2}`;
        lines.push(`➡️ _Next page:_ \`${nextCmd}\``);
    }

    return lines.join("\n");
}

export async function renderUserbotCommandDetailText(params: {
    userId: string;
    role: "OWNER" | "USER";
    commandKey: string;
}): Promise<string> {
    const [lang, prefixes] = await Promise.all([
        TranslationService.getOrDetectUserLanguage(params.userId),
        getConfiguredPlatformPrefixes()
    ]);
    const p = prefixes.userbot[0] || ".";

    const detail = await HelpCenterEngine.getCommandDetails({
        platform: "userbot",
        languageCode: lang,
        actorRole: params.role,
        commandKey: params.commandKey
    });

    if (!detail) {
        return [
            `⚠️ Command \`${params.commandKey}\` is not available on Samosa Userbot.`,
            `🔎 Try searching: \`${p}help search ${params.commandKey}\``
        ].join("\n");
    }

    const lines: string[] = [
        `📘 **${detail.commandName}** (\`${detail.commandKey}\`)`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `${detail.shortDescription}`,
        ``,
        `• **Primary Syntax:** \`${detail.syntax}\``,
        `• **Category:** ${detail.categoryName} (\`${detail.categoryId}\`)`,
        `• **Available On:** ${detail.availablePlatformsLabel}`,
        `• **Required Permission:** \`${detail.requiredPermissions}\``
    ];

    if (detail.alternativeSyntax.length > 0) {
        lines.push(
            `• **Alternative Syntax:** ${detail.alternativeSyntax.map((s) => `\`${s}\``).join(", ")}`
        );
    }
    if (detail.aliases.length > 0) {
        lines.push(`• **Aliases:** ${detail.aliases.map((a) => `\`${a}\``).join(", ")}`);
    }
    if (detail.usageInstructions) {
        lines.push(`• **Userbot Instructions:** ${detail.usageInstructions}`);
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
        lines.push(
            ``,
            `🔗 **Related Commands:** ${detail.relatedCommands.map((r) => `\`${r.syntax}\``).join(", ")}`
        );
    }
    if (detail.relatedGuideId) {
        const guideLabel = detail.relatedGuideTitle ? `${detail.relatedGuideTitle} — ` : "";
        lines.push(`📖 **Detailed Guide:** ${guideLabel}\`${p}help guide ${detail.relatedGuideId}\``);
    }
    if (detail.relatedTutorialId) {
        lines.push(`🎓 **Interactive Tutorial:** \`${p}help tutorial ${detail.relatedTutorialId}\``);
    }

    return lines.join("\n");
}

export function registerUserbotHelpCenterHandlers(): void {
    SpeedEngine.registerCommand({
        name: ".faq",
        aliases: [".faqs"],
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "View Samosa Frequently Asked Questions",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const prefixes = await getConfiguredPlatformPrefixes();
            const p = prefixes.userbot[0] || ".";
            const lang = await TranslationService.getOrDetectUserLanguage(identity.userId);
            const faqs = await HelpCenterEngine.listFaqs({
                platform: "userbot",
                languageCode: lang
            });
            const lines = [
                `❓ **Samosa Frequently Asked Questions (${faqs.length})**`,
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                ...(faqs.length === 0
                    ? ["_No published FAQs available yet._"]
                    : faqs.slice(0, 8).map((f, idx) => `${idx + 1}. **Q: ${f.question}**\n   A: ${f.answer}`)),
                ``,
                `💡 _Open full Help Center:_ \`${p}help\``
            ];
            await ctx.timeTelegram(() => sendOrEditUserbotText(client, message, lines.join("\n")));
        }
    });

    SpeedEngine.registerCommand({
        name: ".help",
        aliases: [".h", ".docs"],
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Open the unified Samosa Userbot Help Center, search commands, guides, and tutorials",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            try {
            const role: "OWNER" | "USER" = identity.role === "OWNER" ? "OWNER" : "USER";
            const args = ctx.input.args.slice(1);
            const sub = (args[0] || "").toLowerCase().trim();
            const prefixes = await getConfiguredPlatformPrefixes();
            const p = prefixes.userbot[0] || ".";

            if (!sub || sub === "home") {
                const text = await renderUserbotLandingText({
                    userId: identity.userId,
                    role
                });
                await ctx.timeTelegram(() => sendOrEditUserbotText(client, message, text));
                return;
            }

            if (sub === "commands" || sub === "cmds" || sub === "all") {
                const pageArg = Number(args[1] || "1");
                const page = Number.isFinite(pageArg) && pageArg >= 1 ? Math.floor(pageArg) - 1 : 0;
                const text = await renderUserbotCommandsText({
                    userId: identity.userId,
                    role,
                    page
                });
                await ctx.timeTelegram(() => sendOrEditUserbotText(client, message, text));
                return;
            }

            if (sub === "categories" || sub === "cats") {
                const lang = await TranslationService.getOrDetectUserLanguage(identity.userId);
                const categories = await HelpCenterEngine.listCategories({
                    platform: "userbot",
                    languageCode: lang,
                    actorRole: role
                });

                const lines = [
                    `🗂 **Userbot Help Categories**`,
                    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                    ...(categories.length === 0
                        ? ["_No published categories available yet._"]
                        : categories.map(
                              (c) =>
                                  `• ${c.icon} **${c.name}** (\`${c.categoryId}\`) — \`${c.commandCount}\` commands\n  _${c.description}_`
                          )),
                    ``,
                    `💡 _Open category:_ \`${p}help category <category_id>\``
                ];
                await ctx.timeTelegram(() =>
                    sendOrEditUserbotText(client, message, lines.join("\n"))
                );
                return;
            }

            if (sub === "category" || sub === "cat") {
                const categoryId = (args[1] || "").toLowerCase().trim();
                if (!categoryId) {
                    await ctx.timeTelegram(() =>
                        sendOrEditUserbotText(
                            client,
                            message,
                            `⚠️ **Usage:** \`${p}help category <category_id> [page]\``
                        )
                    );
                    return;
                }
                const pageArg = Number(args[2] || "1");
                const page = Number.isFinite(pageArg) && pageArg >= 1 ? Math.floor(pageArg) - 1 : 0;
                const text = await renderUserbotCommandsText({
                    userId: identity.userId,
                    role,
                    page,
                    categoryId
                });
                await ctx.timeTelegram(() => sendOrEditUserbotText(client, message, text));
                return;
            }

            if (sub === "search" || sub === "s" || sub === "find") {
                const query = args.slice(1).join(" ").trim();
                if (!query) {
                    await ctx.timeTelegram(() =>
                        sendOrEditUserbotText(
                            client,
                            message,
                            `⚠️ **Usage:** \`${p}help search <keyword>\``
                        )
                    );
                    return;
                }

                const lang = await TranslationService.getOrDetectUserLanguage(identity.userId);
                const results = await SearchService.search({
                    query,
                    platform: "userbot",
                    languageCode: lang,
                    actorRole: role,
                    actorId: identity.userId,
                    page: 0,
                    pageSize: 8
                });

                const lines = [
                    `🔎 **Userbot Help Search: \`${query}\`**`,
                    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
                ];

                if (results.commands.length === 0 && results.guides.length === 0) {
                    lines.push("_No matching published commands or guides found._");
                } else {
                    for (const c of results.commands) {
                        lines.push(`• \`${c.syntax}\` — **${c.commandName}**: ${c.shortDescription}`);
                    }
                    for (const g of results.guides) {
                        lines.push(`• 📖 **Guide (\`${g.guideId}\`):** ${g.title} — ${g.intro}`);
                    }
                }

                await ctx.timeTelegram(() =>
                    sendOrEditUserbotText(client, message, lines.join("\n"))
                );
                return;
            }

            if (sub === "guide") {
                const guideId = (args[1] || "").toLowerCase().trim();
                if (!guideId) {
                    await ctx.timeTelegram(() =>
                        sendOrEditUserbotText(
                            client,
                            message,
                            `⚠️ **Usage:** \`${p}help guide <guide_id>\``
                        )
                    );
                    return;
                }

                const lang = await TranslationService.getOrDetectUserLanguage(identity.userId);
                const guide = await HelpCenterEngine.getGuideDetails({
                    platform: "userbot",
                    languageCode: lang,
                    guideId
                });

                if (!guide) {
                    await ctx.timeTelegram(() =>
                        sendOrEditUserbotText(
                            client,
                            message,
                            `⚠️ Guide \`${guideId}\` is not published or not available on Userbot.`
                        )
                    );
                    return;
                }

                await ctx.timeTelegram(() =>
                    sendOrEditUserbotText(client, message, guide.renderedBody)
                );

                // Deliver attached media using Userbot MTProto file reference (never Bot file_id)
                for (const asset of guide.mediaAssets) {
                    if (asset.userbotFileRef && message?.peerId) {
                        await MediaService.deliverMediaWithFallback({
                            client,
                            target: message.peerId,
                            platform: "userbot",
                            media: asset,
                            caption: `${guide.title} — ${asset.name}`
                        });
                    }
                }
                return;
            }

            if (sub === "tutorial" || sub === "tut") {
                const tutorialId = (args[1] || "").toLowerCase().trim();
                if (!tutorialId) {
                    await ctx.timeTelegram(() =>
                        sendOrEditUserbotText(
                            client,
                            message,
                            `⚠️ **Usage:** \`${p}help tutorial <tutorial_id> [step] [answer]\``
                        )
                    );
                    return;
                }
                const stepNum = args[2] ? Number(args[2]) : 1;
                const quizAnswer = args[3] ? String(args[3]).trim() : undefined;
                const tutText = await renderUserbotTutorialStepText({
                    userId: identity.userId,
                    tutorialId,
                    stepNumber1Based: Number.isFinite(stepNum) ? stepNum : 1,
                    quizAnswerOption: quizAnswer,
                    client,
                    peerId: message?.peerId
                });
                await ctx.timeTelegram(() => sendOrEditUserbotText(client, message, tutText));
                return;
            }

            if (sub === "tutorials" || sub === "tuts" || sub === "videos") {
                const videoOnly = sub === "videos";
                const lang = await TranslationService.getOrDetectUserLanguage(identity.userId);
                const list = await HelpCenterEngine.listTutorials({
                    platform: "userbot",
                    languageCode: lang,
                    videoOnly
                });

                const lines = [
                    videoOnly
                        ? `🎥 **Userbot Video Guides**`
                        : `🎓 **Userbot Tutorials & Video Guides**`,
                    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                    ...(list.length === 0
                        ? ["_No published tutorials available yet._"]
                        : list.map(
                              (t) =>
                                  `• ${t.kind === "VIDEO_WRITTEN" ? "🎥" : "🎓"} **${t.title}** (\`${t.tutorialId}\`, ${t.stepCount} steps)\n  _${t.summary}_`
                          )),
                    ``,
                    `💡 _Start tutorial:_ \`${p}help tutorial <tutorial_id>\``
                ];

                await ctx.timeTelegram(() =>
                    sendOrEditUserbotText(client, message, lines.join("\n"))
                );
                return;
            }

            if (sub === "faqs" || sub === "faq") {
                const lang = await TranslationService.getOrDetectUserLanguage(identity.userId);
                const faqs = await HelpCenterEngine.listFaqs({
                    platform: "userbot",
                    languageCode: lang
                });

                const lines = [
                    `❓ **Frequently Asked Questions**`,
                    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                    ...(faqs.length === 0
                        ? ["_No published FAQs available yet._"]
                        : faqs
                              .slice(0, 10)
                              .map((f) => `• **Q: ${f.question}**\n  A: ${f.answer}`))
                ];

                await ctx.timeTelegram(() =>
                    sendOrEditUserbotText(client, message, lines.join("\n"))
                );
                return;
            }

            if (sub === "lang" || sub === "language") {
                const targetCode = (args[1] || "").toLowerCase().trim();
                if (!targetCode) {
                    const [currentLang, langs] = await Promise.all([
                        TranslationService.getOrDetectUserLanguage(identity.userId),
                        TranslationService.listLanguages({ enabledOnly: true })
                    ]);
                    const lines = [
                        `🌐 **Help Center Languages**`,
                        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                        `• **Current Active Language:** \`${currentLang.toUpperCase()}\``,
                        ``,
                        ...langs.map(
                            (l) =>
                                `• ${l.code === currentLang ? "✅" : "⚪"} **${l.name}** (${l.nativeName}) — \`${l.code}\``
                        ),
                        ``,
                        `💡 _Switch language:_ \`${p}help lang <code>\``
                    ];
                    await ctx.timeTelegram(() =>
                        sendOrEditUserbotText(client, message, lines.join("\n"))
                    );
                    return;
                }

                const chosen = await TranslationService.setUserManualLanguage(
                    identity.userId,
                    targetCode
                );
                const landingText = await renderUserbotLandingText({
                    userId: identity.userId,
                    role
                });
                await ctx.timeTelegram(() =>
                    sendOrEditUserbotText(
                        client,
                        message,
                        `✅ **Help Center language set to \`${chosen.toUpperCase()}\`.**\n\n${landingText}`
                    )
                );
                return;
            }

            // Default: treat argument as command key lookup (e.g. `.help ping` or `#help .ping`)
            const cleanCmdKey = sub.replace(/^[/.#]+/, "");
            const detailText = await renderUserbotCommandDetailText({
                userId: identity.userId,
                role,
                commandKey: cleanCmdKey
            });
            await ctx.timeTelegram(() => sendOrEditUserbotText(client, message, detailText));
            } catch (err: unknown) { if (err instanceof HelpStorageUnavailableError) { await ctx.timeTelegram(() => sendOrEditUserbotText(client, message, "⚠️ **Help Center Temporarily Unavailable**\nThe documentation database is currently offline.")); return; } throw err; }
        }
    });
}
