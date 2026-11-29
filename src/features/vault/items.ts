import { MongoStore } from "../../data/mongo/client";
import { SpeedExecutionContext } from "../../speed/dispatch";
import { SpeedEngine } from "../../speed/engine";
import { extractTelegramId, UserCommandPayload } from "../../telegram/types";

export async function executeVaultSave(ctx: SpeedExecutionContext, titleArg?: string): Promise<void> {
    const { message, client, identity } = ctx.input.payload as UserCommandPayload;
    const title = (titleArg || "").toLowerCase().trim();

    if (!title) {
        if (typeof message.edit === "function") {
            await message.edit({ text: "ℹ️ **Usage:** Reply to a message or media with `.save <title>` (or `.s <title>`)" }).catch(() => {});
        }
        return;
    }

    const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
    if (!reply) {
        if (typeof message.edit === "function") {
            await message.edit({ text: "❌ **Reply to the message or media you want to save.**" }).catch(() => {});
        }
        return;
    }

    if (typeof message.edit === "function") {
        await message.edit({ text: "⏳ **Storing into vault...**" }).catch(() => {});
    }

    try {
        let mediaBase64: string | undefined;
        let mediaType: string | undefined;

        if (reply.media) {
            const buffer = await ctx.timeTelegram(() => client.downloadMedia(reply, {}));
            if (buffer) {
                mediaBase64 = Buffer.from(buffer).toString("base64");
                mediaType = reply.media.className || "media";
            }
        }

        const chatId = extractTelegramId(message.chatId || message.peerId) || identity.userId;
        await ctx.timeDb(() =>
            MongoStore.collections.vault.db.collection("vault").updateOne(
                { userId: identity.userId, title },
                {
                    $set: {
                        userId: identity.userId,
                        title,
                        text: reply.text || "",
                        mediaBytes: mediaBase64,
                        mediaType,
                        messageId: reply.id,
                        chatId,
                        createdAt: Date.now()
                    }
                },
                { upsert: true }
            )
        );

        SpeedEngine.cache.invalidate(`vault:${identity.userId}:${title}`);
        if (typeof message.edit === "function") {
            await message.edit({ text: `📦 **Vault Saved:** Key \`${title}\` recorded.` }).catch(() => {});
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (typeof message.edit === "function") {
            await message.edit({ text: `❌ **Failed to store:** ${msg}` }).catch(() => {});
        }
    }
}
export function registerVaultCommands(): void {
    SpeedEngine.registerCommand({
        name: ".save",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Save replied text or media into personal vault",
        handler: async (ctx) => {
            await executeVaultSave(ctx, ctx.input.args[1]);
        }
    });

    SpeedEngine.registerCommand({
        name: ".list",
        mode: "INSTANT",
        requiredRole: "USER",
        description: "List all saved vault keys",
        handler: async (ctx) => {
            const { message, identity } = ctx.input.payload as UserCommandPayload;
            try {
                const entries = await ctx.timeDb(() =>
                    MongoStore.collections.vault.db.collection("vault")
                        .find({ userId: identity.userId })
                        .sort({ createdAt: -1 })
                        .toArray()
                );

                if (!entries || entries.length === 0) {
                    if (typeof message.edit === "function") {
                        await message.edit({ text: "📦 **Personal Vault is currently empty.**" }).catch(() => {});
                    }
                    return;
                }

                const lines = [`📦 **Stored Vault Entries (${entries.length})**`, `━━━━━━━━━━━━━━━━━━━━━`];
                entries.forEach((e: any, idx: number) => {
                    const tag = e.mediaBytes ? "📎 Media" : "📝 Text";
                    lines.push(`${idx + 1}. \`${e.title}\` — _${tag}_`);
                });
                lines.push("", "💡 _Retrieve anytime using_ `.get <title>`");

                if (typeof message.edit === "function") {
                    await message.edit({ text: lines.join("\n") }).catch(() => {});
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                if (typeof message.edit === "function") {
                    await message.edit({ text: `❌ **Vault list error:** ${msg}` }).catch(() => {});
                }
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".get",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Retrieve a saved vault note or media attachment",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const title = (ctx.input.args[1] || "").toLowerCase().trim();
            if (!title) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "ℹ️ **Usage:** `.get <title>`" }).catch(() => {});
                }
                return;
            }

            try {
                const cacheKey = `vault:${identity.userId}:${title}`;
                let item: any = ctx.getCached<any>(cacheKey);
                if (item === undefined) {
                    item = await ctx.timeDb(() =>
                        MongoStore.collections.vault.db.collection("vault").findOne({ userId: identity.userId, title })
                    );
                    if (item && !item.mediaBytes) {
                        ctx.setCached(cacheKey, item, 3000);
                    }
                }

                if (!item) {
                    if (typeof message.edit === "function") {
                        await message.edit({ text: `❌ **No vault entry found matching:** \`${title}\`` }).catch(() => {});
                    }
                    return;
                }

                if (item.mediaBytes) {
                    const buffer: any = Buffer.from(String(item.mediaBytes), "base64");
                    buffer.name = "media";
                    await ctx.timeTelegram(() =>
                        client.sendMessage(message.peerId, { file: buffer, message: item.text || "" })
                    );
                    if (typeof message.delete === "function") {
                        await message.delete({ revoke: true }).catch(() => {});
                    }
                    return;
                }

                if (item.text && typeof message.edit === "function") {
                    await message.edit({ text: String(item.text) }).catch(() => {});
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                if (typeof message.edit === "function") {
                    await message.edit({ text: `❌ **Retrieval failed:** ${msg}` }).catch(() => {});
                }
            }
        }
    });
}
