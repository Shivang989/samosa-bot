import { Collection, Db } from "mongodb";
import { MongoStore } from "../../../data/mongo/client";
import {
    HelpAuditLogDoc,
    HelpCategoryDoc,
    HelpCommandDoc,
    HelpGuideDoc,
    HelpMediaDoc,
    HelpRevisionDoc,
    HelpTranslationDoc,
    HelpTutorialDoc,
    HelpUserPreferenceDoc
} from "./types";

export interface HelpMongoCollections {
    categories: Collection<HelpCategoryDoc>;
    commands: Collection<HelpCommandDoc>;
    guides: Collection<HelpGuideDoc>;
    translations: Collection<HelpTranslationDoc>;
    tutorials: Collection<HelpTutorialDoc>;
    media: Collection<HelpMediaDoc>;
    revisions: Collection<HelpRevisionDoc>;
    auditLogs: Collection<HelpAuditLogDoc>;
    userPrefs: Collection<HelpUserPreferenceDoc>;
}

let customDbOverride: Db | null = null;

export function setHelpDbForTests(db: Db | null): void {
    customDbOverride = db;
}

export class HelpStorageUnavailableError extends Error {
    public readonly code = "HELP_DB_UNAVAILABLE";
    constructor(message = "Help Center database is currently unavailable.") { super(message); this.name = "HelpStorageUnavailableError"; }
}
export function isHelpDbAvailable(): boolean { return Boolean(customDbOverride) || MongoStore.isPrimaryConnected(); }
function resolveDb(): Db {
    if (customDbOverride) return customDbOverride;
    if (!MongoStore.isPrimaryConnected()) throw new HelpStorageUnavailableError();
    return MongoStore.collections.vault.db;
}

export function getHelpCollections(): HelpMongoCollections {
    const db = resolveDb();
    return {
        categories: db.collection<HelpCategoryDoc>("help_categories"),
        commands: db.collection<HelpCommandDoc>("help_commands"),
        guides: db.collection<HelpGuideDoc>("help_guides"),
        translations: db.collection<HelpTranslationDoc>("help_translations"),
        tutorials: db.collection<HelpTutorialDoc>("help_tutorials"),
        media: db.collection<HelpMediaDoc>("help_media"),
        revisions: db.collection<HelpRevisionDoc>("help_revisions"),
        auditLogs: db.collection<HelpAuditLogDoc>("help_audit_logs"),
        userPrefs: db.collection<HelpUserPreferenceDoc>("help_user_prefs")
    };
}

export async function ensureHelpIndexes(): Promise<void> {
    const cols = getHelpCollections();
    await Promise.all([
        cols.categories.createIndex({ categoryId: 1 }, { unique: true }).catch(() => {}),
        cols.categories.createIndex({ status: 1, order: 1 }).catch(() => {}),
        cols.commands.createIndex({ commandKey: 1 }, { unique: true }).catch(() => {}),
        cols.commands.createIndex({ categoryId: 1, status: 1 }).catch(() => {}),
        cols.commands.createIndex({ aliases: 1 }).catch(() => {}),
        cols.commands.createIndex({ tags: 1 }).catch(() => {}),
        cols.guides.createIndex({ guideId: 1 }, { unique: true }).catch(() => {}),
        cols.guides.createIndex({ relatedCommandKey: 1, status: 1 }).catch(() => {}),
        cols.translations
            .createIndex({ entityType: 1, entityId: 1, languageCode: 1 }, { unique: true })
            .catch(() => {}),
        cols.tutorials.createIndex({ tutorialId: 1 }, { unique: true }).catch(() => {}),
        cols.tutorials.createIndex({ relatedCommandKey: 1, status: 1 }).catch(() => {}),
        cols.media.createIndex({ mediaId: 1 }, { unique: true }).catch(() => {}),
        cols.revisions.createIndex({ entityType: 1, entityId: 1, version: -1 }).catch(() => {}),
        cols.auditLogs.createIndex({ createdAt: -1 }).catch(() => {}),
        cols.userPrefs.createIndex({ userId: 1 }, { unique: true }).catch(() => {})
    ]);
}
