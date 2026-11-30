import { TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { MongoStore } from "../../data/mongo/client";
import { BotEvents } from "../../telegram/bot/events";
import { ButtonRouter } from "../../telegram/router/buttons";
import { BotMessageContext } from "../../telegram/types";
import { UserAccounts } from "../../telegram/user/accounts";
import { editMenuMessage, isUserSessionConnected } from "../menus/screens";

export interface DmuiState {
    userId: string;
    messageId: number;
    chatId: string;
    currentView: string;
    viewHistory: string[];
    awaitingInput?: { field: string };
    updatedAt: Date;
}

const activeDmuiSessions = new Map<string, DmuiState>();

export function isAuthorizedOperator(userId: string): boolean {
    const role = UserAccounts.resolveRole(userId);
    if (role === "OWNER") return true;
    return isUserSessionConnected(userId);
}

function buildNavRow(canGoBack: boolean = true): ReturnType<typeof Button.inline>[] {
    const row: ReturnType<typeof Button.inline>[] = [];
    if (canGoBack) row.push(Button.inline("◀️ Back", Buffer.from("dmui:back")));
    row.push(Button.inline("🏠 Main Menu", Buffer.from("dmui:view:home")));
    row.push(Button.inline("❌ Close", Buffer.from("dmui:close")));
    return row;
}

export function renderDmuiView(
    view: string,
    userId: string,
    data?: Record<string, string>
): { text: string; buttons: ReturnType<typeof Button.inline>[][] } {
    const isConnected = isUserSessionConnected(userId);

    switch (view) {
        case "home":
            return {
                text: [
                    `╭━⟮ ✦ 𝐒𝐀𝐌𝐎𝐒𝐀 𝐃𝐌𝐔𝐈 𝐂𝐎𝐍𝐓𝐑𝐎𝐋 ✦ ⟯`,
                    `│`,
                    `│ 👤 Operator: \`${userId}\``,
                    `│ ⚡ Core Engine: ${isConnected ? "🟢 ONLINE" : "🔴 OFFLINE"}`,
                    `│ 🛡️ Security: Enforced State Machine`,
                    `│`,
                    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━✪`,
                    ``,
                    `Select a subsystem to configure or monitor in real-time:`
                ].join("\n"),
                buttons: [
                    [
                        Button.inline("⚙️ Engine Controls", Buffer.from("dmui:view:engine")),
                        Button.inline("🧠 AI Assistant", Buffer.from("dmui:view:assistant"))
                    ],
                    [
                        Button.inline("📊 System Telemetry", Buffer.from("dmui:view:telemetry")),
                        Button.inline("🔐 Security & Vault", Buffer.from("dmui:view:vault"))
                    ],
                    [
                        Button.inline("🔄 Refresh Dashboard", Buffer.from("dmui:view:home")),
                        Button.inline("❌ Exit Control Panel", Buffer.from("dmui:close"))
                    ]
                ]
            };

        case "engine":
            return {
                text: [
                    `⚙️ **Subsystem: Engine Controls**`,
                    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                    `Manage runtime execution, presence heartbeats, and MTProto connections.`,
                    ``,
                    `• **Session Status:** ${isConnected ? "🟢 Connected" : "🔴 Disconnected"}`
                ].join("\n"),
                buttons: [
                    [
                        Button.inline("🔄 Reconnect Account", Buffer.from("session_restart")),
                        Button.inline("🛑 Disconnect Account", Buffer.from("session_terminate"))
                    ],
                    buildNavRow(true)
                ]
            };
        case "assistant":
            return {
                text: [
                    `🧠 **Subsystem: AI Assistant Configuration**`,
                    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                    `Configure custom persona rules, automated triggers, and isolated memory.`,
                    ``,
                    `Select an action to modify your assistant's behavior:`
                ].join("\n"),
                buttons: [
                    [
                        Button.inline("📝 Set Custom Persona", Buffer.from("dmui:input:persona")),
                        Button.inline("🧹 Wipe Assistant Memory", Buffer.from("dmui:action:clear_memory"))
                    ],
                    buildNavRow(true)
                ]
            };

        case "telemetry": {
            const uptime = Math.floor(process.uptime());
            const memoryUsage = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);
            const activePool = UserAccounts.getActiveUserIds().length;
            return {
                text: [
                    `📊 **Subsystem: System Telemetry**`,
                    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                    `• **Process Uptime:** \`${uptime}s\``,
                    `• **Heap Consumption:** \`${memoryUsage} MB\``,
                    `• **Active Pool Connections:** \`${activePool}\``,
                    `• **Task Lease Engine:** Active`,
                    `• **Timestamp:** \`${new Date().toISOString()}\``
                ].join("\n"),
                buttons: [
                    [Button.inline("🔄 Refresh Stats", Buffer.from("dmui:view:telemetry"))],
                    buildNavRow(true)
                ]
            };
        }

        case "vault":
            return {
                text: [
                    `🔐 **Subsystem: Secure Vault**`,
                    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                    `AES-256-GCM encrypted key-value storage isolated to your account ID.`,
                    ``,
                    `Use the options below to interact with your secure notes:`
                ].join("\n"),
                buttons: [
                    [Button.inline("📋 List Vault Entries", Buffer.from("dmui:action:list_vault"))],
                    buildNavRow(true)
                ]
            };

        case "awaiting_input": {
            const field = data?.field || "value";
            return {
                text: [
                    `✍️ **Input Required**`,
                    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                    `Please send the new value for **${field}** as a message in this chat.`,
                    ``,
                    `_Other bot commands are locked until this input is received or cancelled._`
                ].join("\n"),
                buttons: [[Button.inline("❌ Cancel Input", Buffer.from("dmui:cancel_input"))]]
            };
        }

        default:
            return renderDmuiView("home", userId);
    }
}
export async function initializeDmui(botClient: TelegramClient, userId: string, replyTarget: any, replyToMsgId?: number): Promise<void> {
    if (!isAuthorizedOperator(userId)) {
        await botClient.sendMessage(replyTarget, {
            message: "⛔ **Access Denied:** Connect your session first to open `/dmui`.",
            replyTo: replyToMsgId
        }).catch(() => {});
        return;
    }

    const { text, buttons } = renderDmuiView("home", userId);
    const sent: any = await botClient.sendMessage(replyTarget, { message: text, buttons }).catch(() => null);
    if (sent?.id) {
        activeDmuiSessions.set(userId, {
            userId,
            messageId: Number(sent.id),
            chatId: String(userId),
            currentView: "home",
            viewHistory: [],
            updatedAt: new Date()
        });
    }
}

async function handleDmuiInput(ctx: BotMessageContext): Promise<boolean> {
    const session = activeDmuiSessions.get(ctx.senderId);
    if (!session || !session.awaitingInput) return false;

    const input = ctx.rawText;
    if (input.toLowerCase() === "/cancel") {
        session.awaitingInput = undefined;
        const { text, buttons } = renderDmuiView(session.currentView, ctx.senderId);
        await ctx.bot.editMessage(session.chatId, { message: session.messageId, text, buttons }).catch(() => {});
        if (typeof ctx.message?.delete === "function") await ctx.message.delete({ revoke: true }).catch(() => {});
        return true;
    }

    const field = session.awaitingInput.field;
    if (field === "persona") {
        await MongoStore.collections.vault.db.collection("sessions").updateOne(
            { userId: ctx.senderId },
            { $set: { customPersona: input, lastStateChange: new Date() } }
        ).catch(() => {});
    }

    session.awaitingInput = undefined;
    const { text, buttons } = renderDmuiView(session.currentView, ctx.senderId);
    await ctx.bot.editMessage(session.chatId, {
        message: session.messageId,
        text: `✅ **Updated ${field} successfully.**\n\n${text}`,
        buttons
    }).catch(() => {});
    if (typeof ctx.message?.delete === "function") await ctx.message.delete({ revoke: true }).catch(() => {});
    return true;
}

export function registerDmuiHandlers(): void {
    BotEvents.registerInterceptor(handleDmuiInput);

    BotEvents.registerDmCommand("dmui", async (ctx) => {
        await initializeDmui(ctx.bot, ctx.senderId, ctx.replyTarget, ctx.message?.id);
    });

    ButtonRouter.registerExact("open_dmui", async (ctx) => {
        await initializeDmui(ctx.bot, ctx.userId, ctx.event?.peerId || ctx.userId);
    });

    ButtonRouter.registerPrefix("dmui:", async (ctx) => {
        const rawData = Buffer.isBuffer(ctx.event?.data)
            ? ctx.event.data.toString("utf-8")
            : String(ctx.event?.data || ctx.event?.query?.data || "");

        if (!isAuthorizedOperator(ctx.userId)) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "Unauthorized action.", alert: true }).catch(() => {});
            }
            return;
        }

        let session = activeDmuiSessions.get(ctx.userId);
        if (!session) {
            session = {
                userId: ctx.userId,
                messageId: Number(ctx.event?.messageId || ctx.event?.id || 0),
                chatId: ctx.userId,
                currentView: "home",
                viewHistory: [],
                updatedAt: new Date()
            };
            activeDmuiSessions.set(ctx.userId, session);
        }

        const [, action, target] = rawData.split(":");
        if (action === "close") {
            activeDmuiSessions.delete(ctx.userId);
            await editMenuMessage(ctx.event, ctx.bot, "🔒 **DMUI Control Panel closed.** Send `/dmui` to reopen.", []);
            return;
        }
        if (action === "back") {
            const prev = session.viewHistory.pop() || "home";
            session.currentView = prev;
            session.awaitingInput = undefined;
            const { text, buttons } = renderDmuiView(prev, ctx.userId);
            await editMenuMessage(ctx.event, ctx.bot, text, buttons);
            return;
        }
        if (action === "cancel_input") {
            session.awaitingInput = undefined;
            const { text, buttons } = renderDmuiView(session.currentView || "home", ctx.userId);
            await editMenuMessage(ctx.event, ctx.bot, text, buttons);
            return;
        }
        if (action === "view" && target) {
            if (session.currentView !== target) {
                session.viewHistory.push(session.currentView);
                session.currentView = target;
            }
            session.awaitingInput = undefined;
            const { text, buttons } = renderDmuiView(target, ctx.userId);
            await editMenuMessage(ctx.event, ctx.bot, text, buttons);
            return;
        }
        if (action === "input" && target) {
            session.awaitingInput = { field: target };
            const { text, buttons } = renderDmuiView("awaiting_input", ctx.userId, { field: target });
            await editMenuMessage(ctx.event, ctx.bot, text, buttons);
            return;
        }
        if (action === "action") {
            if (target === "clear_memory") {
                await MongoStore.collections.vault.db.collection("user_memories").deleteMany({ userId: ctx.userId }).catch(() => {});
                if (typeof ctx.event?.answer === "function") await ctx.event.answer({ message: "Memory wiped.", alert: false }).catch(() => {});
            } else if (target === "list_vault") {
                const count = await MongoStore.collections.vault.db.collection("vault").countDocuments({ userId: ctx.userId }).catch(() => 0);
                if (typeof ctx.event?.answer === "function") await ctx.event.answer({ message: `Vault contains ${count} items.`, alert: true }).catch(() => {});
            }
        }
    });
}
