import { Collection, Db } from "mongodb";
import { MongoStore } from "../../data/mongo/client";
import { FaqBlockRecord, FaqQuestionRecord, HelpDocRecord } from "./help.types";

export class HelpStorageUnavailableError extends Error {
    constructor(message = "Documentation database is currently unavailable.") {
        super(message);
        this.name = "HelpStorageUnavailableError";
    }
}

export interface HelpCollectionsV2 {
    docs: Collection<HelpDocRecord>;
    faqs: Collection<FaqQuestionRecord>;
    faqBlocks: Collection<FaqBlockRecord>;
}

let customDbOverride: Db | null = null;

export function setHelpDbForTests(db: Db | null): void {
    customDbOverride = db;
}

export function resolveHelpDb(): Db {
    if (customDbOverride) return customDbOverride;
    try {
        return MongoStore.collections.vault.db;
    } catch {
        throw new HelpStorageUnavailableError();
    }
}

export function getHelpCollections(): HelpCollectionsV2 {
    const db = resolveHelpDb();
    return {
        docs: db.collection<HelpDocRecord>("help_docs_v2"),
        faqs: db.collection<FaqQuestionRecord>("help_faqs_v2"),
        faqBlocks: db.collection<FaqBlockRecord>("help_faq_blocks_v2")
    };
}

export async function ensureHelpIndexes(): Promise<void> {
    const cols = getHelpCollections();
    await Promise.all([
        cols.docs.createIndex({ docId: 1 }, { unique: true }).catch(() => {}),
        cols.docs.createIndex({ section: 1, page: 1, slot: 1 }, { unique: true }).catch(() => {}),
        cols.docs.createIndex({ section: 1, normalizedCommand: 1 }).catch(() => {}),
        cols.faqs.createIndex({ questionId: 1 }, { unique: true }).catch(() => {}),
        cols.faqs.createIndex({ createdAt: 1, questionId: 1 }).catch(() => {}),
        cols.faqBlocks.createIndex({ userId: 1 }, { unique: true }).catch(() => {})
    ]);
}

