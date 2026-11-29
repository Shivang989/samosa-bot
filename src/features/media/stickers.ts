import { SpeedExecutionContext } from "../../speed/dispatch";
import { SpeedEngine } from "../../speed/engine";
import { UserCommandPayload } from "../../telegram/types";
import { executeVaultSave } from "../vault/items";

const stickerCooldowns = new Map<string, number>();

export async function convertReplyToSticker(ctx: SpeedExecutionContext): Promise<void> {
    const { message, client, identity } = ctx.input.payload as UserCommandPayload;
    const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;

    if (!reply || !reply.media) {
        if (typeof message.edit === "function") {
            await message.edit({ text: "ℹ️ **Reply to an image or photo with `.sticker` (or `.s`) to convert it.**" }).catch(() => {});
        }
        return;
    }

    const mediaKey = `${identity.userId}:${reply.media?.photo?.id || reply.media?.document?.id || reply.id}`;
    const lastConverted = stickerCooldowns.get(mediaKey) || 0;
    if (Date.now() - lastConverted < 120_000) {
        if (typeof message.edit === "function") {
            await message.edit({ text: "⏳ **Duplicate sticker cooldown (120s) active for this media.**" }).catch(() => {});
        }
        return;
    }

    if (typeof message.edit === "function") {
        await message.edit({ text: "🎨 **Converting into sticker...**" }).catch(() => {});
    }

    try {
        const mediaBuffer: any = await ctx.timeTelegram(() => client.downloadMedia(reply, {}));
        if (!mediaBuffer) throw new Error("Could not download target media.");

        mediaBuffer.name = "sticker.webp";
        await ctx.timeTelegram(() =>
            client.sendMessage(message.peerId, { file: mediaBuffer, replyTo: reply.id })
        );
        stickerCooldowns.set(mediaKey, Date.now());
        if (typeof message.delete === "function") {
            await message.delete({ revoke: true }).catch(() => {});
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (typeof message.edit === "function") {
            await message.edit({ text: `❌ **Sticker conversion failed:** ${msg}` }).catch(() => {});
        }
    }
}
export function registerMediaStickerCommands(): void {
    SpeedEngine.registerCommand({
        name: ".sticker",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Convert replied image into a sticker",
        handler: async (ctx) => {
            await convertReplyToSticker(ctx);
        }
    });

    SpeedEngine.registerCommand({
        name: ".s",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Smart shortcut: `.s <name>` saves to vault; `.s` on photo creates sticker",
        handler: async (ctx) => {
            const titleArg = ctx.input.args[1]?.trim();
            if (titleArg) {
                await executeVaultSave(ctx, titleArg);
            } else {
                await convertReplyToSticker(ctx);
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".q",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Render replied message as a quote sticker",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
            if (!reply) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "ℹ️ **Reply to a message to generate a quote sticker.**" }).catch(() => {});
                }
                return;
            }

            if (typeof message.edit === "function") {
                await message.edit({ text: "🎨 **Rendering quote sticker...**" }).catch(() => {});
            }

            try {
                const botEntity = await client.getInputEntity("QuotLyBot");
                await client.forwardMessages(botEntity, { messages: [reply.id], fromPeer: message.peerId });

                for (let attempt = 0; attempt < 8; attempt++) {
                    await new Promise((r) => setTimeout(r, 600));
                    const history: any[] = await client.getMessages("QuotLyBot", { limit: 1 });
                    if (history[0]?.media && !history[0]?.out) {
                        await client.sendMessage(message.peerId, { file: history[0].media, replyTo: reply.id });
                        if (typeof message.delete === "function") await message.delete({ revoke: true }).catch(() => {});
                        return;
                    }
                }
            } catch {}

            try {
                const sender: any = await reply.getSender().catch(() => null);
                const payload = {
                    type: "quote",
                    format: "webp",
                    backgroundColor: ctx.input.rawText.includes("blue") ? "#1b2838" : "#1e1e1e",
                    width: 512,
                    height: 768,
                    scale: 2,
                    messages: [{
                        entities: [],
                        avatar: true,
                        from: {
                            id: sender?.id ? Number(sender.id) : 1234567,
                            first_name: sender?.firstName || "Operator",
                            name: sender?.firstName || "Operator"
                        },
                        text: reply.text || "Media Attachment"
                    }]
                };

                const res = await fetch("https://quote.annoy.top/generate", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload),
                    signal: AbortSignal.timeout(5000)
                });
                if (res.ok) {
                    const data: any = await res.json();
                    if (data?.result?.image) {
                        const sticker: any = Buffer.from(data.result.image, "base64");
                        sticker.name = "quote.webp";
                        await client.sendMessage(message.peerId, { file: sticker, replyTo: reply.id });
                        if (typeof message.delete === "function") await message.delete({ revoke: true }).catch(() => {});
                        return;
                    }
                }
            } catch {}

            if (typeof message.edit === "function") {
                await message.edit({ text: "❌ **Quotly Unavailable:** Render backends did not respond in time." }).catch(() => {});
            }
        }
    });
}
