import bigInt from "big-integer";
import { Api } from "telegram";

export const MAX_TELEGRAM_TEXT_LENGTH = 4096;
export const MAX_TELEGRAM_CAPTION_LENGTH = 1024;

export interface DmStartTagContext {
    userId: string;
    firstName: string;
    username?: string;
    isConnected: boolean;
}

export interface RenderedDmStartText {
    text: string;
    entities: Api.TypeMessageEntity[];
}

export interface TextValidationResult {
    valid: boolean;
    reason?: string;
}

const TAG_PAIR_REGEX = /\{(b|c|q)\}([\s\S]*?)\{\/\1\}/g;
const ANY_FORMAT_TOKEN_REGEX = /\{\/?(?:b|c|q)\}/g;

function sanitizeUserValue(raw: string): string {
    return (raw || "")
        .replace(/\{\/?(?:b|c|q)\}/gi, "")
        .replace(/\{(mention|first_name|id|username|status)\}/gi, "");
}

export function validateDmStartText(rawInput: string): TextValidationResult {
    const text = (rawInput || "").trim();
    if (!text) {
        return {
            valid: false,
            reason: "Message text cannot be empty. Send your greeting text or `/default`."
        };
    }

    if (text.length > MAX_TELEGRAM_TEXT_LENGTH) {
        return {
            valid: false,
            reason: `Message exceeds Telegram's ${MAX_TELEGRAM_TEXT_LENGTH}-character limit (${text.length} characters).`
        };
    }

    // Verify balanced, non-nested, non-empty {b}...{/b}, {c}...{/c}, {q}...{/q} tags
    const openRegex = /\{(\/?)(b|c|q)\}/g;
    let openTag: string | null = null;
    let openContentStart = 0;
    let match: RegExpExecArray | null;

    while ((match = openRegex.exec(text)) !== null) {
        const isClosing = match[1] === "/";
        const tagName = match[2];

        if (!isClosing) {
            if (openTag !== null) {
                return {
                    valid: false,
                    reason: `Nested or unclosed \`{${openTag}}\` tag detected before \`{${tagName}}\`. Close \`{/${openTag}}\` first.`
                };
            }
            openTag = tagName;
            openContentStart = match.index + match[0].length;
        } else {
            if (openTag !== tagName) {
                return {
                    valid: false,
                    reason: openTag
                        ? `Mismatched closing tag \`{/${tagName}}\` while \`{${openTag}}\` is open.`
                        : `Unexpected closing tag \`{/${tagName}}\` with no matching opening tag.`
                };
            }
            const inner = text.slice(openContentStart, match.index);
            if (!inner.trim()) {
                return {
                    valid: false,
                    reason: `Empty formatting tag \`{${tagName}}{/${tagName}}\` is not allowed.`
                };
            }
            openTag = null;
        }
    }

    if (openTag !== null) {
        return {
            valid: false,
            reason: `Unclosed formatting tag \`{${openTag}}\`. Add \`{/${openTag}}\` to close it.`
        };
    }

    const preview = renderDmStartText(text, {
        userId: "100000000",
        firstName: "SampleUser",
        username: "sampleuser",
        isConnected: false
    });

    if (preview.text.length > MAX_TELEGRAM_TEXT_LENGTH) {
        return {
            valid: false,
            reason: `Rendered message exceeds Telegram's ${MAX_TELEGRAM_TEXT_LENGTH}-character limit.`
        };
    }

    return { valid: true };
}

export function renderDmStartText(template: string, ctx: DmStartTagContext): RenderedDmStartText {
    const safeFirstName = sanitizeUserValue((ctx.firstName || "User").trim()) || "User";
    const safeId = sanitizeUserValue(String(ctx.userId || "").trim());
    const cleanUsername = sanitizeUserValue((ctx.username || "").trim()).replace(/^@+/, "");
    const safeUsername = cleanUsername ? `@${cleanUsername}` : "None";
    const safeStatus = ctx.isConnected ? "Connected" : "Disconnected";

    // Step 1: Replace scalar tags except {mention}, tracking mention positions
    const withScalars = template
        .replace(/\{first_name\}/g, safeFirstName)
        .replace(/\{id\}/g, safeId)
        .replace(/\{username\}/g, safeUsername)
        .replace(/\{status\}/g, safeStatus);

    // Step 2: Parse formatting tags {b}, {c}, {q} and {mention} into clean text + exact UTF-16 entities
    let outputText = "";
    const entities: Api.TypeMessageEntity[] = [];

    const appendSegmentWithMentions = (segment: string) => {
        const parts = segment.split("{mention}");
        for (let i = 0; i < parts.length; i++) {
            outputText += parts[i];
            if (i < parts.length - 1) {
                const offset = outputText.length;
                outputText += safeFirstName;
                const length = safeFirstName.length;
                if (length > 0 && /^\d+$/.test(ctx.userId)) {
                    entities.push(
                        new Api.MessageEntityMentionName({
                            offset,
                            length,
                            userId: bigInt(ctx.userId)
                        })
                    );
                }
            }
        }
    };

    let cursor = 0;
    TAG_PAIR_REGEX.lastIndex = 0;
    let m: RegExpExecArray | null;

    while ((m = TAG_PAIR_REGEX.exec(withScalars)) !== null) {
        if (m.index > cursor) {
            appendSegmentWithMentions(withScalars.slice(cursor, m.index));
        }

        const tagType = m[1];
        const innerRaw = m[2];
        const blockStart = outputText.length;
        appendSegmentWithMentions(innerRaw);
        const blockLength = outputText.length - blockStart;

        if (blockLength > 0) {
            if (tagType === "b") {
                entities.push(new Api.MessageEntityBold({ offset: blockStart, length: blockLength }));
            } else if (tagType === "c") {
                entities.push(new Api.MessageEntityCode({ offset: blockStart, length: blockLength }));
            } else if (tagType === "q") {
                entities.push(new Api.MessageEntityBlockquote({ offset: blockStart, length: blockLength }));
            }
        }

        cursor = m.index + m[0].length;
    }

    if (cursor < withScalars.length) {
        appendSegmentWithMentions(withScalars.slice(cursor));
    }

    // Strip any stray tokens if malformed text ever bypassed validation
    outputText = outputText.replace(ANY_FORMAT_TOKEN_REGEX, "");

    const boundedEntities = entities.filter(
        (ent) => ent.offset >= 0 && ent.length > 0 && ent.offset + ent.length <= outputText.length
    );

    return {
        text: outputText,
        entities: boundedEntities
    };
}
