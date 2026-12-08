import { Button } from "telegram/tl/custom/button";
import { HelpDocRecord, HelpSection } from "./help.types";

export const MATRIX_ROWS = 7;
export const MATRIX_COLS = 3;
export const MATRIX_PAGE_SIZE = MATRIX_ROWS * MATRIX_COLS;

export function escapeTgText(raw: string): string {
    return String(raw || "")
        .replace(/([_*\[\]`])/g, "\\$1");
}

export function buildMatrixButtons(params: {
    section: HelpSection;
    page: number;
    totalPages: number;
    slots: Array<HelpDocRecord | null>;
    itemPrefix: string;
    pagePrefix: string;
    backCallback: string;
}): ReturnType<typeof Button.inline>[][] {
    const safePage = Math.max(0, params.page);
    const totalPages = Math.max(1, params.totalPages);
    const rows: ReturnType<typeof Button.inline>[][] = [];

    for (let r = 0; r < MATRIX_ROWS; r++) {
        const row: ReturnType<typeof Button.inline>[] = [];
        for (let c = 0; c < MATRIX_COLS; c++) {
            const idx = r * MATRIX_COLS + c;
            const doc = params.slots[idx] || null;
            if (doc) {
                row.push(
                    Button.inline(
                        doc.displayName,
                        Buffer.from(`${params.itemPrefix}:${doc.docId}:${safePage}`)
                    )
                );
            } else {
                row.push(Button.inline("Empty", Buffer.from("help:noop")));
            }
        }
        rows.push(row);
    }

    const prevData = safePage > 0 ? `${params.pagePrefix}:${safePage - 1}` : "help:noop";
    const nextData = safePage + 1 < totalPages ? `${params.pagePrefix}:${safePage + 1}` : "help:noop";
    rows.push([
        Button.inline("⬅️ Previous", Buffer.from(prevData)),
        Button.inline("Next ➡️", Buffer.from(nextData))
    ]);

    rows.push([Button.inline("🔙 Back", Buffer.from(params.backCallback))]);

    return rows;
}

