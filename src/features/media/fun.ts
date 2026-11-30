import { ResourceManager } from "../../core/resources";
import { Api } from "telegram";
import { SpeedExecutionContext } from "../../speed/dispatch";
import { SpeedEngine } from "../../speed/engine";
import { UserCommandPayload } from "../../telegram/types";

async function runSpeechCommand(ctx: SpeedExecutionContext, translateFirst: boolean): Promise<void> {
    const { message, client } = ctx.input.payload as UserCommandPayload;
    const args = ctx.input.args;
    const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;

    let targetLang = "en";
    let speechText = "";
    if (args[1] && /^[a-zA-Z]{2}$/.test(args[1])) {
        targetLang = args[1].toLowerCase();
        speechText = args.slice(2).join(" ").trim();
    } else {
        speechText = args.slice(1).join(" ").trim();
    }
    if (!speechText && reply?.text) {
        speechText = String(reply.text).trim();
    }

    if (!speechText) {
        if (typeof message.edit === "function") {
            await message.edit({ text: "ℹ️ **Usage:** `.say [lang] <text>` or `.tsay [lang] <text>` (or reply)" }).catch(() => {});
        }
        return;
    }

    if (typeof message.edit === "function") {
        await message.edit({ text: "🎙️ **Generating voice note...**" }).catch(() => {});
    }

    try {
        await client.invoke(new Api.messages.SetTyping({
            peer: message.peerId,
            action: new Api.SendMessageRecordAudioAction()
        })).catch(() => {});

        if (translateFirst) {
            const trRes = await fetch(
                `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(speechText)}`
            );
            if (trRes.ok) {
                const trData: any = await trRes.json();
                speechText = trData?.[0]?.map((s: any) => s[0]).join("") || speechText;
            }
        }

        const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&tl=${targetLang}&client=tw-ob&q=${encodeURIComponent(speechText.slice(0, 200))}`;
        const res = await fetch(ttsUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
        if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);

        const buffer: any = Buffer.from(await res.arrayBuffer());
        buffer.name = "voice.mp3";
        await ctx.timeTelegram(() =>
            client.sendFile(message.peerId, { file: buffer, voiceNote: true, replyTo: reply?.id })
        );
        if (typeof message.delete === "function") {
            await message.delete({ revoke: true }).catch(() => {});
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (typeof message.edit === "function") {
            await message.edit({ text: `❌ **Speech failed:** ${msg}` }).catch(() => {});
        }
    }
}
export function registerMediaFunCommands(): void {
    SpeedEngine.registerCommand({
        name: ".say",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Convert text into a Telegram voice note",
        handler: async (ctx) => runSpeechCommand(ctx, false)
    });

    SpeedEngine.registerCommand({
        name: ".tsay",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Translate text and send as a voice note",
        handler: async (ctx) => runSpeechCommand(ctx, true)
    });

    SpeedEngine.registerCommand({
        name: ".tr",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Translate replied or inline text",
        handler: async (ctx) => {
            const { message } = ctx.input.payload as UserCommandPayload;
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
            const targetLang = (ctx.input.args[1] || "en").toLowerCase();
            const textToTranslate = reply?.text || ctx.input.args.slice(2).join(" ").trim();

            if (!textToTranslate) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "ℹ️ **Usage:** Reply to text with `.tr <lang_code>` (e.g. `.tr en`, `.tr hi`)" }).catch(() => {});
                }
                return;
            }

            try {
                const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(textToTranslate)}`;
                const res = await fetch(url);
                const data: any = await res.json();
                const translated = data?.[0]?.map((item: any) => item[0]).join("") || "";
                if (typeof message.edit === "function") {
                    await message.edit({
                        text: `🌐 **Translation [${targetLang.toUpperCase()}]:**\n━━━━━━━━━━━━━━━━━━━━━\n${translated}`
                    }).catch(() => {});
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                if (typeof message.edit === "function") {
                    await message.edit({ text: `❌ **Translation failed:** ${msg}` }).catch(() => {});
                }
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".pat",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Send an animated head-pat GIF",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
            const sender: any = reply && typeof reply.getSender === "function" ? await reply.getSender().catch(() => null) : null;
            const targetName = sender?.firstName || "you";

            let gifUrl = "";
            for (const endpoint of ["https://api.waifu.pics/sfw/pat", "https://nekos.best/api/v2/pat"]) {
                try {
                    const res = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
                    if (res.ok) {
                        const data: any = await res.json();
                        gifUrl = data?.url || data?.results?.[0]?.url || "";
                        if (gifUrl) break;
                    }
                } catch {}
            }

            if (gifUrl) {
                try {
                    const gifRes = await fetch(gifUrl, { signal: AbortSignal.timeout(8000) });
                    if (gifRes.ok) {
                        const buf: any = Buffer.from(await gifRes.arrayBuffer());
                        buf.name = "pat.gif";
                        await client.sendMessage(message.peerId, { file: buf, message: `🐾 *Pats ${targetName} gently*`, replyTo: reply?.id });
                        if (typeof message.delete === "function") await message.delete({ revoke: true }).catch(() => {});
                        return;
                    }
                } catch {}
            }

            if (typeof message.edit === "function") {
                await message.edit({ text: `(づ｡◕‿‿◕｡)づ *pats ${targetName} gently on the head*` }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".draw",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Generate AI artwork from a prompt",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const prompt = ctx.input.args.slice(1).join(" ").trim();
            if (!prompt) {
                if (typeof message.edit === "function") await message.edit({ text: "ℹ️ **Usage:** `.draw <description>`" }).catch(() => {});
                return;
            }
            if (typeof message.edit === "function") await message.edit({ text: "🎨 **Rendering artwork...**" }).catch(() => {});
            try {
                const seed = Math.floor(Math.random() * 1_000_000);
                const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?seed=${seed}&width=768&height=768&nologo=true`;
                const res = await ResourceManager.runBackground("media_draw", (sig) => fetch(url, { signal: sig }), { timeoutMs: 20_000, deferOnPressure: true });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const buf: any = Buffer.from(await res.arrayBuffer());
                buf.name = "draw.jpg";
                await client.sendMessage(message.peerId, { file: buf, message: `🎨 **Prompt:** _"${prompt}"_` });
                if (typeof message.delete === "function") await message.delete({ revoke: true }).catch(() => {});
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                if (typeof message.edit === "function") await message.edit({ text: `❌ **Draw Failed:** ${msg}` }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".game",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Launch an interactive Telegram arcade game or animated dice",
        handler: async (ctx) => {
            const { message, client } = ctx.input.payload as UserCommandPayload;
            const subType = (ctx.input.args[1] || "").toLowerCase();
            const resolvedPeer = await client.getInputEntity(message.peerId);

            if (!subType || subType === "arcade") {
                for (const botUser of ["gamebot", "gamee"]) {
                    try {
                        const botEntity = await client.getInputEntity(botUser);
                        const results: any = await client.invoke(
                            new Api.messages.GetInlineBotResults({ bot: botEntity, peer: resolvedPeer, query: "", offset: "" })
                        );
                        if (results?.results?.length > 0) {
                            const chosen = results.results[Math.floor(Math.random() * results.results.length)];
                            await client.invoke(new Api.messages.SendInlineBotResult({
                                peer: resolvedPeer,
                                queryId: results.queryId,
                                id: chosen.id,
                                randomId: BigInt(Math.floor(Math.random() * 1_000_000_000)) as any
                            }));
                            if (typeof message.delete === "function") await message.delete({ revoke: true }).catch(() => {});
                            return;
                        }
                    } catch {}
                }
            }

            const diceMap: Record<string, string> = { dice: "🎲", dart: "🎯", basket: "🏀", football: "⚽", bowl: "🎳", slot: "🎰" };
            const emoticon = diceMap[subType] || "🎰";
            try {
                await client.invoke(new Api.messages.SendMedia({
                    peer: resolvedPeer,
                    media: new Api.InputMediaDice({ emoticon }),
                    message: "",
                    randomId: BigInt(Math.floor(Math.random() * 1_000_000_000)) as any
                }));
                if (typeof message.delete === "function") await message.delete({ revoke: true }).catch(() => {});
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                if (typeof message.edit === "function") await message.edit({ text: `❌ **Game failed:** ${msg}` }).catch(() => {});
            }
        }
    });
}
