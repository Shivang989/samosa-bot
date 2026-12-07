import { Button } from "telegram/tl/custom/button";
import { BotEvents } from "../../../telegram/bot/events";
import { DmFlowCoordinator } from "../../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { BotMessageContext } from "../../../telegram/types";
import { editMenuMessage } from "../../menus/screens";
import { CategoryService } from "../categories/category-service";
import { canAccessDocumentationManager } from "../permissions/help-permissions";
import { HelpPermissions } from "../permissions/help-permissions";
import { HelpTargetAudience } from "../shared/types";
import { CommandService, CreateCommandInput, normalizeCommandKey } from "./command-service";

interface CommandFlowState {
    userId: string;
    mode:
        | "ADD_KEY"
        | "ADD_NAME"
        | "ADD_DESC"
        | "ADD_SYNTAX"
        | "ADD_ALIASES"
        | "ADD_CATEGORY"
        | "EDIT_FIELD"
        | "VARIANT_INPUT"
        | "SEARCH_QUERY";
    targetCommandKey?: string;
    editField?: string;
    variantPlatform?: "bot" | "userbot";
    draft?: Partial<CreateCommandInput>;
    expiresAt: number;
}

const commandFlows = new Map<string, CommandFlowState>();

export function clearCommandFlowForTest(userId?: string): void {
    if (userId) commandFlows.delete(userId);
    else commandFlows.clear();
}

function setCommandFlow(state: Omit<CommandFlowState, "expiresAt">): void {
    void DmFlowCoordinator.activate(state.userId, "command_panel");
    commandFlows.set(state.userId, {
        ...state,
        expiresAt: Date.now() + 10 * 60 * 1000
    });
}

function getCommandFlow(userId: string): CommandFlowState | null {
    const entry = commandFlows.get(userId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        commandFlows.delete(userId);
        return null;
    }
    return entry;
}

export function buildCommandManagerMenuView(): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const text = [
        `1️⃣ **Command Manager**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Manage command documentation records independently from runtime code:`
    ].join("\n");

    const buttons = [
        [
            Button.inline("➕ Add Command", Buffer.from("cmdmgr:add:start")),
            Button.inline("✏️ Edit Command", Buffer.from("cmdmgr:browse:0"))
        ],
        [
            Button.inline("🧩 Add Command Variant", Buffer.from("cmdmgr:browse:0")),
            Button.inline("👁 Show / Hide in Help", Buffer.from("cmdmgr:browse:0"))
        ],
        [
            Button.inline("📂 Move Command", Buffer.from("cmdmgr:browse:0")),
            Button.inline("🗑 Delete / Restore", Buffer.from("cmdmgr:archived:0"))
        ],
        [Button.inline("🔎 Browse / Search Commands", Buffer.from("cmdmgr:search:prompt"))],
        [
            Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function buildCommandInspectView(commandKey: string): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const inspected = await CommandService.inspectCommand(commandKey);
    if (!inspected) {
        return {
            text: `⚠️ Command \`${commandKey}\` not found.`,
            buttons: [[Button.inline("⬅️ Back", Buffer.from("cmdmgr:home"))]]
        };
    }

    const { command: c, runtime } = inspected;
    const visText = `Bot ${c.visibility.bot ? "✅" : "❌"} | Userbot ${c.visibility.userbot ? "✅" : "❌"} | Web ${c.visibility.web ? "✅" : "❌"}`;
    const aliasesText = c.aliases.length > 0 ? c.aliases.map((a) => `\`${a}\``).join(", ") : "_None_";

    const lines = [
        `📘 **Command: ${c.commandName}** (\`${c.commandKey}\`)`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Documentation Status:** \`${c.status}\` (v${c.version})`,
        `• **Runtime Availability:** ${runtime.summaryLabel}`,
        `• **Category:** \`${c.categoryId}\``,
        `• **Audience:** \`${c.targetAudience}\``,
        `• **Primary Syntax:** \`${c.syntax}\``,
        `• **Aliases:** ${aliasesText}`,
        `• **Required Permission:** \`${c.requiredPermissions}\``,
        `• **Help Visibility:** ${visText}`,
        `• **Description:** ${c.shortDescription}`
    ];

    if (c.platformVariants?.bot) {
        lines.push(`• **Bot Variant:** \`${c.platformVariants.bot.syntax}\``);
    }
    if (c.platformVariants?.userbot) {
        lines.push(`• **Userbot Variant:** \`${c.platformVariants.userbot.syntax}\``);
    }

    const buttons: ReturnType<typeof Button.inline>[][] = [
        [
            Button.inline("✏️ Edit Fields", Buffer.from(`cmdmgr:editmenu:${c.commandKey}`)),
            Button.inline("🧩 Add Variant", Buffer.from(`cmdmgr:variant:${c.commandKey}`))
        ],
        [
            Button.inline("👁 Show/Hide Help", Buffer.from(`cmdmgr:vis:${c.commandKey}`)),
            Button.inline("📂 Move Category", Buffer.from(`cmdmgr:move:${c.commandKey}`))
        ],
        [
            Button.inline(
                c.status === "PUBLISHED" ? "📝 Unpublish to Draft" : "🚀 Publish Command",
                Buffer.from(`cmdmgr:status:${c.commandKey}:${c.status === "PUBLISHED" ? "DRAFT" : "PUBLISHED"}`)
            ),
            Button.inline(
                c.status === "ARCHIVED" ? "♻️ Restore" : "🗑 Delete",
                Buffer.from(
                    c.status === "ARCHIVED"
                        ? `cmdmgr:restore:${c.commandKey}`
                        : `cmdmgr:delconfirm:${c.commandKey}`
                )
            )
        ],
        [
            Button.inline("⬅️ Browse List", Buffer.from("cmdmgr:browse:0")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text: lines.join("\n"), buttons };
}

function buildEditFieldsMenu(commandKey: string): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    return {
        text: `✏️ **Edit Command (\`${commandKey}\`)**\n\nSelect the individual field you want to update (all other fields remain preserved):`,
        buttons: [
            [
                Button.inline("Name", Buffer.from(`cmdmgr:editf:commandName:${commandKey}`)),
                Button.inline("Description", Buffer.from(`cmdmgr:editf:shortDescription:${commandKey}`))
            ],
            [
                Button.inline("Syntax", Buffer.from(`cmdmgr:editf:syntax:${commandKey}`)),
                Button.inline("Alt Syntax", Buffer.from(`cmdmgr:editf:alternativeSyntax:${commandKey}`))
            ],
            [
                Button.inline("Aliases", Buffer.from(`cmdmgr:editf:aliases:${commandKey}`)),
                Button.inline("Permissions", Buffer.from(`cmdmgr:editf:requiredPermissions:${commandKey}`))
            ],
            [
                Button.inline("Related Guide", Buffer.from(`cmdmgr:editf:relatedGuideId:${commandKey}`)),
                Button.inline("Tags", Buffer.from(`cmdmgr:editf:tags:${commandKey}`))
            ],
            [Button.inline("⬅️ Back to Command", Buffer.from(`cmdmgr:inspect:${commandKey}`))]
        ]
    };
}

export async function handleCommandInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const flow = getCommandFlow(ctx.senderId);
    if (!flow) return false;

    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        commandFlows.delete(ctx.senderId);
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "❌ Command manager action cancelled." });
        return true;
    }

    try {
        if (flow.mode === "SEARCH_QUERY") {
            commandFlows.delete(ctx.senderId);
            const found = await CommandService.searchCommands(raw, { page: 0, pageSize: 8 });
            if (found.items.length === 0) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: `🔎 No commands matched \`${raw}\`.`,
                    buttons: [[Button.inline("⬅️ Back", Buffer.from("cmdmgr:home"))]]
                });
                return true;
            }
            const buttons = found.items.map((c) => [
                Button.inline(
                    `${c.status === "PUBLISHED" ? "🟢" : "📝"} ${c.commandName} (${c.commandKey})`,
                    Buffer.from(`cmdmgr:inspect:${c.commandKey}`)
                )
            ]);
            buttons.push([Button.inline("⬅️ Back", Buffer.from("cmdmgr:home"))]);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `🔎 **Search Results for \`${raw}\` (${found.total}):**`,
                buttons
            });
            return true;
        }

        if (flow.mode === "ADD_KEY") {
            const key = normalizeCommandKey(raw);
            if (!key || key.length < 2) {
                await ctx.bot.sendMessage(ctx.replyTarget, {
                    message: "⚠️ Command key must be at least 2 alphanumeric characters (e.g., `ping`)."
                });
                return true;
            }
            setCommandFlow({
                userId: ctx.senderId,
                mode: "ADD_NAME",
                draft: { commandKey: key }
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ Key: \`${key}\`\n\nSend the **Command Display Name** (e.g., \`Ping Latency\`):`
            });
            return true;
        }

        if (flow.mode === "ADD_NAME") {
            setCommandFlow({
                userId: ctx.senderId,
                mode: "ADD_DESC",
                draft: { ...flow.draft, commandName: raw }
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Send a **Short Description** for **${raw}**:`
            });
            return true;
        }

        if (flow.mode === "ADD_DESC") {
            setCommandFlow({
                userId: ctx.senderId,
                mode: "ADD_SYNTAX",
                draft: { ...flow.draft, shortDescription: raw }
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Send the **Primary Command Syntax** (e.g., \`.ping\` or \`/start\`):`
            });
            return true;
        }

        if (flow.mode === "ADD_SYNTAX") {
            setCommandFlow({
                userId: ctx.senderId,
                mode: "ADD_ALIASES",
                draft: { ...flow.draft, syntax: raw }
            });
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Send comma-separated **Aliases** (or \`-\` if none):`
            });
            return true;
        }

        if (flow.mode === "ADD_ALIASES") {
            const aliases =
                raw === "-"
                    ? []
                    : raw
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean);
            const draft: Partial<CreateCommandInput> = { ...flow.draft, aliases };
            setCommandFlow({
                userId: ctx.senderId,
                mode: "ADD_ALIASES",
                draft
            });

            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `Choose **Available Platforms** for \`${draft.commandKey}\`:`,
                buttons: [
                    [
                        Button.inline("🤖 Bot Only", Buffer.from("cmdmgr:addaud:bot")),
                        Button.inline("👤 Userbot Only", Buffer.from("cmdmgr:addaud:userbot"))
                    ],
                    [Button.inline("🌐 Both (Bot & Userbot)", Buffer.from("cmdmgr:addaud:both"))],
                    [Button.inline("❌ Cancel", Buffer.from("cmdmgr:home"))]
                ]
            });
            return true;
        }

        if (flow.mode === "EDIT_FIELD" && flow.targetCommandKey && flow.editField) {
            const key = flow.targetCommandKey;
            const field = flow.editField;
            commandFlows.delete(ctx.senderId);

            const patch: Record<string, unknown> = {};
            if (field === "aliases" || field === "alternativeSyntax" || field === "tags") {
                patch[field] =
                    raw === "-"
                        ? []
                        : raw
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean);
            } else {
                patch[field] = raw === "-" ? "" : raw;
            }

            await CommandService.updateCommand(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                key,
                patch as any
            );

            const inspect = await buildCommandInspectView(key);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **Field \`${field}\` Updated!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }

        if (flow.mode === "VARIANT_INPUT" && flow.targetCommandKey && flow.variantPlatform) {
            const key = flow.targetCommandKey;
            const platform = flow.variantPlatform;
            commandFlows.delete(ctx.senderId);

            const parts = raw.split("|").map((p) => p.trim());
            const syntax = parts[0];
            const aliases = parts[1]
                ? parts[1]
                      .split(",")
                      .map((a) => a.trim())
                      .filter(Boolean)
                : [];
            const usageInstructions = parts[2] || undefined;
            const permissionNote = parts[3] || undefined;

            await CommandService.upsertCommandVariant(
                { userId: ctx.senderId, name: ctx.senderFirstName },
                key,
                platform,
                { syntax, aliases, usageInstructions, permissionNote }
            );

            const inspect = await buildCommandInspectView(key);
            await ctx.bot.sendMessage(ctx.replyTarget, {
                message: `✅ **${platform.toUpperCase()} Variant Saved!**\n\n${inspect.text}`,
                buttons: inspect.buttons
            });
            return true;
        }
    } catch (err: unknown) {
        commandFlows.delete(ctx.senderId);
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.bot.sendMessage(ctx.replyTarget, {
            message: `❌ ${msg}`,
            buttons: [[Button.inline("⬅️ Command Manager", Buffer.from("cmdmgr:home"))]]
        });
        return true;
    }

    return false;
}

export function registerCommandManagerHandlers(): void {
    DmFlowCoordinator.register("command_panel", clearCommandFlowForTest);
    BotEvents.registerInterceptor(handleCommandInput);

    ButtonRouter.registerPrefix("cmdmgr:", async (ctx) => {
        if (!(await canAccessDocumentationManager(ctx.userId))) { if (typeof ctx.event?.answer === "function") await ctx.event.answer({ message: "⛔ Documentation access required.", alert: true }).catch(() => {}); return; }
        if (ctx.data === "cmdmgr:home") {
            commandFlows.delete(ctx.userId);
            const view = buildCommandManagerMenuView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data === "cmdmgr:add:start") {
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.command.create"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event
                        .answer({ message: "⛔ Requires help.command.create", alert: true })
                        .catch(() => {});
                }
                return;
            }
            setCommandFlow({ userId: ctx.userId, mode: "ADD_KEY", draft: {} });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `➕ **Add Command Documentation**\n\nSend a unique **Command Key** (e.g., \`ping\`, \`save\`, \`assist\`), or \`/cancel\`:`,
                [[Button.inline("❌ Cancel", Buffer.from("cmdmgr:home"))]]
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:addaud:")) {
            const aud = ctx.data.slice("cmdmgr:addaud:".length) as HelpTargetAudience;
            const flow = getCommandFlow(ctx.userId);
            if (!flow?.draft?.commandKey) return;
            flow.draft.targetAudience = aud;
            flow.draft.categoryId = flow.draft.categoryId || "general";

            const aliasPreview =
                flow.draft.aliases && flow.draft.aliases.length > 0
                    ? flow.draft.aliases.map((a) => `\`${a}\``).join(", ")
                    : "_None_";

            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `📋 **Preview New Command Documentation**\n\n• **Key:** \`${flow.draft.commandKey}\`\n• **Name:** ${flow.draft.commandName}\n• **Category:** \`${flow.draft.categoryId}\`\n• **Audience:** \`${aud}\`\n• **Syntax:** \`${flow.draft.syntax}\`\n• **Aliases:** ${aliasPreview}\n• **Description:** ${flow.draft.shortDescription}\n\nSave as Draft or Publish immediately?`,
                [
                    [Button.inline(`📂 Select Category (${flow.draft.categoryId})`, Buffer.from("cmdmgr:addcatpick"))],
                    [
                        Button.inline("📝 Save as Draft", Buffer.from("cmdmgr:addsave:DRAFT")),
                        Button.inline("🚀 Publish Now", Buffer.from("cmdmgr:addsave:PUBLISHED"))
                    ],
                    [Button.inline("❌ Cancel", Buffer.from("cmdmgr:home"))]
                ]
            );
            return;
        }

        if (ctx.data === "cmdmgr:addcatpick") {
            const flow = getCommandFlow(ctx.userId);
            if (!flow?.draft?.commandKey) return;
            flow.mode = "ADD_CATEGORY";

            await CategoryService.ensureDefaultGeneralCategory(ctx.userId);
            const categories = await CategoryService.listCategories({ includeDrafts: true });

            const catButtons: ReturnType<typeof Button.inline>[][] = [];
            for (let i = 0; i < Math.min(categories.length, 12); i += 2) {
                const row = [
                    Button.inline(
                        `${categories[i].icon || "🗂️"} ${categories[i].name}`,
                        Buffer.from(`cmdmgr:addcat:${categories[i].categoryId}`)
                    )
                ];
                if (categories[i + 1]) {
                    row.push(
                        Button.inline(
                            `${categories[i + 1].icon || "🗂️"} ${categories[i + 1].name}`,
                            Buffer.from(`cmdmgr:addcat:${categories[i + 1].categoryId}`)
                        )
                    );
                }
                catButtons.push(row);
            }
            if (catButtons.length === 0) {
                catButtons.push([Button.inline("📁 General Commands", Buffer.from("cmdmgr:addcat:general"))]);
            }
            catButtons.push([
                Button.inline("⬅️ Back to Preview", Buffer.from(`cmdmgr:addaud:${flow.draft.targetAudience || "both"}`)),
                Button.inline("❌ Cancel", Buffer.from("cmdmgr:home"))
            ]);

            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `📂 **Select Category** for \`${flow.draft.commandKey}\`:\n\nChoose which Help Center category this command belongs to:`,
                catButtons
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:addcat:")) {
            const categoryId = ctx.data.slice("cmdmgr:addcat:".length).trim() || "general";
            const flow = getCommandFlow(ctx.userId);
            if (!flow?.draft?.commandKey) return;
            flow.draft.categoryId = categoryId;

            const aliasPreview =
                flow.draft.aliases && flow.draft.aliases.length > 0
                    ? flow.draft.aliases.map((a) => `\`${a}\``).join(", ")
                    : "_None_";

            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `📋 **Preview New Command Documentation**\n\n• **Key:** \`${flow.draft.commandKey}\`\n• **Name:** ${flow.draft.commandName}\n• **Category:** \`${categoryId}\`\n• **Audience:** \`${flow.draft.targetAudience || "both"}\`\n• **Syntax:** \`${flow.draft.syntax}\`\n• **Aliases:** ${aliasPreview}\n• **Description:** ${flow.draft.shortDescription}\n\nSave as Draft or Publish immediately?`,
                [
                    [Button.inline(`📂 Select Category (${categoryId})`, Buffer.from("cmdmgr:addcatpick"))],
                    [
                        Button.inline("📝 Save as Draft", Buffer.from("cmdmgr:addsave:DRAFT")),
                        Button.inline("🚀 Publish Now", Buffer.from("cmdmgr:addsave:PUBLISHED"))
                    ],
                    [Button.inline("❌ Cancel", Buffer.from("cmdmgr:home"))]
                ]
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:addsave:")) {
            const status = ctx.data.slice("cmdmgr:addsave:".length) as "DRAFT" | "PUBLISHED";
            const flow = getCommandFlow(ctx.userId);
            if (!flow?.draft?.commandKey) return;
            commandFlows.delete(ctx.userId);

            try {
                const created = await CommandService.createCommand(
                    { userId: ctx.userId, name: ctx.firstName },
                    {
                        commandKey: flow.draft.commandKey!,
                        commandName: flow.draft.commandName!,
                        shortDescription: flow.draft.shortDescription!,
                        categoryId: flow.draft.categoryId || "general",
                        syntax: flow.draft.syntax!,
                        aliases: flow.draft.aliases,
                        targetAudience: flow.draft.targetAudience || "both",
                        status
                    }
                );
                const inspect = await buildCommandInspectView(created.commandKey);
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    `✅ **Command Saved (${status})!**\n\n${inspect.text}`,
                    inspect.buttons
                );
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                await editMenuMessage(ctx.event, ctx.bot, `❌ ${msg}`, [
                    [Button.inline("⬅️ Back", Buffer.from("cmdmgr:home"))]
                ]);
            }
            return;
        }

        if (ctx.data.startsWith("cmdmgr:browse:")) {
            const page = Number(ctx.data.split(":")[2] || "0") || 0;
            const res = await CommandService.searchCommands("", { page, pageSize: 6 });
            const buttons: ReturnType<typeof Button.inline>[][] = res.items.map((c) => [
                Button.inline(
                    `${c.status === "PUBLISHED" ? "🟢" : "📝"} ${c.commandName} (${c.commandKey})`,
                    Buffer.from(`cmdmgr:inspect:${c.commandKey}`)
                )
            ]);
            const nav: ReturnType<typeof Button.inline>[] = [];
            if (page > 0) nav.push(Button.inline("⬅️ Prev", Buffer.from(`cmdmgr:browse:${page - 1}`)));
            if ((page + 1) * 6 < res.total) {
                nav.push(Button.inline("Next ➡️", Buffer.from(`cmdmgr:browse:${page + 1}`)));
            }
            if (nav.length > 0) buttons.push(nav);
            buttons.push([
                Button.inline("🔎 Search", Buffer.from("cmdmgr:search:prompt")),
                Button.inline("⬅️ Back", Buffer.from("cmdmgr:home"))
            ]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `📚 **Registered Command Documentation (${res.total} total)**\n\nSelect a command to inspect or manage:`,
                buttons
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:archived:")) {
            const res = await CommandService.searchCommands("", {
                includeArchived: true,
                page: 0,
                pageSize: 20
            });
            const archived = res.items.filter((c) => c.status === "ARCHIVED");
            const buttons = archived.slice(0, 8).map((c) => [
                Button.inline(`♻️ Restore ${c.commandKey}`, Buffer.from(`cmdmgr:restore:${c.commandKey}`))
            ]);
            buttons.push([Button.inline("⬅️ Back", Buffer.from("cmdmgr:home"))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🗑 **Archived Commands (${archived.length})**\n\nSelect an archived command to restore:`,
                buttons
            );
            return;
        }

        if (ctx.data === "cmdmgr:search:prompt") {
            setCommandFlow({ userId: ctx.userId, mode: "SEARCH_QUERY" });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🔎 **Search Command Documentation**\n\nSend a command key, name, alias, syntax, or tag:`,
                [[Button.inline("❌ Cancel", Buffer.from("cmdmgr:home"))]]
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:inspect:")) {
            const key = ctx.data.slice("cmdmgr:inspect:".length);
            const view = await buildCommandInspectView(key);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("cmdmgr:editmenu:")) {
            const key = ctx.data.slice("cmdmgr:editmenu:".length);
            const view = buildEditFieldsMenu(key);
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("cmdmgr:editf:")) {
            const parts = ctx.data.split(":");
            const field = parts[2];
            const key = parts[3];
            if (!(await HelpPermissions.hasPermission(ctx.userId, "help.command.edit"))) {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event
                        .answer({ message: "⛔ Requires help.command.edit", alert: true })
                        .catch(() => {});
                }
                return;
            }
            setCommandFlow({
                userId: ctx.userId,
                mode: "EDIT_FIELD",
                targetCommandKey: key,
                editField: field
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✏️ Send the new value for **${field}** on \`${key}\` (or \`-\` to clear optional fields):`,
                [[Button.inline("❌ Cancel", Buffer.from(`cmdmgr:inspect:${key}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:variant:")) {
            const key = ctx.data.slice("cmdmgr:variant:".length);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🧩 **Add Platform Variant for \`${key}\`**\n\nSelect target platform:`,
                [
                    [
                        Button.inline("🤖 Bot Variant", Buffer.from(`cmdmgr:varplat:bot:${key}`)),
                        Button.inline("👤 Userbot Variant", Buffer.from(`cmdmgr:varplat:userbot:${key}`))
                    ],
                    [Button.inline("⬅️ Back", Buffer.from(`cmdmgr:inspect:${key}`))]
                ]
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:varplat:")) {
            const parts = ctx.data.split(":");
            const platform = parts[2] as "bot" | "userbot";
            const key = parts[3];
            setCommandFlow({
                userId: ctx.userId,
                mode: "VARIANT_INPUT",
                targetCommandKey: key,
                variantPlatform: platform
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🧩 **Configure ${platform.toUpperCase()} Variant for \`${key}\`**\n\nSend:\n\`syntax | alias1, alias2 | usage instructions | permission note\``,
                [[Button.inline("❌ Cancel", Buffer.from(`cmdmgr:inspect:${key}`))]]
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:vis:")) {
            const key = ctx.data.slice("cmdmgr:vis:".length);
            const cmd = await CommandService.getCommand(key);
            if (!cmd) return;
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `👁 **Show / Hide \`${key}\` in Help Center**\n\nToggle visibility independently per platform (runtime execution is unaffected):`,
                [
                    [
                        Button.inline(
                            `🤖 Bot: ${cmd.visibility.bot ? "Visible ✅" : "Hidden ❌"}`,
                            Buffer.from(`cmdmgr:vistog:bot:${key}`)
                        ),
                        Button.inline(
                            `👤 Userbot: ${cmd.visibility.userbot ? "Visible ✅" : "Hidden ❌"}`,
                            Buffer.from(`cmdmgr:vistog:userbot:${key}`)
                        )
                    ],
                    [
                        Button.inline(
                            `🌐 Website: ${cmd.visibility.web ? "Visible ✅" : "Hidden ❌"}`,
                            Buffer.from(`cmdmgr:vistog:web:${key}`)
                        )
                    ],
                    [Button.inline("⬅️ Back to Command", Buffer.from(`cmdmgr:inspect:${key}`))]
                ]
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:vistog:")) {
            const parts = ctx.data.split(":");
            const plat = parts[2] as "bot" | "userbot" | "web";
            const key = parts[3];
            const cmd = await CommandService.getCommand(key);
            if (cmd) {
                await CommandService.setCommandVisibility(
                    { userId: ctx.userId, name: ctx.firstName },
                    key,
                    {
                        ...cmd.visibility,
                        [plat]: !cmd.visibility[plat]
                    }
                );
            }
            const updated = await CommandService.getCommand(key);
            if (updated) {
                await editMenuMessage(
                    ctx.event,
                    ctx.bot,
                    `👁 **Show / Hide \`${key}\` in Help Center**\n\nUpdated visibility settings:`,
                    [
                        [
                            Button.inline(
                                `🤖 Bot: ${updated.visibility.bot ? "Visible ✅" : "Hidden ❌"}`,
                                Buffer.from(`cmdmgr:vistog:bot:${key}`)
                            ),
                            Button.inline(
                                `👤 Userbot: ${updated.visibility.userbot ? "Visible ✅" : "Hidden ❌"}`,
                                Buffer.from(`cmdmgr:vistog:userbot:${key}`)
                            )
                        ],
                        [
                            Button.inline(
                                `🌐 Website: ${updated.visibility.web ? "Visible ✅" : "Hidden ❌"}`,
                                Buffer.from(`cmdmgr:vistog:web:${key}`)
                            )
                        ],
                        [Button.inline("⬅️ Back to Command", Buffer.from(`cmdmgr:inspect:${key}`))]
                    ]
                );
            }
            return;
        }

        if (ctx.data.startsWith("cmdmgr:move:")) {
            const key = ctx.data.slice("cmdmgr:move:".length);
            const categories = await CategoryService.listCategories({ includeDrafts: true });
            const buttons = categories.slice(0, 8).map((c) => [
                Button.inline(
                    `${c.icon} Move to ${c.name} (${c.categoryId})`,
                    Buffer.from(`cmdmgr:moveto:${key}:${c.categoryId}`)
                )
            ]);
            buttons.push([Button.inline("⬅️ Back", Buffer.from(`cmdmgr:inspect:${key}`))]);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `📂 **Move Command \`${key}\`**\n\nSelect the target documentation category:`,
                buttons
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:moveto:")) {
            const parts = ctx.data.split(":");
            const key = parts[2];
            const catId = parts[3];
            await CommandService.moveCommand(
                { userId: ctx.userId, name: ctx.firstName },
                key,
                { categoryId: catId }
            );
            const inspect = await buildCommandInspectView(key);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✅ Moved \`${key}\` to category \`${catId}\`.\n\n${inspect.text}`,
                inspect.buttons
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:status:")) {
            const parts = ctx.data.split(":");
            const key = parts[2];
            const nextStatus = parts[3] as "DRAFT" | "PUBLISHED";
            await CommandService.updateCommand(
                { userId: ctx.userId, name: ctx.firstName },
                key,
                { status: nextStatus }
            );
            const inspect = await buildCommandInspectView(key);
            await editMenuMessage(ctx.event, ctx.bot, inspect.text, inspect.buttons);
            return;
        }

        if (ctx.data.startsWith("cmdmgr:delconfirm:")) {
            const key = ctx.data.slice("cmdmgr:delconfirm:".length);
            const refs = await CommandService.checkCommandReferences(key);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🗑 **Confirm Soft-Delete (Archive) for \`${key}\`**\n\n• **Referencing Guides:** \`${refs.guides.length}\`\n• **Referencing Tutorials:** \`${refs.tutorials.length}\`\n• **Revision History:** Preserved (can be restored later)\n• **Runtime Command:** Unaffected\n\nProceed with archiving?`,
                [
                    [Button.inline("✅ Confirm Archive", Buffer.from(`cmdmgr:delrun:${key}`))],
                    [Button.inline("❌ Cancel", Buffer.from(`cmdmgr:inspect:${key}`))]
                ]
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:delrun:")) {
            const key = ctx.data.slice("cmdmgr:delrun:".length);
            await CommandService.softDeleteCommand(
                { userId: ctx.userId, name: ctx.firstName },
                key
            );
            const view = buildCommandManagerMenuView();
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `✅ Command \`${key}\` archived safely (revision preserved).\n\n${view.text}`,
                view.buttons
            );
            return;
        }

        if (ctx.data.startsWith("cmdmgr:restore:")) {
            const key = ctx.data.slice("cmdmgr:restore:".length);
            await CommandService.restoreCommand(
                { userId: ctx.userId, name: ctx.firstName },
                key,
                "DRAFT"
            );
            const inspect = await buildCommandInspectView(key);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `♻️ **Command \`${key}\` Restored as Draft!**\n\n${inspect.text}`,
                inspect.buttons
            );
        }
    });
}
