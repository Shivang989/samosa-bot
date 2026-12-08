import crypto from "crypto";
import { getHelpCollections } from "./help.collections";
import { MATRIX_PAGE_SIZE } from "./help.matrix";
import { HelpDocRecord, HelpSection, HelpVideoRef } from "./help.types";

export function normalizeCommandName(raw: string): string {
    return String(raw || "")
        .trim()
        .replace(/^[/.#]+/, "")
        .toLowerCase();
}

export class HelpDocRepo {
    public static async listSectionDocs(
        section: HelpSection,
        includeDrafts = false
    ): Promise<HelpDocRecord[]> {
        const { docs } = getHelpCollections();
        const filter: Record<string, unknown> = { section };
        if (!includeDrafts) {
            filter.status = "PUBLISHED";
        }
        const rows = await docs.find(filter).toArray();
        return rows.sort((a, b) => (a.page !== b.page ? a.page - b.page : a.slot - b.slot));
    }

    public static async getMatrixPage(
        section: HelpSection,
        requestedPage: number,
        includeDrafts = false
    ): Promise<{
        page: number;
        totalPages: number;
        totalCount: number;
        slots: Array<HelpDocRecord | null>;
    }> {
        const all = await this.listSectionDocs(section, includeDrafts);
        const maxDocPage = all.reduce((max, d) => Math.max(max, d.page), 0);
        const docsOnMaxPage = all.filter((d) => d.page === maxDocPage).length;
        const computedTotalPages =
            all.length === 0
                ? 1
                : docsOnMaxPage >= MATRIX_PAGE_SIZE
                ? maxDocPage + 2
                : maxDocPage + 1;

        const safePage = Math.max(0, Math.min(requestedPage, computedTotalPages - 1));
        const slots: Array<HelpDocRecord | null> = Array.from({ length: MATRIX_PAGE_SIZE }, () => null);
        for (const doc of all) {
            if (doc.page === safePage && doc.slot >= 0 && doc.slot < MATRIX_PAGE_SIZE) {
                slots[doc.slot] = doc;
            }
        }
        return {
            page: safePage,
            totalPages: computedTotalPages,
            totalCount: all.length,
            slots
        };
    }

    public static async getById(docId: string): Promise<HelpDocRecord | null> {
        const { docs } = getHelpCollections();
        return docs.findOne({ docId });
    }

    public static async findByNormalizedCommand(normalizedCommand: string): Promise<{
        botPublished: HelpDocRecord | null;
        userbotPublished: HelpDocRecord | null;
        botDraft: HelpDocRecord | null;
        userbotDraft: HelpDocRecord | null;
    }> {
        const norm = normalizeCommandName(normalizedCommand);
        const { docs } = getHelpCollections();
        const matches = await docs.find({ normalizedCommand: norm }).toArray();
        return {
            botPublished: matches.find((d) => d.section === "bot" && d.status === "PUBLISHED") || null,
            userbotPublished: matches.find((d) => d.section === "userbot" && d.status === "PUBLISHED") || null,
            botDraft: matches.find((d) => d.section === "bot" && d.status !== "PUBLISHED") || null,
            userbotDraft: matches.find((d) => d.section === "userbot" && d.status !== "PUBLISHED") || null
        };
    }

    public static async addButton(section: HelpSection, rawDisplayName: string): Promise<HelpDocRecord> {
        const displayName = String(rawDisplayName || "").trim();
        if (!displayName) {
            throw new Error("Button name cannot be empty.");
        }
        const normalizedCommand = normalizeCommandName(displayName);
        if (!normalizedCommand) {
            throw new Error("Button name must contain a valid command identifier.");
        }

        const existing = await this.listSectionDocs(section, true);
        if (
            existing.some(
                (d) =>
                    d.displayName.toLowerCase() === displayName.toLowerCase() ||
                    d.normalizedCommand === normalizedCommand
            )
        ) {
            throw new Error(`Button "${displayName}" already exists in ${section === "bot" ? "Bot" : "Userbot"} documentation.`);
        }

        const occupied = new Set(existing.map((d) => `${d.page}:${d.slot}`));
        let targetPage = 0;
        let targetSlot = 0;
        let found = false;
        const maxPage = existing.reduce((m, d) => Math.max(m, d.page), 0);

        for (let p = 0; p <= maxPage + 1 && !found; p++) {
            for (let s = 0; s < MATRIX_PAGE_SIZE; s++) {
                if (!occupied.has(`${p}:${s}`)) {
                    targetPage = p;
                    targetSlot = s;
                    found = true;
                    break;
                }
            }
        }

        const now = new Date();
        const record: HelpDocRecord = {
            docId: `doc_${crypto.randomBytes(6).toString("hex")}`,
            section,
            displayName,
            normalizedCommand,
            explanation: "",
            video: null,
            page: targetPage,
            slot: targetSlot,
            status: "PUBLISHED",
            createdAt: now,
            updatedAt: now
        };

        const { docs } = getHelpCollections();
        await docs.insertOne(record);
        return record;
    }

    public static async updateExplanation(docId: string, explanation: string): Promise<HelpDocRecord | null> {
        const { docs } = getHelpCollections();
        const existing = await docs.findOne({ docId });
        if (!existing) return null;
        const updatedAt = new Date();
        await docs.updateOne(
            { docId },
            { $set: { explanation: String(explanation || "").trim(), status: "PUBLISHED", updatedAt } }
        );
        return { ...existing, explanation: String(explanation || "").trim(), status: "PUBLISHED", updatedAt };
    }

    public static async updateVideo(docId: string, video: HelpVideoRef | null): Promise<HelpDocRecord | null> {
        const { docs } = getHelpCollections();
        const existing = await docs.findOne({ docId });
        if (!existing) return null;
        const updatedAt = new Date();
        await docs.updateOne(
            { docId },
            { $set: { video, status: "PUBLISHED", updatedAt } }
        );
        return { ...existing, video, status: "PUBLISHED", updatedAt };
    }

    public static async deleteByName(section: HelpSection, rawName: string): Promise<HelpDocRecord | null> {
        const target = String(rawName || "").trim();
        if (!target) return null;
        const norm = normalizeCommandName(target);
        const existing = await this.listSectionDocs(section, true);
        const match = existing.find(
            (d) =>
                d.displayName.toLowerCase() === target.toLowerCase() ||
                (norm && d.normalizedCommand === norm)
        );
        if (!match) return null;
        const { docs } = getHelpCollections();
        await docs.deleteOne({ docId: match.docId });
        return match;
    }
}

