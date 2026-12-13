import { Api } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { logger } from "../../core/logger";
import {
    buildBotAddToGroupDeepLink,
    buildBotStartDeepLink,
    resolveBotUsername
} from "../../telegram/bot/links";
import { BotMessageContext } from "../../telegram/types";

export const GROUP_START_TEMPLATE = [
    "Hello, {first_name} 💕",
    "",
    "Start a DM to use all the features."
].join("\n");

const MAX_FIRST_NAME_LENGTH = 64;

/**
 * Converts ASCII letters (A-Z, a-z) and digits (0-9) into Unicode
 * Mathematical Monospace characters while preserving emojis and non-Latin scripts.
 */
export function toMathematicalMonospace(input: string): string {
    let out = "";
    for (const char of input) {
        const code = char.codePointAt(0);
        if (code === undefined) continue;

        if (code >= 0x41 && code <= 0x5a) {
            out += String.fromCodePoint(0x1d670 + (code - 0x41));
        } else if (code >= 0x61 && code <= 0x7a) {
            out += String.fromCodePoint(0x1d68a + (code - 0x61));
        } else if (code >= 0x30 && code <= 0x39) {
            out += String.fromCodePoint(0x1d7f6 + (code - 0x30));
        } else {
            out += char;
        }
    }
    return out;
}

/**
 * Sanitizes a user-provided Telegram first name so control characters, newlines,
 * or quote delimiter tokens cannot break message formatting.
 */
export function sanitizeGroupStartFirstName(rawFirstName?: string): string {
    const cleaned = String(rawFirstName || "")
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/\{\/?q\}|[«»]/g, "")
        .replace(/\s+/g, " ")
        .trim();

    if (!cleaned) {
        return "there";
    }

    const codePoints = Array.from(cleaned);
    if (codePoints.length > MAX_FIRST_NAME_LENGTH) {
        return codePoints.slice(0, MAX_FIRST_NAME_LENGTH).join("").trim() || "there";
    }

    return cleaned;
}

export interface GroupStartScreen {
    text: string;
    entities: Api.TypeMessageEntity[];
    buttons: ReturnType<typeof Button.url>[][];
}

export function buildGroupStartResponse(params: {
    firstName?: string;
    botUsername?: string;
}): GroupStartScreen {
    const safeName = sanitizeGroupStartFirstName(params.firstName);
    const renderedPlain = GROUP_START_TEMPLATE.replace("{first_name}", safeName);
    const text = toMathematicalMonospace(renderedPlain);

    const entities: Api.TypeMessageEntity[] =
        text.length > 0 ? [new Api.MessageEntityBlockquote({ offset: 0, length: text.length })] : [];

    const username = resolveBotUsername(params.botUsername);
    const buttons = [
        [
            Button.url("➕ Add", buildBotAddToGroupDeepLink(username, "true")),
            Button.url("💬 Start DM", buildBotStartDeepLink(username, "start"))
        ]
    ];

    return { text, entities, buttons };
}

export async function handleGroupStart(ctx: BotMessageContext): Promise<void> {
    if (!ctx.isGroupChat || ctx.isPrivateChat || ctx.isChannelChat) {
        return;
    }

    const { text, entities, buttons } = buildGroupStartResponse({
        firstName: ctx.senderFirstName
    });

    await ctx.bot
        .sendMessage(ctx.replyTarget, {
            message: text,
            formattingEntities: entities,
            parseMode: undefined,
            buttons,
            replyTo: ctx.message?.id
        })
        .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            logger.warn("menus_start", "group_start_failed", { message: msg });
        });
}
