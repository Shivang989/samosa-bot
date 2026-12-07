import { MongoClient, Db, Collection } from "mongodb";
import { ensureResolvableDns, resolveMongoSrvUri } from "../../config/dns";
import { ENV } from "../../config/env";
import { DependencyHealth } from "../../core/common-types";
import { logger } from "../../core/logger";
import { ensureHelpIndexes } from "../../features/help/shared/collections";
import {
    UserMemoryDoc,
    ConversationTurnDoc,
    AssistPackDoc,
    AssistStickerDoc,
    AssistEventDoc,
    VaultNoteDoc,
    CloneBackupDoc,
    ChatWatcherDoc
} from "./models";

export interface MongoCollections {
    userMemories: Collection<UserMemoryDoc>;
    conversationTurns: Collection<ConversationTurnDoc>;
    assistPacks: Collection<AssistPackDoc>;
    assistStickers: Collection<AssistStickerDoc>;
    assistEvents: Collection<AssistEventDoc>;
    vault: Collection<VaultNoteDoc>;
    cloneBackups: Collection<CloneBackupDoc>;
    watchers: Collection<ChatWatcherDoc>;
}

class MongoManager {
    private primaryClient: MongoClient | null = null;
    private primaryDb: Db | null = null;
    private primaryCollections: MongoCollections | null = null;

    // Secondary MongoDB is strictly an unverified DR/backup target (never receives live dual-writes)
    private secondaryClient: MongoClient | null = null;
    private secondaryDb: Db | null = null;

    public async connectPrimary(uri: string = ENV.MONGO_PRIMARY_URI): Promise<void> {
        if (!uri) {
            throw new Error("CONFIG_ERROR: MONGO_PRIMARY_URI is required.");
        }
        if (this.primaryClient && this.primaryDb) {
            return;
        }

        ensureResolvableDns();
        const resolvedUri = await resolveMongoSrvUri(uri);

        const client = new MongoClient(resolvedUri, {
            maxPoolSize: 20,
            minPoolSize: 2,
            serverSelectionTimeoutMS: 10_000,
            socketTimeoutMS: 15_000
        });

        try {
            await client.connect();
            const db = client.db();
            this.primaryClient = client;
            this.primaryDb = db;

            this.primaryCollections = {
                userMemories: db.collection<UserMemoryDoc>("user_memories"),
                conversationTurns: db.collection<ConversationTurnDoc>("conversation_turns"),
                assistPacks: db.collection<AssistPackDoc>("assist_packs"),
                assistStickers: db.collection<AssistStickerDoc>("assist_stickers"),
                assistEvents: db.collection<AssistEventDoc>("assist_events"),
                vault: db.collection<VaultNoteDoc>("vault"),
                cloneBackups: db.collection<CloneBackupDoc>("clone_backups"),
                watchers: db.collection<ChatWatcherDoc>("watchers")
            };

            await this.ensureIndexes(this.primaryCollections);
            await ensureHelpIndexes().catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err);
                logger.warn("mongo", "help_indexes_warning", { message });
            });
            logger.info("mongo", "primary_connected");
        } catch (err) {
            this.primaryClient = null;
            this.primaryDb = null;
            this.primaryCollections = null;
            await client.close().catch(() => {});
            throw err;
        }
    }

    public async connectSecondaryBackup(uri: string = ENV.MONGO_SECONDARY_URI): Promise<void> {
        if (!uri) return;
        if (this.secondaryClient && this.secondaryDb) return;

        try {
            const resolvedSecondaryUri = await resolveMongoSrvUri(uri);
            this.secondaryClient = new MongoClient(resolvedSecondaryUri, {
                maxPoolSize: 5,
                minPoolSize: 0,
                serverSelectionTimeoutMS: 8_000,
                socketTimeoutMS: 15_000
            });
            await this.secondaryClient.connect();
            this.secondaryDb = this.secondaryClient.db();
            logger.info("mongo", "secondary_backup_connected");
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            logger.warn("mongo", "secondary_backup_unavailable", { message });
            await this.secondaryClient?.close().catch(() => {});
            this.secondaryClient = null;
            this.secondaryDb = null;
        }
    }

    private async ensureIndexes(cols: MongoCollections): Promise<void> {
        await Promise.all([
            cols.userMemories.createIndex({ userId: 1, memoryId: 1 }, { unique: true }).catch(() => {}),
            cols.conversationTurns.createIndex({ userId: 1, chatId: 1, createdAt: -1 }).catch(() => {}),
            cols.conversationTurns.createIndex({ createdAt: 1 }, { expireAfterSeconds: 604_800 }).catch(() => {}),
            cols.assistPacks.createIndex({ userId: 1, shortName: 1 }, { unique: true }).catch(() => {}),
            cols.assistStickers
                .createIndex({ userId: 1, packShortName: 1, documentId: 1 }, { unique: true })
                .catch(() => {}),
            cols.assistEvents.createIndex({ eventKey: 1 }, { unique: true }).catch(() => {}),
            cols.assistEvents.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86_400 }).catch(() => {}),
            cols.vault.createIndex({ userId: 1, title: 1 }, { unique: true }).catch(() => {}),
            cols.cloneBackups.createIndex({ userId: 1 }, { unique: true }).catch(() => {}),
            cols.watchers.createIndex({ sessionUserId: 1, sourceChatId: 1 }, { unique: true }).catch(() => {})
        ]);
    }

    public isPrimaryConnected(): boolean { return this.primaryCollections !== null; }
    public get collections(): MongoCollections {
        if (!this.primaryCollections) {
            throw new Error("MONGO_NOT_CONNECTED: Primary MongoDB collections accessed before connectPrimary().");
        }
        return this.primaryCollections;
    }

    public getBackupDb(): Db | null {
        return this.secondaryDb;
    }

    public async probeHealth(): Promise<DependencyHealth[]> {
        const results: DependencyHealth[] = [];

        if (!this.primaryDb) {
            results.push({ name: "mongo_primary", state: "UNAVAILABLE", required: true });
        } else {
            const start = Date.now();
            try {
                await this.primaryDb.command({ ping: 1 });
                results.push({
                    name: "mongo_primary",
                    state: "HEALTHY",
                    required: true,
                    latencyMs: Date.now() - start
                });
            } catch {
                results.push({ name: "mongo_primary", state: "UNAVAILABLE", required: true });
            }
        }

        if (!ENV.MONGO_SECONDARY_URI) {
            results.push({ name: "mongo_secondary", state: "UNCONFIGURED", required: false });
        } else if (!this.secondaryDb) {
            results.push({ name: "mongo_secondary", state: "DEGRADED", required: false });
        } else {
            const start = Date.now();
            try {
                await this.secondaryDb.command({ ping: 1 });
                results.push({
                    name: "mongo_secondary",
                    state: "HEALTHY",
                    required: false,
                    latencyMs: Date.now() - start
                });
            } catch {
                results.push({ name: "mongo_secondary", state: "DEGRADED", required: false });
            }
        }

        return results;
    }

    public async closeAll(): Promise<void> {
        if (this.primaryClient) {
            await this.primaryClient.close().catch(() => {});
            this.primaryClient = null;
            this.primaryDb = null;
            this.primaryCollections = null;
        }
        if (this.secondaryClient) {
            await this.secondaryClient.close().catch(() => {});
            this.secondaryClient = null;
            this.secondaryDb = null;
        }
        logger.info("mongo", "connections_closed");
    }
}

export const MongoStore = new MongoManager();
