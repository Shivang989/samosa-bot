import { Api, TelegramClient } from "telegram";
import { MongoStore } from "../../data/mongo/client";
import { SpeedEngine } from "../../speed/engine";
import { UserCommandPayload } from "../../telegram/types";

export interface AssistSticker {
    userId: string;
    packShortName: string;
    packTitle: string;
    documentId: string;
    accessHash: string;
    fileReference: string;
    emoji: string;
    format: "webp" | "tgs" | "webm";
    categories: string[];
    cooldownUntil?: Date | null;
    lastUsedAt?: Date | null;
    lastSentToPeer?: string | null;
}

export const STICKER_CATEGORY_TAXONOMY: Record<string, string[]> = {
    laughter_humor: ["😂", "🤣", "😆", "😹", "😄", "😁", "💀", "☠️", "🤪", "😜", "😝"],
    happiness_joy: ["😊", "😃", "🙂", "🥰", "😍", "🤩", "✨", "🌟", "😺"],
    sadness_sympathy: ["😢", "😭", "😔", "😞", "😟", "💔", "🥹", "😿", "🫂", "🥀", "☹️"],
    confusion_surprise: ["🤔", "🤨", "🧐", "😳", "😱", "😮", "😲", "❓", "❔", "😵‍💫", "👀", "🤯", "🙃"],
    agreement_approval: ["👍", "🤝", "💯", "✅", "🫡", "👌", "🙌", "🔥", "☑️", "💪"],
    disagreement_frustration: ["👎", "😡", "🤬", "😤", "🤦", "🤦‍♂️", "🤦‍♀️", "❌", "🚫", "💢", "😠"],
    sarcasm_teasing: ["😏", "🙄", "😒", "🤡", "🤭", "💅", "😌"],
    greeting_thanks: ["👋", "🙏", "🤗", "🫶", "✌️", "🖐️", "✋"],
    celebration_encouragement: ["🥳", "🎉", "🎊", "🔥", "💪", "🏆", "👏", "🚀", "🥂", "🍾"],
    affection_warmth: ["❤️", "🧡", "💛", "💚", "💙", "💜", "💕", "💖", "💗", "💓", "😘", "💋"],
    tired_chill: ["😴", "🥱", "😪", "😎", "☕", "🛌"]
};

export function classifyStickerSemantics(emoji: string, packTitle: string = ""): string[] {
    const categories = new Set<string>();
    const cleanEmoji = (emoji || "").trim();

    for (const [category, emojiList] of Object.entries(STICKER_CATEGORY_TAXONOMY)) {
        for (const candidate of emojiList) {
            if (cleanEmoji.includes(candidate)) categories.add(category);
        }
    }

    const lowerTitle = packTitle.toLowerCase();
    if (/funny|meme|lol|laugh|comedy|dank/.test(lowerTitle)) categories.add("laughter_humor");
    if (/sad|cry|depress|emo|pain/.test(lowerTitle)) categories.add("sadness_sympathy");
    if (/love|cute|couple|heart|sweet/.test(lowerTitle)) categories.add("affection_warmth");
    if (/rage|angry|mad|fight/.test(lowerTitle)) categories.add("disagreement_frustration");
    if (/smug|sarcas|teas|troll/.test(lowerTitle)) categories.add("sarcasm_teasing");
    if (/party|celebrat|hype|win/.test(lowerTitle)) categories.add("celebration_encouragement");
    if (categories.size === 0) categories.add("general_reaction");

    return Array.from(categories);
}

export function detectStickerFormat(mimeType?: string): "webp" | "tgs" | "webm" | null {
    const mime = (mimeType || "").toLowerCase();
    if (mime === "application/x-tgsticker") return "tgs";
    if (mime === "video/webm") return "webm";
    if (mime === "image/webp" || mime === "image/png" || mime === "image/jpeg") return "webp";
    return null;
}
async function resolveStickerSetInput(
    message: any,
    rawArg?: string
): Promise<{ input: Api.TypeInputStickerSet; shortNameHint?: string } | null> {
    if (rawArg) {
        const clean = rawArg.trim();
        const urlMatch = clean.match(/(?:t\.me\/addstickers\/|tg:\/\/addstickers\?set=)([a-zA-Z0-9_]+)/i);
        if (urlMatch?.[1]) {
            return { input: new Api.InputStickerSetShortName({ shortName: urlMatch[1] }), shortNameHint: urlMatch[1] };
        }
        if (/^[a-zA-Z0-9_]{3,64}$/.test(clean) && !["add", "list", "info", "del", "remove"].includes(clean.toLowerCase())) {
            return { input: new Api.InputStickerSetShortName({ shortName: clean }), shortNameHint: clean };
        }
    }

    const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;
    const doc = reply?.media?.document || reply?.document || reply?.sticker;
    if (doc && Array.isArray(doc.attributes)) {
        for (const attr of doc.attributes) {
            if (attr instanceof Api.DocumentAttributeSticker || attr.className === "DocumentAttributeSticker") {
                if (attr.stickerset instanceof Api.InputStickerSetShortName) {
                    return { input: attr.stickerset, shortNameHint: attr.stickerset.shortName };
                }
                if (attr.stickerset) return { input: attr.stickerset };
            }
        }
    }
    return null;
}

async function handleAssistPackCommand(message: any, client: TelegramClient, userId: string, args: string[]): Promise<void> {
    const command = args[0].toLowerCase();
    const subOrArg = args[1]?.trim();
    const secondArg = args[2]?.trim();
    const packsCol = MongoStore.collections.vault.db.collection("assist_packs");
    const stickersCol = MongoStore.collections.vault.db.collection("assist_stickers");

    if (command === ".assistpack" && subOrArg?.toLowerCase() === "list") {
        const packs = await packsCol.find({ userId }).sort({ createdAt: -1 }).toArray();
        if (packs.length === 0) {
            await message.edit({ text: "📦 **Assist Sticker Packs:** `0 configured`\nUse `.assistpack add <pack_link_or_name>` or reply to a sticker." }).catch(() => {});
            return;
        }
        const total = await stickersCol.countDocuments({ userId });
        const cooling = await stickersCol.countDocuments({ userId, cooldownUntil: { $gt: new Date() } });
        const lines = packs.map((p: any, idx: number) => `${idx + 1}. **${p.title}** (\`${p.shortName}\`) — \`${p.count}\` stickers`);
        await message.edit({
            text: [
                `📦 **Your Assist Sticker Packs (${packs.length})**`,
                `━━━━━━━━━━━━━━━━━━━━━`,
                ...lines,
                `━━━━━━━━━━━━━━━━━━━━━`,
                `🎯 **Total:** \`${total}\` | 🟢 **Ready:** \`${Math.max(0, total - cooling)}\` | ⏳ **Cooling:** \`${cooling}\``
            ].join("\n")
        }).catch(() => {});
        return;
    }

    const isDelete = command === ".assistpackdlt" || (command === ".assistpack" && ["del", "delete", "remove"].includes(subOrArg?.toLowerCase() || ""));
    if (isDelete) {
        const targetArg = command === ".assistpackdlt" ? subOrArg : secondArg;
        const resolved = await resolveStickerSetInput(message, targetArg);
        let shortName = resolved?.shortNameHint || null;
        if (!shortName && resolved?.input) {
            const setRes: any = await client.invoke(new Api.messages.GetStickerSet({ stickerset: resolved.input, hash: 0 })).catch(() => null);
            shortName = setRes?.set?.shortName || null;
        }
        if (!shortName) {
            await message.edit({ text: "⚠️ **Usage:** `.assistpack del <pack_link_or_name>` or reply to a sticker." }).catch(() => {});
            return;
        }
        const delStickers = await stickersCol.deleteMany({ userId, packShortName: shortName });
        const delPack = await packsCol.deleteOne({ userId, shortName });
        await message.edit({
            text: delPack.deletedCount || delStickers.deletedCount
                ? `🗑️ **Pack Removed:** \`${shortName}\` (\`${delStickers.deletedCount}\` stickers cleared)`
                : `⚠️ **Pack \`${shortName}\` not found in your collection.**`
        }).catch(() => {});
        return;
    }
    const importArg = subOrArg?.toLowerCase() === "add" ? secondArg : subOrArg;
    const resolved = await resolveStickerSetInput(message, importArg);
    if (!resolved) {
        const packCount = await packsCol.countDocuments({ userId });
        const stickerCount = await stickersCol.countDocuments({ userId });
        await message.edit({
            text: [
                `📦 **Samosa Assist Sticker Pack Manager**`,
                `━━━━━━━━━━━━━━━━━━━━━`,
                `📊 **Collection:** \`${packCount}\` pack(s) (\`${stickerCount}\` stickers)`,
                `• \`.assistpack add <link_or_name>\` — Import or refresh pack`,
                `• \`.assistpack\` (reply to sticker) — Import replied sticker's pack`,
                `• \`.assistpack list\` — List imported packs & cooldowns`,
                `• \`.assistpack del <name>\` or \`.assistpackdlt\` — Remove pack`
            ].join("\n")
        }).catch(() => {});
        return;
    }

    await message.edit({ text: "🔍 **Fetching and categorizing sticker pack...**" }).catch(() => {});
    try {
        const setRes: any = await client.invoke(new Api.messages.GetStickerSet({ stickerset: resolved.input, hash: 0 }));
        const documents: any[] = setRes?.documents || [];
        const shortName: string = setRes?.set?.shortName || resolved.shortNameHint || "";
        const packTitle: string = setRes?.set?.title || shortName;
        if (!shortName || documents.length === 0) {
            await message.edit({ text: "❌ **Pack is empty, inaccessible, or invalid.**" }).catch(() => {});
            return;
        }

        const emojiMap = new Map<string, string>();
        for (const packEntry of setRes?.packs || []) {
            for (const docId of packEntry?.documents || []) {
                const key = docId.toString();
                emojiMap.set(key, `${emojiMap.get(key) || ""}${packEntry.emoticon || "✨"}`);
            }
        }

        const bulkOps: any[] = [];
        const validDocIds: string[] = [];
        const allCategories = new Set<string>();
        let skippedCount = 0;
        const now = new Date();

        for (const doc of documents) {
            const format = detectStickerFormat(doc?.mimeType);
            if (!doc?.id || !doc?.accessHash || !format) { skippedCount++; continue; }
            const docId = doc.id.toString();
            let attrEmoji = "";
            for (const attr of doc.attributes || []) {
                if ((attr instanceof Api.DocumentAttributeSticker || attr.className === "DocumentAttributeSticker") && attr.alt) {
                    attrEmoji = attr.alt;
                    break;
                }
            }
            const combinedEmoji = attrEmoji || emojiMap.get(docId) || "✨";
            const categories = classifyStickerSemantics(combinedEmoji, packTitle);
            categories.forEach((c) => allCategories.add(c));
            validDocIds.push(docId);

            bulkOps.push({
                updateOne: {
                    filter: { userId, documentId: docId },
                    update: {
                        $set: {
                            userId, packShortName: shortName, packTitle, documentId: docId,
                            accessHash: doc.accessHash.toString(),
                            fileReference: doc.fileReference ? Buffer.from(doc.fileReference).toString("base64") : "",
                            emoji: combinedEmoji, format, categories
                        },
                        $setOnInsert: { cooldownUntil: null, lastUsedAt: null, lastSentToPeer: null, createdAt: now }
                    },
                    upsert: true
                }
            });
        }

        if (validDocIds.length === 0) {
            await message.edit({ text: `❌ **No supported stickers found in \`${shortName}\`.**` }).catch(() => {});
            return;
        }

        await stickersCol.bulkWrite(bulkOps, { ordered: false });
        await stickersCol.deleteMany({ userId, packShortName: shortName, documentId: { $nin: validDocIds } });
        await packsCol.updateOne(
            { userId, shortName },
            {
                $set: { userId, shortName, title: packTitle, count: validDocIds.length, skippedCount, categories: Array.from(allCategories), updatedAt: now },
                $setOnInsert: { createdAt: now }
            },
            { upsert: true }
        );

        await message.edit({
            text: [
                `✅ **Sticker Pack Imported & Indexed**`,
                `━━━━━━━━━━━━━━━━━━━━━`,
                `📦 **Title:** \`${packTitle}\` (\`${shortName}\`)`,
                `🔢 **Indexed:** \`${validDocIds.length}\` (Skipped: \`${skippedCount}\`)`,
                `🏷️ **Categories:** \`${Array.from(allCategories).slice(0, 5).join(", ")}\``
            ].join("\n")
        }).catch(() => {});
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await message.edit({ text: `❌ **Failed to import sticker pack:** \`${msg}\`` }).catch(() => {});
    }
}

export function registerAssistPackCommands(): void {
    SpeedEngine.registerCommand({
        name: ".assistpack",
        aliases: [".assistpackdlt"],
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Import, inspect, list, or delete personal Assist sticker packs",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            await handleAssistPackCommand(message, client, identity.userId, ctx.input.args);
        }
    });
}
