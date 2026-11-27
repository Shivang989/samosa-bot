import { MongoStore } from "../client";
import { VaultNoteDoc, CloneBackupDoc, ChatWatcherDoc } from "../models";

export class WorkspaceMongoRepository {
    public async saveVaultEntry(entry: Omit<VaultNoteDoc, "_id">): Promise<void> {
        const normalizedTitle = entry.title.trim().toLowerCase();
        await MongoStore.collections.vault.updateOne(
            { userId: entry.userId, title: normalizedTitle },
            { $set: { ...entry, title: normalizedTitle, updatedAt: new Date() } },
            { upsert: true }
        );
    }

    public async getVaultEntry(userId: string, title: string): Promise<VaultNoteDoc | null> {
        return MongoStore.collections.vault.findOne({
            userId,
            title: title.trim().toLowerCase()
        });
    }

    public async listVaultEntries(userId: string): Promise<VaultNoteDoc[]> {
        return MongoStore.collections.vault
            .find({ userId })
            .sort({ createdAt: -1 })
            .toArray();
    }

    public async deleteVaultEntry(userId: string, title: string): Promise<boolean> {
        const res = await MongoStore.collections.vault.deleteOne({
            userId,
            title: title.trim().toLowerCase()
        });
        return (res.deletedCount || 0) > 0;
    }

    public async saveCloneBackup(backup: Omit<CloneBackupDoc, "_id">): Promise<void> {
        await MongoStore.collections.cloneBackups.updateOne(
            { userId: backup.userId },
            { $setOnInsert: backup },
            { upsert: true }
        );
    }

    public async getCloneBackup(userId: string): Promise<CloneBackupDoc | null> {
        return MongoStore.collections.cloneBackups.findOne({ userId });
    }

    public async deleteCloneBackup(userId: string): Promise<void> {
        await MongoStore.collections.cloneBackups.deleteOne({ userId });
    }

    public async listActiveWatchers(): Promise<ChatWatcherDoc[]> {
        return MongoStore.collections.watchers.find({ active: true }).toArray();
    }

    public async upsertWatcher(rule: Omit<ChatWatcherDoc, "_id">): Promise<void> {
        await MongoStore.collections.watchers.updateOne(
            { sessionUserId: rule.sessionUserId, sourceChatId: rule.sourceChatId },
            { $set: rule },
            { upsert: true }
        );
    }

    public async removeWatcher(sessionUserId: string, sourceChatId: string): Promise<boolean> {
        const res = await MongoStore.collections.watchers.deleteOne({ sessionUserId, sourceChatId });
        return (res.deletedCount || 0) > 0;
    }
}

export const workspaceMongoRepo = new WorkspaceMongoRepository();
