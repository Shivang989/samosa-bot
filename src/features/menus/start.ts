import { logger } from "../../core/logger";
import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { BotEvents } from "../../telegram/bot/events";
import { buildMainDashboard } from "./screens";

async function recordReferralAttribution(userId: string, referrerId: string): Promise<void> {
    if (!referrerId || referrerId === userId || !/^\d+$/.test(referrerId)) {
        return;
    }

    if (PostgresStore.isPrimaryReady()) {
        await PostgresStore.query(
            `INSERT INTO bot_users (user_id, referred_by)
             VALUES ($1, $2)
             ON CONFLICT (user_id) DO NOTHING`,
            [userId, referrerId]
        ).catch(() => {});
    }

    try {
        await MongoStore.collections.vault.db
            .collection("user_states")
            .updateOne(
                { userId },
                {
                    $setOnInsert: {
                        userId,
                        referredBy: referrerId,
                        referredAt: new Date()
                    }
                },
                { upsert: true }
            );
    } catch {}
}

export function registerStartHandlers(): void {
    BotEvents.registerGroupCommand("start", async (ctx) => {
        const name = (ctx.senderFirstName || "there").trim();
        await ctx.bot
            .sendMessage(ctx.replyTarget, {
                message: `Hello, ${name}\nStart a DM to use all the features.`,
                replyTo: ctx.message.id
            })
            .catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                logger.warn("menus_start", "group_start_failed", { message: msg });
            });
    });

    BotEvents.registerDmCommand("start", async (ctx, argText) => {
        if (argText.startsWith("ref_")) {
            const referrerId = argText.slice(4).trim();
            await recordReferralAttribution(ctx.senderId, referrerId);
        }

        const { text, buttons } = buildMainDashboard({
            userId: ctx.senderId,
            firstName: ctx.senderFirstName,
            username: ctx.senderUsername
        });

        await ctx.bot
            .sendMessage(ctx.replyTarget, {
                message: text,
                buttons
            })
            .catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                logger.error("menus_start", "private_start_failed", { message: msg });
            });
    });
}
