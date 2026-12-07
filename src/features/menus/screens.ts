import { Api, TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { ButtonRouter } from "../../telegram/router/buttons";
import { BotEvents } from "../../telegram/bot/events";
import { UserAccounts } from "../../telegram/user/accounts";
import { buildBotHelpLandingScreen } from "../help/adapters/bot/bot-help-adapter";
import { HelpStorageUnavailableError } from "../help/shared/collections";

export interface DashboardParams {
    userId: string;
    firstName: string;
    username?: string;
}

export interface ScreenOutput {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}

export function isUserSessionConnected(userId: string): boolean {
    return UserAccounts.isUserConnected(userId);
}

export async function editMenuMessage(
    event: any,
    client: TelegramClient,
    text: string,
    buttons: ReturnType<typeof Button.inline>[][],
    formattingEntities?: Api.TypeMessageEntity[]
): Promise<void> {
    const extra = formattingEntities && formattingEntities.length > 0 ? { formattingEntities } : {};
    try {
        if (typeof event?.edit === "function") {
            await event.edit({ text, message: text, buttons, ...extra });
            return;
        }
    } catch {}

    try {
        const chatId = event?.chatId || event?.peerId || event?.senderId;
        const msgId = event?.messageId || event?.id || event?.query?.msgId;
        if (chatId && msgId) {
            await client.editMessage(chatId, { message: msgId, text, buttons, ...extra });
        }
    } catch {}
}

export function buildMainDashboard(params: DashboardParams): ScreenOutput {
    const { userId, firstName, username } = params;
    const isConnected = isUserSessionConnected(userId);

    const displayName = (firstName || "User").trim();
    const displayUsername = username ? `@${username.replace(/^@/, "")}` : "None";
    const displayStatus = isConnected ? "🟢 Connected" : "🔴 Disconnected";

    const text = [
        `╭━⟮ ✦ 𝐒𝐀𝐌𝐎𝐒𝐀 𝐀𝐒𝐒𝐈𝐒𝐓𝐀𝐍𝐓 🥟 ✦ ⟯`,
        `│`,
        `│ 👤 Name: ${displayName}`,
        `│ 🆔 ID: ${userId}`,
        `│ 🌐 Username: ${displayUsername}`,
        `│ ⚡ Status: ${displayStatus}`,
        `│`,
        `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━✪`,
        ``,
        `Select an option below to manage your Samosa session:`
    ].join("\n");

    const buttons = [
        [
            Button.inline(
                isConnected ? "🟢 Manage Session" : "⚡ Connect",
                Buffer.from(isConnected ? "menu_manage" : "menu_connect")
            )
        ],
        [Button.inline("📖 Help & Guide", Buffer.from("menu_help"))],
        [
            Button.inline("💎 Invite & Earn", Buffer.from("menu_invite")),
            Button.inline("👤 Profile", Buffer.from("menu_profile"))
        ],
        [
            Button.inline("⚙️ Settings", Buffer.from("menu_settings")),
            Button.inline("🌐 More", Buffer.from("menu_more"))
        ],
        [
            Button.inline("⚠️ Report", Buffer.from("prompt_report")),
            Button.inline("💡 Feedback", Buffer.from("prompt_feedback"))
        ]
    ];

    return { text, buttons };
}

export function buildHelpMenu(): ScreenOutput {
    const text = [
        `📖 **Samosa Assistant — User Manual & Command Guide**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Samosa equips your Telegram account with modular automation, vault storage, and AI tools.`,
        ``,
        `⚡ **Core Commands (Run in any chat):**`,
        `• \`.ping\` / \`.speed\` — Latency diagnostics and p50/p95/p99 stats`,
        `• \`.assist <on|off>\` — Toggle autonomous AI assistant`,
        `• \`.clone\` / \`.return\` — Copy or restore profile bio and photos`,
        `• \`.save <name>\` / \`.get <name>\` — Store or retrieve vault notes/media (\`.s <name>\` alias)`,
        `• \`.sticker\` — Convert replied photo to sticker (\`.s\` alias)`,
        `• \`.set\` / \`.tasks\` — Schedule and manage background messages`,
        ``,
        `💡 _Tap below to return to the dashboard._`
    ].join("\n");

    return {
        text,
        buttons: [
            [Button.inline("📚 Open Samosa Help Center", Buffer.from("helpcenter:home"))],
            [Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]
        ]
    };
}

export function buildInviteMenu(userId: string, botUsername: string): ScreenOutput {
    const cleanBot = botUsername.replace(/^@/, "");
    const refLink = `https://t.me/${cleanBot}?start=ref_${userId}`;
    const text = [
        `💎 **Samosa Referral & Invite Matrix**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `Share Samosa with friends to invite them to the platform.`,
        ``,
        `🔗 **Your Unique Referral Link:**`,
        `\`${refLink}\``,
        ``,
        `🎁 **Reward:** 1 Priority Credit per verified user who connects a session.`
    ].join("\n");

    return {
        text,
        buttons: [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
    };
}

export function buildProfileMenu(userId: string, firstName: string, username?: string): ScreenOutput {
    const isConnected = isUserSessionConnected(userId);
    const text = [
        `👤 **Samosa Operator Profile**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Name:** ${firstName}`,
        `• **User ID:** \`${userId}\``,
        `• **Username:** ${username ? `@${username}` : "None"}`,
        `• **Session State:** ${isConnected ? "🟢 Connected" : "🔴 Disconnected"}`,
        `• **Encryption Protocol:** AES-256-GCM`
    ].join("\n");

    return {
        text,
        buttons: [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
    };
}

export function buildSettingsMenu(userId: string): ScreenOutput {
    const isConnected = isUserSessionConnected(userId);
    const text = [
        `⚙️ **Samosa Engine Settings**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Status:** ${isConnected ? "🟢 Engine Armed" : "⚪ Standby"}`,
        `• **Auto-Assist:** Configurable via \`.assist\` commands`,
        `• **Security:** AES-256-GCM credential encryption active`,
        `• **Sticker Cooldown:** 120s duplicate protection`,
        ``,
        `_Settings can be updated dynamically via userbot commands._`
    ].join("\n");

    return {
        text,
        buttons: [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
    };
}

export function buildMoreMenu(botUsername: string): ScreenOutput {
    const cleanBot = botUsername.replace(/^@/, "");
    const text = [
        `🌐 **Samosa Platform Information**`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `• **Product:** Samosa Modular Assistant`,
        `• **Architecture:** Event-driven TypeScript + GramJS`,
        `• **Official Bot:** @${cleanBot}`
    ].join("\n");

    return {
        text,
        buttons: [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
    };
}

export function registerMenuHandlers(): void {
    ButtonRouter.registerExact("menu_help", async (ctx) => {
        try {
            const s = typeof ctx.event?.getSender === "function" ? await ctx.event.getSender().catch(() => null) : null;
            const detectedTelegramLang = typeof s?.langCode === "string" ? s.langCode : typeof s?.lang_code === "string" ? s.lang_code : undefined;
            const { text, buttons } = await buildBotHelpLandingScreen({ userId: ctx.userId, detectedTelegramLang });
            await editMenuMessage(ctx.event, ctx.bot, text, buttons);
        } catch (err: unknown) {
            if (err instanceof HelpStorageUnavailableError) {
                await editMenuMessage(ctx.event, ctx.bot, "⚠️ **Help Center Temporarily Unavailable**\nThe documentation database is currently offline. Please try again in a moment.", [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]);
                return;
            }
            throw err;
        }
    });

    ButtonRouter.registerExact("menu_invite", async (ctx) => {
        const { text, buttons } = buildInviteMenu(ctx.userId, ctx.botUsername);
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });

    ButtonRouter.registerExact("menu_profile", async (ctx) => {
        const { text, buttons } = buildProfileMenu(ctx.userId, ctx.firstName, ctx.username);
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });

    ButtonRouter.registerExact("menu_settings", async (ctx) => {
        const { text, buttons } = buildSettingsMenu(ctx.userId);
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });

    ButtonRouter.registerExact("menu_more", async (ctx) => {
        const { text, buttons } = buildMoreMenu(ctx.botUsername);
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });
}
