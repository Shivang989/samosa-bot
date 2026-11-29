import { Api, TelegramClient } from "telegram";
import { SpeedEngine } from "../../speed/engine";
import { registerIncomingHook } from "../../telegram/router/commands";
import { extractTelegramId, SessionIdentity, UserCommandPayload } from "../../telegram/types";

interface AfkState {
    enabled: boolean;
    reason: string;
    since: number;
}

const onlineIntervals = new Map<string, NodeJS.Timeout>();
const typingIntervals = new Map<string, NodeJS.Timeout>();
const afkStates = new Map<string, AfkState>();
const afkReplyCooldowns = new Map<string, number>();

export function getAfkState(userId: string): AfkState | undefined {
    const cacheKey = `afk:${userId}`;
    const cached = SpeedEngine.cache.get<AfkState | null>(cacheKey);
    if (cached !== undefined) {
        return cached || undefined;
    }
    const state = afkStates.get(userId);
    SpeedEngine.cache.set(cacheKey, state || null, 3000);
    return state;
}

async function handleAfkIncoming(
    userId: string,
    client: TelegramClient,
    message: any,
    _identity: SessionIdentity
): Promise<void> {
    const afk = getAfkState(userId);
    if (!afk || !afk.enabled) return;

    const isPrivate = Boolean(message.isPrivate || message.peerId?.className === "PeerUser");
    const isMentioned = Boolean(message.mentioned);
    if (!isPrivate && !isMentioned) return;

    const senderId = extractTelegramId(message.senderId || message.peerId);
    if (!senderId || senderId === userId) return;

    const cooldownKey = `${userId}:${senderId}`;
    const lastSent = afkReplyCooldowns.get(cooldownKey) || 0;
    if (Date.now() - lastSent < 120_000) return;

    afkReplyCooldowns.set(cooldownKey, Date.now());
    const mins = Math.max(1, Math.floor((Date.now() - afk.since) / 60_000));
    const replyText = `💤 **Currently AFK** (${mins}m)\n📝 **Reason:** ${afk.reason}`;
    await client.sendMessage(message.peerId, { message: replyText, replyTo: message.id }).catch(() => {});
}
export function registerPresenceCommands(): void {
    registerIncomingHook(handleAfkIncoming);

    SpeedEngine.registerCommand({
        name: ".afk",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Toggle AFK auto-reply status",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            const sub = (ctx.input.args[1] || "").toLowerCase();

            if (sub === "off") {
                afkStates.delete(identity.userId);
                SpeedEngine.cache.invalidate(`afk:${identity.userId}`);
                if (typeof message.edit === "function") {
                    await message.edit({ text: "🟢 **AFK Mode Disabled.** Welcome back!" }).catch(() => {});
                }
                return;
            }

            const reason = (sub === "on" ? ctx.input.args.slice(2) : ctx.input.args.slice(1)).join(" ").trim() || "Busy right now";
            afkStates.set(identity.userId, { enabled: true, reason, since: Date.now() });
            SpeedEngine.cache.invalidate(`afk:${identity.userId}`);
            if (typeof message.edit === "function") {
                await message.edit({ text: `💤 **AFK Mode Enabled**\n📝 **Reason:** ${reason}` }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".online",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Keep Telegram status permanently online",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const setting = (ctx.input.args[1] || "").toLowerCase();

            if (setting === "on") {
                const prev = onlineIntervals.get(identity.userId);
                if (prev) clearInterval(prev);
                const timer = setInterval(() => {
                    void client.invoke(new Api.account.UpdateStatus({ offline: false })).catch(() => {});
                }, 210_000);
                timer.unref();
                onlineIntervals.set(identity.userId, timer);
                await client.invoke(new Api.account.UpdateStatus({ offline: false })).catch(() => {});
                if (typeof message.edit === "function") {
                    await message.edit({ text: "👁️‍🗨️ **Always-Online ENGAGED.**" }).catch(() => {});
                }
            } else if (setting === "off") {
                const prev = onlineIntervals.get(identity.userId);
                if (prev) clearInterval(prev);
                onlineIntervals.delete(identity.userId);
                if (typeof message.edit === "function") {
                    await message.edit({ text: "💤 **Always-Online DISENGAGED.**" }).catch(() => {});
                }
            } else if (typeof message.edit === "function") {
                await message.edit({ text: "ℹ️ **Usage:** `.online on` or `.online off`" }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".typing",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Simulate continuous typing indicator in chat",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const setting = (ctx.input.args[1] || "").toLowerCase();
            const key = `${identity.userId}:${ctx.input.chatId}`;

            if (setting === "on") {
                const prev = typingIntervals.get(key);
                if (prev) clearInterval(prev);
                const timer = setInterval(() => {
                    client.invoke(new Api.messages.SetTyping({ peer: message.peerId, action: new Api.SendMessageTypingAction() }))
                        .catch(() => { clearInterval(timer); typingIntervals.delete(key); });
                }, 4000);
                timer.unref();
                typingIntervals.set(key, timer);
                if (typeof message.edit === "function") {
                    await message.edit({ text: "✍️ **Typing Indicator ENGAGED.**" }).catch(() => {});
                }
            } else if (setting === "off") {
                const prev = typingIntervals.get(key);
                if (prev) clearInterval(prev);
                typingIntervals.delete(key);
                if (typeof message.edit === "function") {
                    await message.edit({ text: "🛡️ **Typing Indicator DISENGAGED.**" }).catch(() => {});
                }
            } else if (typeof message.edit === "function") {
                await message.edit({ text: "ℹ️ **Usage:** `.typing on` or `.typing off`" }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".link",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Export chat invite link or DM it to a user",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            if (!message.isGroup && !message.isChannel) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "❌ **Use `.link` inside a Group or Channel.**" }).catch(() => {});
                }
                return;
            }

            const entity: any = await ctx.timeTelegram(() => client.getEntity(message.peerId));
            let inviteLink = entity?.username ? `https://t.me/${entity.username}` : "";
            if (!inviteLink) {
                const exported: any = await ctx.timeTelegram(() =>
                    client.invoke(new Api.messages.ExportChatInvite({ peer: message.peerId }))
                );
                inviteLink = exported?.link || "";
            }
            if (!inviteLink) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "❌ **Unable to export invite link.**" }).catch(() => {});
                }
                return;
            }

            const targetArg = ctx.input.args[1]?.trim();
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
            let targetUser: any = null;
            if (reply?.senderId) {
                targetUser = await client.getEntity(reply.senderId).catch(() => null);
            } else if (targetArg) {
                targetUser = await client.getEntity(/^-?\d+$/.test(targetArg) ? (BigInt(targetArg) as any) : targetArg.replace(/^@/, "")).catch(() => null);
            }

            if (targetUser) {
                await client.sendMessage(targetUser.id, { message: `🔗 **Group Invite Link:**\n${inviteLink}` });
                if (typeof message.edit === "function") {
                    await message.edit({ text: `🚀 **Link Forwarded** to \`${targetUser.firstName || targetUser.id}\`'s DM.` }).catch(() => {});
                }
            } else if (typeof message.edit === "function") {
                await message.edit({ text: `🔗 **Chat Invite Link:**\n${inviteLink}` }).catch(() => {});
            }
        }
    });
}
