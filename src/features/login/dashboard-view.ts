import { Api } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { SessionHealthAssessment } from "./session-health";

export interface ManageDashboardViewParams {
    firstName: string;
    lastConnectDisplay: string;
    health: SessionHealthAssessment;
    latencyDisplay: string;
    nonce: string;
    statusBanner?: string;
}

export interface RenderedManageDashboard {
    rawTemplate: string;
    text: string;
    entities: Api.TypeMessageEntity[];
    buttons: ReturnType<typeof Button.inline>[][];
}

const QUOTE_BLOCK_REGEX = /\{q\}([\s\S]*?)\{\/q\}/g;

/**
 * Parses `{q}...{/q}` quote markers into clean display text and exact UTF-16
 * Telegram `MessageEntityBlockquote` entities.
 */
export function renderQuotedBlocks(template: string): {
    text: string;
    entities: Api.TypeMessageEntity[];
} {
    let text = "";
    const entities: Api.TypeMessageEntity[] = [];
    let cursor = 0;

    QUOTE_BLOCK_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = QUOTE_BLOCK_REGEX.exec(template)) !== null) {
        if (match.index > cursor) {
            text += template.slice(cursor, match.index);
        }
        const inner = match[1];
        const offset = text.length;
        text += inner;
        const length = inner.length;
        if (length > 0) {
            entities.push(new Api.MessageEntityBlockquote({ offset, length }));
        }
        cursor = match.index + match[0].length;
    }

    if (cursor < template.length) {
        text += template.slice(cursor);
    }

    text = text.replace(/\{\/?q\}/g, "");
    return { text, entities };
}

export function buildManageSessionDashboard(
    params: ManageDashboardViewParams
): RenderedManageDashboard {
    const safeName = (params.firstName || "User")
        .replace(/\{\/?q\}/gi, "")
        .trim() || "User";

    const lines: string[] = [
        "ㅤㅤㅤㅤㅤㅤㅤㅤㅤDASHBOARD",
        "━━━━━━━━━━━━━━━━━━━━━",
        "",
        `• 👤 User: ${safeName}`,
        "",
        `• {q}🕒 Last Connect: ${params.lastConnectDisplay}{/q}`,
        "",
        `• ${params.health.emoji} ${params.health.label}`
    ];

    if (params.health.grade === "Bad" && params.health.diagnosticHint) {
        lines.push(`  ↳ ${params.health.diagnosticHint}`);
    }

    lines.push(
        "",
        `• {q}🏓 Latency: ${params.latencyDisplay}{/q}`,
        "",
        "{q}⚙️ Options below:{/q}"
    );

    if (params.statusBanner) {
        lines.push("", params.statusBanner);
    }

    const rawTemplate = lines.join("\n");
    const { text, entities } = renderQuotedBlocks(rawTemplate);

    const buttons: ReturnType<typeof Button.inline>[][] = [
        [
            Button.inline("🔄 Restart", Buffer.from(`session_restart:${params.nonce}`)),
            Button.inline("🔌 Disconnect", Buffer.from(`session_terminate:${params.nonce}`))
        ],
        [Button.inline("⬅️ Back", Buffer.from("menu_home"))]
    ];

    return {
        rawTemplate,
        text,
        entities,
        buttons
    };
}
