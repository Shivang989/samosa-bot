import { Button } from "telegram/tl/custom/button";
import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { BotEvents } from "../../telegram/bot/events";
import { ButtonRouter } from "../../telegram/router/buttons";
import { BotMessageContext } from "../../telegram/types";
import { buildMainDashboard, editMenuMessage } from "../menus/screens";

const supportStates: Map<string, "REPORT" | "FEEDBACK"> = new Map();

export function clearSupportState(userId: string): void {
    supportStates.delete(userId);
}

async function saveSupportTicket(
    ticketType: "REPORT" | "FEEDBACK", userId: string, username: string | undefined, content: string
): Promise<void> {
    if (PostgresStore.isPrimaryReady()) {
        await PostgresStore.query(
            `INSERT INTO support_tickets (ticket_type, user_id, username, content) VALUES ($1, $2, $3, $4)`,
            [ticketType, userId, username || null, content]
        ).catch(() => {});
    }
    try {
        await MongoStore.collections.vault.db.collection("bot_config").insertOne({
            type: ticketType === "REPORT" ? "USER_REPORT" : "USER_FEEDBACK",
            userId, username: username || null, content, createdAt: new Date()
        });
    } catch {}
}
async function handleSupportInput(ctx: BotMessageContext): Promise<boolean> {
    const mode = supportStates.get(ctx.senderId);
    if (!mode) return false;
    if (ctx.rawText.toLowerCase() === "/cancel") {
        clearSupportState(ctx.senderId);
        const { text, buttons } = buildMainDashboard({ userId: ctx.senderId, firstName: ctx.senderFirstName, username: ctx.senderUsername });
        await ctx.bot.sendMessage(ctx.replyTarget, { message: `Operation cancelled.\n\n${text}`, buttons });
        return true;
    }
    await saveSupportTicket(mode, ctx.senderId, ctx.senderUsername, ctx.rawText);
    clearSupportState(ctx.senderId);
    const confirmation = mode === "REPORT"
        ? `✅ **Report Received!** Thank you for helping improve Samosa.`
        : `💡 **Feedback Received!** Thank you for sharing your suggestion.`;
    const { buttons } = buildMainDashboard({ userId: ctx.senderId, firstName: ctx.senderFirstName, username: ctx.senderUsername });
    await ctx.bot.sendMessage(ctx.replyTarget, { message: confirmation, buttons });
    return true;
}

export function registerSupportHandlers(): void {
    BotEvents.registerInterceptor(handleSupportInput);
    ButtonRouter.registerExact("prompt_report", async (ctx) => {
        supportStates.set(ctx.userId, "REPORT");
        await editMenuMessage(ctx.event, ctx.bot,
            `⚠️ **Submit Bug Report**\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nSend a message describing the issue or command problem you encountered.\n\n_Reply with your report, or send \`/cancel\` to abort._`,
            [[Button.inline("❌ Cancel", Buffer.from("menu_home"))]]);
    });
    ButtonRouter.registerExact("prompt_feedback", async (ctx) => {
        supportStates.set(ctx.userId, "FEEDBACK");
        await editMenuMessage(ctx.event, ctx.bot,
            `💡 **Submit Feedback & Suggestions**\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nShare your idea or feature suggestion for Samosa.\n\n_Reply with your feedback, or send \`/cancel\` to abort._`,
            [[Button.inline("❌ Cancel", Buffer.from("menu_home"))]]);
    });
}
