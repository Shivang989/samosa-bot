import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { SpeedEngine } from "../../speed/engine";
import { UserCommandPayload } from "../../telegram/types";

interface QuickDmRecord {
    userId: string;
    alias: string;
    targetId: string;
    label: string;
}

async function resolveAlias(userId: string, alias: string): Promise<QuickDmRecord | null> {
    const cacheKey = `dm:${userId}:${alias}`;
    const cached = SpeedEngine.cache.get<QuickDmRecord | null>(cacheKey);
    if (cached !== undefined) return cached;

    if (PostgresStore.isPrimaryReady()) {
        const res = await PostgresStore.query<{ alias: string; target_id: string; label: string | null }>(
            `SELECT alias, target_id, label FROM quick_dm_contacts WHERE user_id = $1 AND alias = $2`,
            [userId, alias]
        ).catch(() => null);
        const row = res?.rows[0];
        if (row) {
            const rec: QuickDmRecord = { userId, alias: row.alias, targetId: row.target_id, label: row.label || row.alias };
            SpeedEngine.cache.set(cacheKey, rec, 3000);
            return rec;
        }
    }

    try {
        const doc: any = await MongoStore.collections.vault.db.collection("quick_dm").findOne({ userId, alias });
        if (doc?.targetId) {
            const rec: QuickDmRecord = { userId, alias, targetId: String(doc.targetId), label: String(doc.label || alias) };
            SpeedEngine.cache.set(cacheKey, rec, 3000);
            return rec;
        }
    } catch {}

    SpeedEngine.cache.set(cacheKey, null, 2000);
    return null;
}

export function registerContactCommands(): void {
    SpeedEngine.registerCommand({
        name: ".check",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Verify whether replied user has an active Samosa session",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
            if (!reply) {
                if (typeof message.edit === "function") await message.edit({ text: "ℹ️ **Usage:** Reply to a user with `.check`" }).catch(() => {});
                return;
            }

            const sender: any = await reply.getSender().catch(() => null);
            const targetId = String(sender?.id || reply.senderId || "").trim();
            if (!targetId) {
                if (typeof message.edit === "function") await message.edit({ text: "❌ **Could not identify target sender ID.**" }).catch(() => {});
                return;
            }

            const session: any = await ctx.timeDb(async () => {
                if (PostgresStore.isPrimaryReady()) {
                    const pg = await PostgresStore.query<{ user_id: string; status: string }>(
                        `SELECT user_id, status FROM sessions WHERE user_id = $1`, [targetId]
                    ).catch(() => null);
                    if (pg?.rows[0]) return { userId: pg.rows[0].user_id, status: pg.rows[0].status };
                }
                return MongoStore.collections.vault.db.collection("sessions")
                    .findOne({ $or: [{ userId: targetId }, { userId: Number(targetId) as any }] })
                    .catch(() => null);
            });

            if (typeof message.edit === "function") {
                if (session) {
                    const isSelf = String(session.userId) === identity.userId;
                    await message.edit({
                        text: `⚡ **Samosa Network Operator**\n━━━━━━━━━━━━━━━━━━━━━\n👤 **ID:** \`${targetId}\`\n🛡️ **Status:** \`${session.status || "ACTIVE"}\`\n🤖 **Role:** \`${isSelf ? "Root Controller" : "Authenticated Instance"}\``
                    }).catch(() => {});
                } else {
                    await message.edit({
                        text: `ℹ️ **External Account**\n━━━━━━━━━━━━━━━━━━━━━\n👤 **ID:** \`${targetId}\`\n🔒 **Status:** \`Standard Telegram User (No Samosa Core)\``
                    }).catch(() => {});
                }
            }
        }
    });
    SpeedEngine.registerCommand({
        name: ".dmsave",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Save a quick-DM alias for a user ID or username",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const alias = ctx.input.args[1]?.toLowerCase().trim();
            const rawTarget = ctx.input.args[2]?.trim();

            if (!alias || !rawTarget) {
                if (typeof message.edit === "function") await message.edit({ text: "ℹ️ **Usage:** `.dmsave <alias> <id_or_username>`" }).catch(() => {});
                return;
            }

            try {
                const entity: any = await ctx.timeTelegram(() =>
                    client.getEntity(/^-?\d+$/.test(rawTarget) ? (BigInt(rawTarget) as any) : rawTarget.replace(/^@/, ""))
                );
                const cleanId = String(entity.id);
                const label = String(entity.firstName || alias);

                await ctx.timeDb(async () => {
                    if (PostgresStore.isPrimaryReady()) {
                        await PostgresStore.query(
                            `INSERT INTO quick_dm_contacts (user_id, alias, target_id, label)
                             VALUES ($1, $2, $3, $4)
                             ON CONFLICT (user_id, alias) DO UPDATE SET target_id = EXCLUDED.target_id, label = EXCLUDED.label`,
                            [identity.userId, alias, cleanId, label]
                        ).catch(() => {});
                    }
                    await MongoStore.collections.vault.db.collection("quick_dm").updateOne(
                        { userId: identity.userId, alias },
                        { $set: { userId: identity.userId, alias, targetId: cleanId, label, createdAt: Date.now() } },
                        { upsert: true }
                    ).catch(() => {});
                });

                SpeedEngine.cache.invalidate(`dm:${identity.userId}:${alias}`);
                if (typeof message.edit === "function") {
                    await message.edit({ text: `✅ **Contact Saved:** \`${alias}\` ➔ \`${cleanId}\` (${label})` }).catch(() => {});
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                if (typeof message.edit === "function") await message.edit({ text: `❌ **Save Failed:** ${msg}` }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".dmsavedlt",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Delete a saved quick-DM alias or target ID",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const param = ctx.input.args[1]?.toLowerCase().trim();
            if (!param) {
                if (typeof message.edit === "function") await message.edit({ text: "ℹ️ **Usage:** `.dmsavedlt <alias_or_id>`" }).catch(() => {});
                return;
            }

            let deleted = 0;
            await ctx.timeDb(async () => {
                if (PostgresStore.isPrimaryReady()) {
                    const pg = await PostgresStore.query(
                        `DELETE FROM quick_dm_contacts WHERE user_id = $1 AND (alias = $2 OR target_id = $2)`,
                        [identity.userId, param]
                    ).catch(() => null);
                    deleted += pg?.rowCount || 0;
                }
                const m = await MongoStore.collections.vault.db.collection("quick_dm")
                    .deleteMany({ userId: identity.userId, $or: [{ alias: param }, { targetId: param }] })
                    .catch(() => ({ deletedCount: 0 }));
                deleted += m.deletedCount || 0;
            });

            SpeedEngine.cache.invalidatePrefix(`dm:${identity.userId}:`);
            if (typeof message.edit === "function") {
                await message.edit({
                    text: deleted > 0 ? `🗑️ **Contact Deleted:** \`${param}\`` : `❌ **No entry found for:** \`${param}\``
                }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".dmlist",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "List all saved quick-DM aliases",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const records: QuickDmRecord[] = [];

            await ctx.timeDb(async () => {
                if (PostgresStore.isPrimaryReady()) {
                    const pg = await PostgresStore.query<{ alias: string; target_id: string; label: string | null }>(
                        `SELECT alias, target_id, label FROM quick_dm_contacts WHERE user_id = $1 ORDER BY alias ASC`,
                        [identity.userId]
                    ).catch(() => null);
                    if (pg?.rows) {
                        for (const r of pg.rows) records.push({ userId: identity.userId, alias: r.alias, targetId: r.target_id, label: r.label || r.alias });
                    }
                }
                if (records.length === 0) {
                    const docs = await MongoStore.collections.vault.db.collection("quick_dm").find({ userId: identity.userId }).toArray().catch(() => []);
                    for (const d of docs) records.push({ userId: identity.userId, alias: String(d.alias), targetId: String(d.targetId), label: String(d.label || d.alias) });
                }
            });

            if (typeof message.edit === "function") {
                if (records.length === 0) {
                    await message.edit({ text: "📂 **DM Alias Registry:** No saved shortcuts found." }).catch(() => {});
                    return;
                }
                const lines = ["📋 **SAVED DM ALIAS SHORTCUTS**", "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━", ""];
                for (const rec of records) {
                    lines.push(`🔹 \`.dm ${rec.alias}\` ➔ [${rec.label}](tg://user?id=${rec.targetId}) \`[${rec.targetId}]\``);
                }
                await message.edit({ text: lines.join("\n") }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".dm",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Send or forward a direct message using an alias or user ID",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const lookup = ctx.input.args[1]?.toLowerCase().trim();
            const payloadText = ctx.input.args.slice(2).join(" ").trim();
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;

            if (!lookup || (!payloadText && !reply)) {
                if (typeof message.edit === "function") await message.edit({ text: "ℹ️ **Usage:** `.dm <alias_or_id> <message>` (or reply with `.dm <alias>`)" }).catch(() => {});
                return;
            }

            let targetId = lookup;
            let label = lookup;
            if (!/^-?\d+$/.test(lookup)) {
                const entry = await ctx.timeDb(() => resolveAlias(identity.userId, lookup));
                if (!entry) {
                    if (typeof message.edit === "function") await message.edit({ text: `❌ **Alias not found:** \`${lookup}\`` }).catch(() => {});
                    return;
                }
                targetId = entry.targetId;
                label = entry.label;
            }

            try {
                const peer = await ctx.timeTelegram(() => client.getInputEntity(BigInt(targetId) as any));
                if (reply) {
                    await client.forwardMessages(peer, { messages: [reply.id], fromPeer: message.peerId });
                }
                if (payloadText) {
                    await client.sendMessage(peer, { message: payloadText });
                }
                if (typeof message.edit === "function") {
                    await message.edit({ text: `🚀 **Dispatched to ${label}:** Delivered.` }).catch(() => {});
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                if (typeof message.edit === "function") await message.edit({ text: `❌ **DM Failed:** ${msg}` }).catch(() => {});
            }
        }
    });
}
