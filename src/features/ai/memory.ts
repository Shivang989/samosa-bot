import { MongoStore } from "../../data/mongo/client";
import { SpeedEngine } from "../../speed/engine";

export interface UserMemoryItem {
    userId: string;
    memoryId: number;
    category: "preference" | "fact" | "instruction" | "summary";
    content: string;
    createdAt: Date;
    updatedAt: Date;
}

export interface ConversationTurn {
    userId: string;
    chatId: string;
    role: "user" | "assistant";
    text: string;
    createdAt: Date;
}

function memoriesCollection() {
    return MongoStore.collections.vault.db.collection("user_memories");
}

function conversationsCollection() {
    return MongoStore.collections.vault.db.collection("conversations");
}

export async function addUserMemory(
    userId: string,
    content: string,
    category: "preference" | "fact" | "instruction" | "summary" = "fact"
): Promise<UserMemoryItem> {
    const clean = content.trim();
    if (!clean) throw new Error("Memory content cannot be empty.");

    const col = memoriesCollection();
    const existing = await col.find({ userId }).sort({ memoryId: -1 }).limit(1).toArray();
    const nextId = existing.length > 0 ? (Number(existing[0].memoryId) || 0) + 1 : 1;
    const now = new Date();

    const item: UserMemoryItem = { userId, memoryId: nextId, category, content: clean, createdAt: now, updatedAt: now };
    await col.insertOne(item);
    SpeedEngine.cache.invalidatePrefix(`memctx:${userId}:`);
    return item;
}

export async function listUserMemories(userId: string): Promise<UserMemoryItem[]> {
    const docs = await memoriesCollection().find({ userId }).sort({ memoryId: 1 }).toArray().catch(() => []);
    return docs.map((d: any) => ({
        userId: String(d.userId),
        memoryId: Number(d.memoryId),
        category: d.category || "fact",
        content: String(d.content || ""),
        createdAt: d.createdAt ? new Date(d.createdAt) : new Date(),
        updatedAt: d.updatedAt ? new Date(d.updatedAt) : new Date()
    }));
}

export async function updateUserMemory(userId: string, memoryId: number, newContent: string): Promise<boolean> {
    const res = await memoriesCollection()
        .updateOne({ userId, memoryId }, { $set: { content: newContent.trim(), updatedAt: new Date() } })
        .catch(() => null);
    SpeedEngine.cache.invalidatePrefix(`memctx:${userId}:`);
    return Boolean(res?.matchedCount && res.matchedCount > 0);
}

export async function deleteUserMemory(userId: string, memoryId: number): Promise<boolean> {
    const res = await memoriesCollection().deleteOne({ userId, memoryId }).catch(() => null);
    SpeedEngine.cache.invalidatePrefix(`memctx:${userId}:`);
    return Boolean(res?.deletedCount && res.deletedCount > 0);
}

export async function clearUserMemories(userId: string): Promise<number> {
    const res = await memoriesCollection().deleteMany({ userId }).catch(() => null);
    SpeedEngine.cache.invalidatePrefix(`memctx:${userId}:`);
    return res?.deletedCount || 0;
}
export async function buildUserMemoryContext(userId: string, queryHint: string = ""): Promise<string> {
    const cacheKey = `memctx:${userId}:${queryHint.slice(0, 32).toLowerCase()}`;
    const cached = SpeedEngine.cache.get<string>(cacheKey);
    if (cached !== undefined) return cached;

    const [session, memories] = await Promise.all([
        MongoStore.collections.vault.db.collection("sessions").findOne({ userId }).catch(() => null),
        listUserMemories(userId)
    ]);

    const persona = String(session?.customPersona || "");
    const queryWords = queryHint.toLowerCase().split(/\W+/).filter((w) => w.length >= 3);

    const scored = memories.map((m) => {
        let score = m.category === "instruction" || m.category === "preference" ? 5 : 1;
        const lower = m.content.toLowerCase();
        for (const w of queryWords) {
            if (lower.includes(w)) score += 3;
        }
        return { item: m, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const selected = scored.slice(0, 15).map((s) => `[#${s.item.memoryId} ${s.item.category}] ${s.item.content}`);

    const sections: string[] = [];
    if (persona) sections.push(`Primary Persona / Directive: ${persona}`);
    if (selected.length > 0) sections.push(`Stored User Memories:\n${selected.join("\n")}`);

    const result = sections.join("\n\n");
    SpeedEngine.cache.set(cacheKey, result, 3000);
    return result;
}

export async function recordConversationTurn(turn: Omit<ConversationTurn, "createdAt">): Promise<void> {
    await conversationsCollection().insertOne({ ...turn, createdAt: new Date() }).catch(() => {});
}

export async function getConversationHistory(userId: string, chatId: string, limit: number = 6): Promise<ConversationTurn[]> {
    const docs = await conversationsCollection()
        .find({ userId, chatId })
        .sort({ createdAt: -1 })
        .limit(limit)
        .toArray()
        .catch(() => []);
    return docs.reverse().map((d: any) => ({
        userId: String(d.userId),
        chatId: String(d.chatId),
        role: d.role === "assistant" ? "assistant" : "user",
        text: String(d.text || ""),
        createdAt: d.createdAt ? new Date(d.createdAt) : new Date()
    }));
}
