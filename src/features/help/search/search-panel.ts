import { Button } from "telegram/tl/custom/button";
import { BotEvents } from "../../../telegram/bot/events";
import { DmFlowCoordinator } from "../../../telegram/bot/flow-coordinator";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { BotMessageContext } from "../../../telegram/types";
import { editMenuMessage } from "../../menus/screens";
import { HelpPlatform } from "../shared/types";
import { canAccessDocumentationManager } from "../permissions/help-permissions";
import { SearchService } from "./search-service";

interface PanelSearchFlow {
    userId: string;
    platform: HelpPlatform;
    expiresAt: number;
}

const panelSearchFlows = new Map<string, PanelSearchFlow>();

export async function buildSearchDiscoveryPanelView(): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const diag = await SearchService.getSearchIndexDiagnostics();
    const text = [
        `7️⃣ **Search & Discovery Diagnostics**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Active Cache Version:** \`v${diag.cacheVersion}\``,
        `• **Indexed Published Commands:** \`${diag.publishedCommands}\``,
        `• **Indexed Published Guides:** \`${diag.publishedGuides}\``,
        `• **Indexed Published Categories:** \`${diag.publishedCategories}\``,
        `• **Indexed Published Tutorials:** \`${diag.publishedTutorials}\``,
        ``,
        `Test live public search visibility across Bot, Userbot, or Website:`
    ].join("\n");

    const buttons = [
        [
            Button.inline("🔎 Test Bot Search", Buffer.from("searchmgr:test:bot")),
            Button.inline("🔎 Test Userbot Search", Buffer.from("searchmgr:test:userbot"))
        ],
        [Button.inline("🔎 Test Website Search", Buffer.from("searchmgr:test:web"))],
        [
            Button.inline("⬅️ Back to Menu", Buffer.from("docmgr:menu")),
            Button.inline("❌ Cancel", Buffer.from("panel:close"))
        ]
    ];

    return { text, buttons };
}

export async function handleAdminSearchTestInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) return false;
    const flow = panelSearchFlows.get(ctx.senderId);
    if (!flow) return false;
    if (Date.now() > flow.expiresAt) {
        panelSearchFlows.delete(ctx.senderId);
        return false;
    }

    panelSearchFlows.delete(ctx.senderId);
    const raw = ctx.rawText.trim();
    if (raw.toLowerCase() === "/cancel") {
        await ctx.bot.sendMessage(ctx.replyTarget, { message: "❌ Search test cancelled." });
        return true;
    }

    const res = await SearchService.search({
        query: raw,
        platform: flow.platform,
        languageCode: "en",
        actorRole: "USER",
        actorId: ctx.senderId
    });

    const lines = [
        `🔎 **Search Test (${flow.platform.toUpperCase()}) for \`${raw}\`**`,
        `• **Public Commands Matched:** \`${res.totalCommands}\``,
        `• **Public Guides Matched:** \`${res.totalGuides}\``,
        ``,
        ...res.commands.map((c) => `• \`${c.syntax}\` — **${c.commandName}**: ${c.shortDescription}`)
    ];

    await ctx.bot.sendMessage(ctx.replyTarget, {
        message: lines.join("\n"),
        buttons: [[Button.inline("⬅️ Back to Search & Discovery", Buffer.from("searchmgr:home"))]]
    });
    return true;
}

export function registerSearchPanelHandlers(): void {
    DmFlowCoordinator.register("search_panel", (uid) => {
        if (uid) panelSearchFlows.delete(uid);
        else panelSearchFlows.clear();
    });
    BotEvents.registerInterceptor(handleAdminSearchTestInput);

    ButtonRouter.registerPrefix("searchmgr:", async (ctx) => {
        if (!(await canAccessDocumentationManager(ctx.userId))) { if (typeof ctx.event?.answer === "function") await ctx.event.answer({ message: "⛔ Documentation access required.", alert: true }).catch(() => {}); return; }
        if (ctx.data === "searchmgr:home") {
            panelSearchFlows.delete(ctx.userId);
            const view = await buildSearchDiscoveryPanelView();
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        if (ctx.data.startsWith("searchmgr:test:")) {
            const plat = ctx.data.slice("searchmgr:test:".length) as HelpPlatform;
            panelSearchFlows.set(ctx.userId, {
                userId: ctx.userId,
                platform: plat,
                expiresAt: Date.now() + 5 * 60 * 1000
            });
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🔎 Send a test search keyword to simulate public **${plat.toUpperCase()}** user search:`,
                [[Button.inline("❌ Cancel", Buffer.from("searchmgr:home"))]]
            );
        }
    });
}
