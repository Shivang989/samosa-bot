import { Api } from "telegram";
import { SpeedEngine } from "../../speed/engine";
import { extractTelegramId, UserCommandPayload } from "../../telegram/types";

export const activeTagLoops = new Map<string, boolean>();

async function resolveStrictInputUser(client: any, userObj: any): Promise<Api.InputUser | null> {
    try {
        if (userObj?.id !== undefined && userObj?.accessHash !== undefined) {
            return new Api.InputUser({ userId: userObj.id, accessHash: userObj.accessHash });
        }
        const peer: any = await client.getInputEntity(userObj?.id ?? userObj);
        if (peer?.userId !== undefined && peer?.accessHash !== undefined) {
            return new Api.InputUser({ userId: peer.userId, accessHash: peer.accessHash });
        }
    } catch {}
    return null;
}

async function resolveModerationTarget(message: any, client: any, targetArg?: string): Promise<any | null> {
    const reply = typeof message.getReplyMessage === "function"
        ? await message.getReplyMessage().catch(() => null)
        : null;
    if (reply && typeof reply.getInputSender === "function") {
        const sender = await reply.getInputSender().catch(() => null);
        if (sender) return sender;
    }
    if (targetArg) {
        const clean = /^-?\d+$/.test(targetArg) ? (BigInt(targetArg) as any) : targetArg;
        return client.getInputEntity(clean).catch(() => null);
    }
    return null;
}
export function registerGroupCommands(): void {
    SpeedEngine.registerCommand({
        name: ".stop",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Stop an active .tagall loop in the current chat",
        handler: async (ctx) => {
            const { message } = ctx.input.payload as UserCommandPayload;
            const chatKey = extractTelegramId(message.chatId || message.peerId) || ctx.input.chatId;
            if (activeTagLoops.get(chatKey)) {
                activeTagLoops.set(chatKey, false);
                if (typeof message.edit === "function") {
                    await message.edit({ text: "🛑 **Tagging sequence stopped.**" }).catch(() => {});
                }
            } else if (typeof message.edit === "function") {
                await message.edit({ text: "ℹ️ **No active tagging sequence in this chat.**" }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".tagall",
        aliases: [".tag"],
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Mention group members using single-letter UTF-16 entities",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const command = ctx.input.command;
            const rawInput = ctx.input.args.slice(1).join(" ").trim();
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
            const chatKey = extractTelegramId(message.chatId || message.peerId) || ctx.input.chatId;

            if (command === ".tag" && reply) {
                const sender: any = typeof reply.getSender === "function" ? await reply.getSender().catch(() => null) : null;
                if (sender && !sender.bot) {
                    const word = rawInput || String(reply.text || "").trim() || "Hey";
                    const chars = Array.from<string>(word);
                    let offset = 0;
                    let len = 1;
                    let cursor = 0;
                    for (const ch of chars) {
                        if (ch.trim().length > 0) { offset = cursor; len = ch.length; break; }
                        cursor += ch.length;
                    }
                    const inputUser = await resolveStrictInputUser(client, sender);
                    if (inputUser) {
                        const entity = new Api.InputMessageEntityMentionName({ offset, length: len, userId: inputUser });
                        if (typeof message.delete === "function") await message.delete({ revoke: true }).catch(() => {});
                        await client.sendMessage(message.peerId, { message: word, formattingEntities: [entity], replyTo: reply.id });
                        return;
                    }
                }
            }

            const baseWord = rawInput.length > 0 ? rawInput : "A L E R T";
            const slots: Array<{ offset: number; length: number }> = [];
            let cursor = 0;
            for (const ch of Array.from<string>(baseWord)) {
                if (ch.trim().length > 0) slots.push({ offset: cursor, length: ch.length });
                cursor += ch.length;
            }
            if (slots.length === 0) {
                if (typeof message.edit === "function") await message.edit({ text: "❌ **Provide text with visible letters.**" }).catch(() => {});
                return;
            }

            const perMsg = Math.min(slots.length, 5);
            const participants: any[] = await ctx.timeTelegram(() => client.getParticipants(message.peerId, { limit: 300 }));
            const validUsers = participants.filter((p) => !p.deleted && !p.bot && !p.self);
            if (validUsers.length === 0) {
                if (typeof message.edit === "function") await message.edit({ text: "❌ **No mentionable members found.**" }).catch(() => {});
                return;
            }

            activeTagLoops.set(chatKey, true);
            if (typeof message.delete === "function") await message.delete({ revoke: true }).catch(() => {});

            for (let i = 0; i < validUsers.length; i += perMsg) {
                if (!activeTagLoops.get(chatKey)) break;
                const batch = validUsers.slice(i, i + perMsg);
                const entities: Api.InputMessageEntityMentionName[] = [];
                for (let j = 0; j < batch.length; j++) {
                    const inputUser = await resolveStrictInputUser(client, batch[j]);
                    if (inputUser) {
                        entities.push(new Api.InputMessageEntityMentionName({ offset: slots[j].offset, length: slots[j].length, userId: inputUser }));
                    }
                }
                if (entities.length > 0) {
                    await client.sendMessage(message.peerId, { message: baseWord, formattingEntities: entities, replyTo: reply?.id });
                }
                await new Promise((r) => setTimeout(r, 1800));
            }
            activeTagLoops.delete(chatKey);
        }
    });
    SpeedEngine.registerCommand({
        name: ".da",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Count deleted (ghost) accounts in current group",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const participants: any[] = await ctx.timeTelegram(() => client.getParticipants(message.peerId, { limit: 1000 }));
            const count = participants.filter((p) => Boolean(p.deleted)).length;
            if (typeof message.edit === "function") {
                await message.edit({ text: `👻 **Ghost Audit:** Found \`${count}\` deleted account(s).\n💡 _Use \`.rda\` to purge them._` }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".rda",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Purge deleted (ghost) accounts from current group",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const [participants, channelEntity] = await ctx.parallel([
                ctx.timeTelegram(() => client.getParticipants(message.peerId, { limit: 1000 })),
                ctx.timeTelegram(() => client.getInputEntity(message.peerId))
            ]);
            const deleted = (participants as any[]).filter((p) => Boolean(p.deleted));
            let kicked = 0;
            for (const user of deleted) {
                try {
                    await client.invoke(new Api.channels.EditBanned({
                        channel: channelEntity,
                        participant: await client.getInputEntity(user.id),
                        bannedRights: new Api.ChatBannedRights({ untilDate: 0, viewMessages: true })
                    }));
                    kicked++;
                } catch {}
            }
            if (typeof message.edit === "function") {
                await message.edit({ text: `✅ **Purged ${kicked} deleted profile(s).**` }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".admins",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "List all administrators in current chat",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const admins: any[] = await ctx.timeTelegram(() =>
                client.getParticipants(message.peerId, { filter: new Api.ChannelParticipantsAdmins() })
            );
            const lines = [`🛡️ **Chat Administrators (${admins.length})**`, `━━━━━━━━━━━━━━━━━━━━━`];
            admins.forEach((a, i) => lines.push(`${i + 1}. **${a.firstName || a.title || "Admin"}** (\`${a.id}\`)`));
            if (typeof message.edit === "function") await message.edit({ text: lines.join("\n") }).catch(() => {});
        }
    });

    SpeedEngine.registerCommand({
        name: ".pin",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "Pin replied message in current chat",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
            if (!reply) {
                if (typeof message.edit === "function") await message.edit({ text: "ℹ️ **Reply to the message you want to pin.**" }).catch(() => {});
                return;
            }
            await ctx.timeTelegram(() => client.pinMessage(message.peerId, reply.id, { notify: true }));
            if (typeof message.delete === "function") await message.delete({ revoke: true }).catch(() => {});
        }
    });
    SpeedEngine.registerCommand({
        name: ".promote",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Promote a user to admin (tier 1/2/3 or custom rank)",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
            const target = await resolveModerationTarget(message, client, reply ? undefined : ctx.input.args[1]);
            if (!target) {
                if (typeof message.edit === "function") await message.edit({ text: "ℹ️ **Usage:** Reply with `.promote [1|2|3]` or `.promote <id/@user> [1|2|3]`" }).catch(() => {});
                return;
            }
            const tier = reply ? (ctx.input.args[1]?.trim() || "1") : (ctx.input.args[2]?.trim() || "1");
            const title = tier === "1" ? "Assistant" : tier === "2" ? "Moderator" : isNaN(Number(tier)) ? tier : "Super Admin";
            const adminRights = tier === "1"
                ? new Api.ChatAdminRights({ deleteMessages: true, pinMessages: true, inviteUsers: true })
                : tier === "2"
                ? new Api.ChatAdminRights({ deleteMessages: true, pinMessages: true, inviteUsers: true, banUsers: true, manageCall: true })
                : new Api.ChatAdminRights({
                    changeInfo: true, postMessages: true, editMessages: true, deleteMessages: true,
                    banUsers: true, inviteUsers: true, pinMessages: true, addAdmins: tier === "3", manageCall: true
                });

            const channel = await client.getInputEntity(message.peerId);
            await ctx.timeTelegram(() => client.invoke(new Api.channels.EditAdmin({ channel, userId: target, adminRights, rank: title })));
            if (typeof message.edit === "function") {
                await message.edit({ text: `⚡ **Promoted successfully.**\n🎖️ **Level:** \`${tier}\`\n🏷️ **Title:** \`${title}\`` }).catch(() => {});
            }
        }
    });

    const simpleModActions: Array<{
        cmd: string;
        desc: string;
        doneText: string;
        exec: (client: any, peer: any, channel: any, target: any) => Promise<unknown>;
    }> = [
        {
            cmd: ".demote", desc: "Remove admin rights from a user", doneText: "🔻 **User demoted from admin.**",
            exec: (c, _p, ch, u) => c.invoke(new Api.channels.EditAdmin({ channel: ch, userId: u, adminRights: new Api.ChatAdminRights({}), rank: "" }))
        },
        {
            cmd: ".kick", desc: "Kick participant from chat", doneText: "👢 **Participant kicked from chat.**",
            exec: (c, p, _ch, u) => c.kickParticipant(p, u)
        },
        {
            cmd: ".ban", desc: "Ban user from chat", doneText: "🚫 **User permanently banned.**",
            exec: (c, _p, ch, u) => c.invoke(new Api.channels.EditBanned({ channel: ch, participant: u, bannedRights: new Api.ChatBannedRights({ untilDate: 0, viewMessages: true }) }))
        },
        {
            cmd: ".unban", desc: "Unban user from chat", doneText: "✅ **User unbanned.**",
            exec: (c, _p, ch, u) => c.invoke(new Api.channels.EditBanned({ channel: ch, participant: u, bannedRights: new Api.ChatBannedRights({ untilDate: 0 }) }))
        },
        {
            cmd: ".mute", desc: "Mute user in chat", doneText: "🔇 **User muted.**",
            exec: (c, _p, ch, u) => c.invoke(new Api.channels.EditBanned({ channel: ch, participant: u, bannedRights: new Api.ChatBannedRights({ untilDate: 0, sendMessages: true }) }))
        },
        {
            cmd: ".unmute", desc: "Unmute user in chat", doneText: "🔊 **User unmuted.**",
            exec: (c, _p, ch, u) => c.invoke(new Api.channels.EditBanned({ channel: ch, participant: u, bannedRights: new Api.ChatBannedRights({ untilDate: 0, sendMessages: false }) }))
        }
    ];

    for (const item of simpleModActions) {
        SpeedEngine.registerCommand({
            name: item.cmd,
            mode: "PARALLEL_IO",
            requiredRole: "USER",
            description: item.desc,
            handler: async (ctx) => {
                const { message, client } = ctx.input.payload as UserCommandPayload;
                const target = await resolveModerationTarget(message, client, ctx.input.args[1]);
                if (!target) {
                    if (typeof message.edit === "function") {
                        await message.edit({ text: `ℹ️ **Usage:** Reply with \`${item.cmd}\` or pass \`${item.cmd} <id/@user>\`` }).catch(() => {});
                    }
                    return;
                }
                const channel = await client.getInputEntity(message.peerId);
                await ctx.timeTelegram(() => item.exec(client, message.peerId, channel, target));
                if (typeof message.edit === "function") await message.edit({ text: item.doneText }).catch(() => {});
            }
        });
    }
}
