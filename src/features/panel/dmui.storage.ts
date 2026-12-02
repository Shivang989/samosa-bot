import crypto from "crypto";
import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { operationsPostgresRepo } from "../../data/postgres/repos/operations.repo";
import { redisFlow } from "../../data/redis/flow";

export type SupportedDmMediaType =
    | "photo"
    | "animation"
    | "video"
    | "sticker"
    | "audio"
    | "voice"
    | "video_note"
    | "document";

export interface SavedDmStartMedia {
    mediaType: SupportedDmMediaType;
    supportsCaption: boolean;
    fileId?: string;
    telegramId: string;
    accessHash: string;
    fileReferenceBase64: string;
    mimeType?: string;
    fileName?: string;
    caption?: string;
    sourceChatId?: string;
    sourceMessageId?: number;
}

export interface DmStartConfig {
    media: SavedDmStartMedia | null;
    text: string | null;
    updatedAt: string;
    updatedBy: string;
}

export type DmuiFlowMode = "MEDIA" | "TEXT";

export interface DmuiFlowState {
    mode: DmuiFlowMode;
    nonce: string;
    ownerId: string;
    promptMessageId?: number;
    expiresAt: number;
}

const DM_START_CONFIG_KEY = "dm_start_config";
const FLOW_TTL_SECONDS = 300;
const localFlowFallback = new Map<string, DmuiFlowState>();
let localConfigFallback: DmStartConfig | null = null;

function emptyConfig(): DmStartConfig {
    return {
        media: null,
        text: null,
        updatedAt: new Date(0).toISOString(),
        updatedBy: ""
    };
}

function normalizeConfig(raw: unknown): DmStartConfig {
    if (!raw || typeof raw !== "object") return emptyConfig();
    const obj = raw as Record<string, unknown>;
    const media =
        obj.media && typeof obj.media === "object"
            ? (obj.media as SavedDmStartMedia)
            : null;
    const text = typeof obj.text === "string" && obj.text.length > 0 ? obj.text : null;
    return {
        media,
        text,
        updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date().toISOString(),
        updatedBy: typeof obj.updatedBy === "string" ? obj.updatedBy : ""
    };
}

export function resetLocalDmuiConfigCache(): void {
    localConfigFallback = null;
}

export async function getDmStartConfig(): Promise<DmStartConfig> {
    if (PostgresStore.isPrimaryReady()) {
        const raw = await operationsPostgresRepo.getSystemConfig(DM_START_CONFIG_KEY).catch(() => null);
        if (!raw) return emptyConfig();
        try {
            const parsed = normalizeConfig(JSON.parse(raw));
            localConfigFallback = parsed;
            return parsed;
        } catch {
            return emptyConfig();
        }
    }

    try {
        const doc = await MongoStore.collections.vault.db
            .collection<{ config_key: string; config_value: string }>("system_config")
            .findOne({ config_key: DM_START_CONFIG_KEY });
        if (!doc?.config_value) return localConfigFallback || emptyConfig();
        const parsed = normalizeConfig(JSON.parse(doc.config_value));
        localConfigFallback = parsed;
        return parsed;
    } catch {
        return localConfigFallback || emptyConfig();
    }
}

export async function saveDmStartConfig(config: DmStartConfig): Promise<void> {
    const serialized = JSON.stringify(config);
    localConfigFallback = config;

    if (PostgresStore.isPrimaryReady()) {
        await operationsPostgresRepo.setSystemConfig(DM_START_CONFIG_KEY, serialized);
        return;
    }

    try {
        await MongoStore.collections.vault.db
            .collection<{ config_key: string; config_value: string; updated_at: Date }>("system_config")
            .updateOne(
                { config_key: DM_START_CONFIG_KEY },
                { $set: { config_key: DM_START_CONFIG_KEY, config_value: serialized, updated_at: new Date() } },
                { upsert: true }
            );
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("MONGO_NOT_CONNECTED")) {
            return;
        }
        throw err;
    }
}

export async function setDmStartMedia(media: SavedDmStartMedia | null, ownerId: string): Promise<DmStartConfig> {
    const current = await getDmStartConfig();
    const next: DmStartConfig = {
        ...current,
        media,
        updatedAt: new Date().toISOString(),
        updatedBy: ownerId
    };
    await saveDmStartConfig(next);
    return next;
}

export async function setDmStartText(text: string | null, ownerId: string): Promise<DmStartConfig> {
    const current = await getDmStartConfig();
    const next: DmStartConfig = {
        ...current,
        text,
        updatedAt: new Date().toISOString(),
        updatedBy: ownerId
    };
    await saveDmStartConfig(next);
    return next;
}

function flowKey(ownerId: string): string {
    return `dmui:flow:${ownerId}`;
}

export async function startDmuiFlow(
    ownerId: string,
    mode: DmuiFlowMode,
    promptMessageId?: number
): Promise<DmuiFlowState> {
    const state: DmuiFlowState = {
        mode,
        nonce: crypto.randomBytes(6).toString("hex"),
        ownerId,
        promptMessageId,
        expiresAt: Date.now() + FLOW_TTL_SECONDS * 1000
    };

    localFlowFallback.set(ownerId, state);
    await redisFlow.setFlowState(flowKey(ownerId), state, FLOW_TTL_SECONDS);
    return state;
}

export async function getActiveDmuiFlow(ownerId: string): Promise<DmuiFlowState | null> {
    const fromRedis = await redisFlow.getFlowState<DmuiFlowState>(flowKey(ownerId));
    const state = fromRedis || localFlowFallback.get(ownerId) || null;
    if (!state) return null;

    if (state.expiresAt <= Date.now()) {
        await clearDmuiFlow(ownerId);
        return null;
    }

    return state;
}

export async function clearDmuiFlow(ownerId: string): Promise<void> {
    localFlowFallback.delete(ownerId);
    await redisFlow.clearFlowState(flowKey(ownerId));
}
