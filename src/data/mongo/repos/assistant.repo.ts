import { MongoStore } from "../client";
import {
    UserMemoryDoc,
    ConversationTurnDoc,
    AssistPackDoc,
    AssistStickerDoc
} from "../models";

export class AssistantMongoRepository {
    public async listMemories(userId: string): Promise<UserMemoryDoc[]> {
        return MongoStore.collections.userMemories
            .find({ userId })
            .sort({ createdAt: -1 })
            .toArray();
    }

    public async saveMemory(doc: Omit<UserMemoryDoc, "_id">): Promise<void> {
        await MongoStore.collections.userMemories.updateOne(
            { userId: doc.userId, memoryId: doc.memoryId },
            { $set: { ...doc, updatedAt: new Date() } },
            { upsert: true }
        );
    }

    public async deleteMemory(userId: string, memoryId: string): Promise<boolean> {
        const res = await MongoStore.collections.userMemories.deleteOne({ userId, memoryId });
        return (res.deletedCount || 0) > 0;
    }

    public async clearMemories(userId: string): Promise<number> {
        const res = await MongoStore.collections.userMemories.deleteMany({ userId });
        return res.deletedCount || 0;
    }

    public async appendTurn(turn: Omit<ConversationTurnDoc, "_id">): Promise<void> {
        await MongoStore.collections.conversationTurns.insertOne(turn);
    }

    public async getRecentTurns(userId: string, chatId: string, limit = 12): Promise<ConversationTurnDoc[]> {
        const docs = await MongoStore.collections.conversationTurns
            .find({ userId, chatId })
            .sort({ createdAt: -1 })
            .limit(limit)
            .toArray();
        return docs.reverse();
    }

    public async listPacks(userId: string): Promise<AssistPackDoc[]> {
        return MongoStore.collections.assistPacks
            .find({ userId })
            .sort({ createdAt: -1 })
            .toArray();
    }

    public async upsertPackWithStickers(
        pack: Omit<AssistPackDoc, "_id">,
        stickers: Array<Omit<AssistStickerDoc, "_id">>
    ): Promise<void> {
        await MongoStore.collections.assistPacks.updateOne(
            { userId: pack.userId, shortName: pack.shortName },
            { $set: { ...pack, updatedAt: new Date() } },
            { upsert: true }
        );

        await MongoStore.collections.assistStickers.deleteMany({
            userId: pack.userId,
            packShortName: pack.shortName
        });

        if (stickers.length > 0) {
            await MongoStore.collections.assistStickers.insertMany(stickers);
        }
    }

    public async deletePack(userId: string, shortName: string): Promise<boolean> {
        const packRes = await MongoStore.collections.assistPacks.deleteOne({ userId, shortName });
        await MongoStore.collections.assistStickers.deleteMany({ userId, packShortName: shortName });
        return (packRes.deletedCount || 0) > 0;
    }
}

export const assistantMongoRepo = new AssistantMongoRepository();
