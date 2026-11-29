import { Button } from "telegram/tl/custom/button";
import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { ButtonRouter } from "../../telegram/router/buttons";
import { UserAccounts } from "../../telegram/user/accounts";
import { buildMainDashboard, editMenuMessage, isUserSessionConnected } from "../menus/screens";
import { clearLoginState } from "./flow";

async function findStoredSession(userId: string): Promise<{ sessionString: string; lastConnectedAt?: Date } | null> {
    if (PostgresStore.isPrimaryReady()) {
        const res = await PostgresStore.query<{ encrypted_session: string; last_connected_at: Date | null }>(
            `SELECT encrypted_session, last_connected_at FROM sessions WHERE user_id = $1`,
            [userId]
        ).catch(() => null);
        const row = res?.rows[0];
        if (row?.encrypted_session) {
            return { sessionString: row.encrypted_session, lastConnectedAt: row.last_connected_at || undefined };
        }
    }
    try {
        const doc = await MongoStore.collections.vault.db.collection("sessions").findOne({ userId });
        if (doc?.sessionString) {
            return {
                sessionString: String(doc.sessionString),
                lastConnectedAt: doc.lastConnectedAt ? new Date(doc.lastConnectedAt) : undefined
            };
        }
    } catch {}
    return null;
}

export function registerSessionManageHandlers(): void {
    ButtonRouter.registerExact("menu_home", async (ctx) => {
        clearLoginState(ctx.userId);
        const { text, buttons } = buildMainDashboard({ userId: ctx.userId, firstName: ctx.firstName, username: ctx.username });
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });

    ButtonRouter.registerExact("menu_manage", async (ctx) => {
        const isConnected = isUserSessionConnected(ctx.userId);
        const record = await findStoredSession(ctx.userId);
        const text = [
            `🟢 **Active Session Dashboard**`,
            `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
            `• **Operator:** ${ctx.firstName}`,
            `• **User ID:** \`${ctx.userId}\``,
            `• **Status:** ${isConnected ? "🟢 Connected & Active" : "🔴 Disconnected / Idle"}`,
            `• **Last Connect:** ${record?.lastConnectedAt ? record.lastConnectedAt.toLocaleString() : "Never"}`,
            `• **Security Envelope:** AES-256-GCM`,
            ``,
            `Choose an operation below:`
        ].join("\n");
        const buttons = [
            [
                Button.inline("🔄 Restart Session", Buffer.from("session_restart")),
                Button.inline("🛑 Disconnect Session", Buffer.from("session_terminate"))
            ],
            [Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]
        ];
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });
    ButtonRouter.registerExact("session_restart", async (ctx) => {
        await editMenuMessage(ctx.event, ctx.bot, `⏳ **Restarting Samosa session for \`${ctx.userId}\`...**`, []);
        const record = await findStoredSession(ctx.userId);
        if (!record) {
            await editMenuMessage(ctx.event, ctx.bot, `⚠️ **No stored session found to restart.**`,
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]);
            return;
        }
        const restarted = await UserAccounts.startSession({
            userId: ctx.userId, sessionString: record.sessionString,
            firstName: ctx.firstName, username: ctx.username
        });
        const resultMsg = restarted
            ? `✅ **Session successfully restarted and reconnected.**`
            : `❌ **Session failed to restart. Please reconnect your account.**`;
        const { buttons } = buildMainDashboard({ userId: ctx.userId, firstName: ctx.firstName, username: ctx.username });
        await editMenuMessage(ctx.event, ctx.bot, resultMsg, buttons);
    });

    ButtonRouter.registerExact("session_terminate", async (ctx) => {
        await UserAccounts.stopSession(ctx.userId);
        if (PostgresStore.isPrimaryReady()) {
            await PostgresStore.query(
                `UPDATE sessions SET status = 'DISCONNECTED', last_state_change = NOW() WHERE user_id = $1`,
                [ctx.userId]
            ).catch(() => {});
        }
        try {
            await MongoStore.collections.vault.db.collection("sessions").updateOne(
                { userId: ctx.userId },
                { $set: { status: "DISCONNECTED", lastStateChange: new Date() } }
            );
        } catch {}
        const text = `🛑 **Session disconnected.** Your Telegram client has been decoupled from Samosa.`;
        const { buttons } = buildMainDashboard({ userId: ctx.userId, firstName: ctx.firstName, username: ctx.username });
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });
}
