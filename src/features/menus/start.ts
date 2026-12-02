import { logger } from "../../core/logger";
import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { BotEvents } from "../../telegram/bot/events";
import { BotMessageContext } from "../../telegram/types";
import { sendConfiguredDmStartResponse } from "../panel/dmui";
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

export async function handleGroupStart(ctx: BotMessageContext): Promise<void> {
    const name = (ctx.senderFirstName || "there").trim();
    await ctx.bot
        .sendMessage(ctx.replyTarget, {
            message: `Hello, ${name}\nStart a DM to use all the features.`,
            replyTo: ctx.message?.id
        })
        .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            logger.warn("menus_start", "group_start_failed", { message: msg });
        });
}

export async function handleChannelStart(ctx: BotMessageContext): Promise<void> {
    await ctx.bot
        .sendMessage(ctx.replyTarget, {
            message: `Hello!\nStart a DM with the bot to use all the features.`,
            replyTo: ctx.message?.id
        })
        .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            logger.warn("menus_start", "channel_start_failed", { message: msg });
        });
}

export async function handlePrivateStart(ctx: BotMessageContext, argText = ""): Promise<void> {
    if (argText.startsWith("ref_")) {
        const referrerId = argText.slice(4).trim();
        await recordReferralAttribution(ctx.senderId, referrerId);
    }

    try {
        const sentConfigured = await sendConfiguredDmStartResponse(ctx);
        if (sentConfigured) {
            return;
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error("menus_start", "configured_dm_start_failed", { message: msg });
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
}

export function registerStartHandlers(): void {
    BotEvents.registerGroupCommand("start", async (ctx) => {
        await handleGroupStart(ctx);
    });

    BotEvents.registerChannelCommand("start", async (ctx) => {
        await handleChannelStart(ctx);
    });

    BotEvents.registerDmCommand("start", async (ctx, argText) => {
        await handlePrivateStart(ctx, argText);
    });
}
