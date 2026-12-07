import { Button } from "telegram/tl/custom/button";
import { BotEvents } from "../../../telegram/bot/events";
import { DmFlowCoordinator } from "../../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { BotMessageContext } from "../../../telegram/types";
import { editMenuMessage } from "../../menus/screens";
import { HelpPermissions } from "../permissions/help-permissions";
import { TranslationEntityType } from "../shared/types";
import { normalizeLanguageCode, TranslationService } from "./translation-service";

interface TranslationFlowState {
    userId: string;
    mode: "ADD_LANG" | "EDIT_LANG_NAME" | "UPSERT_TRANSLATION" | "PREVIEW_TRANSLATION";
    targetLangCode?: string;
    expiresAt: number;
}

const translationFlows = new Map<string, TranslationFlowState>();

export function clearTranslationFlowForTest(userId?: string): void {
    if (userId) translationFlows.delete(userId);
    else translationFlows.clear();
}

function setTranslationFlow(state: Omit<TranslationFlowState, "expiresAt">): void {
    void DmFlowCoordinator.activate(state.userId, "translation_panel");
    translationFlows.set(state.userId, {
        ...state,
        expiresAt: Date.now() + 10 * 60 * 1000
    });
}

function getTranslationFlow(userId: string): TranslationFlowState | null {
    const entry = translationFlows.get(userId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        translationFlows.delete(userId);
        return null;
    }
    return entry;
}

export async function buildLanguageManagerHomeView(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const langs = await TranslationService.listLanguages();
    const langLines = langs.map(
        (l) =>
            `• ${l.enabled ? "🟢" : "⚪"} **${l.name}** (${l.nativeName}) — \`${l.code}\`${l.isDefault ? " [Default]" : ""}`
    );

    const text = [
        `5️⃣ **Language & Translation Manager**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Configured Languages:** \`${langs.length}\``,
        `• **Fallback Policy:** English (\`en\`) automatic fallback for missing fields`,
        ``,
        ...langLines
    ].join("\n");

    const buttons = [
        [
            Button.inline("➕ Add Language", Buffer.from("langmgr:add")),
            Button.inline("⚙️ Enable / Edit Langs", Buffer.from("langmgr:langs"))
        ],
        [
            Button.inline("✏️ Manage Translations", Buffer.from("langmgr:edit:start")),
            Button.inline("📊 Completion Status", Buffer.from("langmgr:status"))
        ],
        [
            Button.inline("⚠️ Missing Translations", Buffer.from("langmgr:missing")),
            Button.inline("👁 Preview Translation", Buffer.from("langmgr:preview:start"))
        ],
        [
            Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function handleTranslationInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const flow = getTranslationFlow(ctx.senderId);
    if (!flow) return false;

    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        translationFlows.delete(ctx.senderId);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "❌ Language manager action cancelled." });
        return true;
    }

    try {
        if (flow.mode === "ADD_LANG") {
            const parts = raw.split("|").map((p) => p.trim());
            if (parts.length < 2) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Format: `<code> | <English Name> | <Native Name>` (e.g., `hi | Hindi | हिन्दी`)."
                });
                return true;
            }
            translationFlows.delete(ctx.senderId);
            await TranslationService.addLanguage(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                { code: parts[0], name: parts[1], nativeName: parts[2] || parts[1] }
            );
            const home = await buildLanguageManagerHomeView();
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Language \`${normalizeLanguageCode(parts[0])}\` Added!**\n\n${home.text}`,
                buttons: home.buttons
            });
            return true;
        }

        if (flow.mode === "EDIT_LANG_NAME" && flow.targetLangCode) {
            const code = flow.targetLangCode;
            const parts = raw.split("|").map((p) => p.trim());
            translationFlows.delete(ctx.senderId);
            await TranslationService.updateLanguage(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                code,
                { name: parts[0], nativeName: parts[1] || parts[0] }
            );
            const home = await buildLanguageManagerHomeView();
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Language \`${code}\` Updated!**\n\n${home.text}`,
                buttons: home.buttons
            });
            return true;
        }

        if (flow.mode === "UPSERT_TRANSLATION") {
            // Format: entityType | entityId | langCode | field1=val1 ; field2=val2
            const parts = raw.split("|").map((p) => p.trim());
            if (parts.length < 4) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message:
                        "⚠️ Format: `<category|command|guide|tutorial> | <entityId> | <langCode> | <field=value; field2=value2>`"
                });
                return true;
            }
            const entityType = parts[0].toLowerCase() as TranslationEntityType;
            const entityId = parts[1];
            const languageCode = parts[2];
            const pairs = parts.slice(3).join("|").split(";");
            const fields: Record<string, string> = {};
            for (const pair of pairs) {
                const eq = pair.indexOf("=");
                if (eq > 0) {
                    const k = pair.slice(0, eq).trim();
                    const v = pair.slice(eq + 1).trim();
                    if (k && v) fields[k] = v;
                }
            }

            translationFlows.delete(ctx.senderId);
            const saved = await TranslationService.upsertTranslation(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                { entityType, entityId, languageCode, fields }
            );
            const preview = await TranslationService.previewEntityTranslation(
                entityType,
                entityId,
                saved.languageCode
            );
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Translation Saved (${saved.complete ? "Complete" : "Partial"})!**\n\n${preview}`,
                buttons: [[Button.inline("⬅️ Language Manager", Buffer.from("langmgr:home"))]]
            });
            return true;
        }

        if (flow.mode === "PREVIEW_TRANSLATION") {
            const parts = raw.split("|").map((p) => p.trim());
            if (parts.length < 3) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Format: `<category|command|guide|tutorial> | <entityId> | <langCode>`"
                });
                return true;
            }
            translationFlows.delete(ctx.senderId);
            const preview = await TranslationService.previewEntityTranslation(
                parts[0].toLowerCase() as TranslationEntityType,
                parts[1],
                parts[2]
            );
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: preview,
                buttons: [[Button.inline("⬅️ Language Manager", Buffer.from("langmgr:home"))]]
            });
            return true;
        }
    } catch (err: unknown) {
        translationFlows.delete(ctx.senderId);
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: `❌ ${msg}`,
            buttons: [[Button.inline("⬅️ Language Manager", Buffer.from("langmgr:home"))]]
        });
        return true;
    }

    return false;
}

export function registerLanguageManagerHandlers(): void {
    DmFlowCoordinator.register("translation_panel", clearTranslationFlowForTest);
    BotEvents.registerInterceptor(handleTranslationInput);

    ButtonRouter.registerPrefix("langmgr:", async (ctx) => {
        if (!(await HelpPermissions.hasPermission(ctx.userId, "help.translation.edit"))) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({ message: "⛔ Requires help.translation.edit", alert: true })
                    .catch(() => {});
            }
            return;
        }

        if (ctx.data === "langmgr:home") {
            translationFlows.delete(ctx.userId);
            const view = await buildLanguageManagerHomeView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "langmgr:add") {
            setTranslationFlow({ userId: ctx.userId, mode: "ADD_LANG" });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `➕ **Add Supported Language**\n\nSend \`<code> | <English Name> | <Native Name>\` (e.g., \`hi | Hindi | हिन्दी\`), or \`/cancel\`:`,
                [[Button.inline("❌ Cancel", Buffer.from("langmgr:home"))]]
            );
            return;
        }

        if (ctx.data === "langmgr:langs") {
            const langs = await TranslationService.listLanguages();
            const buttons: ReturnType<typeof Button.inline>[][] = langs.map((l) => [
                Button.inline(
                    `${l.enabled ? "🟢" : "⚪"} ${l.name} (${l.code})`,
                    Buffer.from(`langmgr:toggle:${l.code}`)
                ),
                Button.inline("✏️ Rename", Buffer.from(`langmgr:editname:${l.code}`))
            ]);
            buttons.push([Button.inline("⬅️ Back", Buffer.from("langmgr:home"))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `⚙️ **Manage Languages**\n\nTap a language to Enable/Disable it, or tap Rename:`,
                buttons
            );
            return;
        }

        if (ctx.data.startsWith("langmgr:toggle:")) {
            const code = ctx.data.slice("langmgr:toggle:".length);
            try {
                await TranslationService.toggleLanguageEnabled(
                    { userId: ctx.userId, name: ctx.firstName },
                    code
                );
                const view = await buildLanguageManagerHomeView();
                await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event.answer({ message: msg, alert: true }).catch(() => {});
                }
            }
            return;
        }

        if (ctx.data.startsWith("langmgr:editname:")) {
            const code = ctx.data.slice("langmgr:editname:".length);
            setTranslationFlow({ userId: ctx.userId, mode: "EDIT_LANG_NAME", targetLangCode: code });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✏️ Send \`<New English Name> | <New Native Name>\` for \`${code}\`:`,
                [[Button.inline("❌ Cancel", Buffer.from("langmgr:home"))]]
            );
            return;
        }

        if (ctx.data === "langmgr:edit:start") {
            setTranslationFlow({ userId: ctx.userId, mode: "UPSERT_TRANSLATION" });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✏️ **Add / Edit Entity Translation**\n\nSend:\n\`<category|command|guide|tutorial> | <entityId> | <langCode> | <field=value; field2=value2>\`\n\nExample:\n\`command | ping | hi | commandName=पिंग; shortDescription=लेटेंसी जांचें\``,
                [[Button.inline("❌ Cancel", Buffer.from("langmgr:home"))]]
            );
            return;
        }

        if (ctx.data === "langmgr:status") {
            const langs = await TranslationService.listLanguages();
            const reports = await Promise.all(
                langs.map((l) => TranslationService.getTranslationCompletionReport(l.code))
            );
            const lines = [
                `📊 **Translation Completion Status**`,
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                ...reports.map(
                    (r) =>
                        `• **${r.languageName}** (\`${r.languageCode}\`): \`${r.completionPct}%\` (\`${r.completedEntities}/${r.totalEntities}\` complete, \`${r.partialEntities}\` partial, \`${r.missingEntities}\` missing)`
                )
            ];
            await editMenuMessage(ctx.event, ctx.bot, lines.join("\n"), [
                [Button.inline("⬅️ Back", Buffer.from("langmgr:home"))]
            ]);
            return;
        }

        if (ctx.data === "langmgr:missing") {
            const langs = (await TranslationService.listLanguages()).filter((l) => l.code !== "en");
            if (langs.length === 0) {
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    `⚠️ No non-English languages configured yet. Add a language first.`,
                    [[Button.inline("⬅️ Back", Buffer.from("langmgr:home"))]]
                );
                return;
            }
            const buttons = langs.map((l) => [
                Button.inline(
                    `⚠️ Missing in ${l.name} (${l.code})`,
                    Buffer.from(`langmgr:missinglang:${l.code}`)
                )
            ]);
            buttons.push([Button.inline("⬅️ Back", Buffer.from("langmgr:home"))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `⚠️ **Select Language to View Missing Translations:**`,
                buttons
            );
            return;
        }

        if (ctx.data.startsWith("langmgr:missinglang:")) {
            const code = ctx.data.slice("langmgr:missinglang:".length);
            const report = await TranslationService.getTranslationCompletionReport(code);
            const lines = [
                `⚠️ **Missing Translations — ${report.languageName} (\`${report.languageCode}\`)**`,
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
            ];
            if (report.missingItems.length === 0) {
                lines.push("✅ All active documentation records are 100% translated!");
            } else {
                for (const item of report.missingItems.slice(0, 12)) {
                    lines.push(
                        `• [${item.entityType}] \`${item.entityId}\` (${item.label}) — missing: \`${item.missingFields.join(", ")}\``
                    );
                }
            }
            await editMenuMessage(ctx.event, ctx.bot, lines.join("\n"), [
                [Button.inline("⬅️ Back", Buffer.from("langmgr:missing"))]
            ]);
            return;
        }

        if (ctx.data === "langmgr:preview:start") {
            setTranslationFlow({ userId: ctx.userId, mode: "PREVIEW_TRANSLATION" });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `👁 **Preview Translation**\n\nSend \`<category|command|guide|tutorial> | <entityId> | <langCode>\` (e.g., \`command | ping | hi\`):`,
                [[Button.inline("❌ Cancel", Buffer.from("langmgr:home"))]]
            );
        }
    });
}
