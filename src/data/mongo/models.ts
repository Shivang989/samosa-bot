import { ObjectId } from "mongodb";

export interface UserMemoryDoc {
    _id?: ObjectId;
    userId: string;
    memoryId: string;
    category: "preference" | "fact" | "instruction" | "summary" | string;
    content: string;
    createdAt: Date;
    updatedAt?: Date;
}

export interface ConversationTurnDoc {
    _id?: ObjectId;
    userId: string;
    chatId: string;
    messageId: number;
    role: "user" | "assistant";
    text: string;
    toolCallsSummary?: string;
    createdAt: Date;
}

export interface AssistPackDoc {
    _id?: ObjectId;
    userId: string;
    shortName: string;
    title: string;
    count: number;
    skippedCount?: number;
    categories?: string[];
    createdAt: Date;
    updatedAt?: Date;
}

export interface AssistStickerDoc {
    _id?: ObjectId;
    userId: string;
    packShortName: string;
    packTitle?: string;
    documentId: string;
    accessHash: string;
    fileReference: string;
    emoji: string;
    format?: "webp" | "tgs" | "webm";
    categories?: string[];
    cooldownUntil?: Date | null;
    lastUsedAt?: Date | null;
    lastSentToPeer?: string | null;
    createdAt: Date;
}

export interface AssistEventDoc {
    _id?: ObjectId;
    eventKey: string;
    userId: string;
    chatId: string;
    senderId?: string;
    messageId: number;
    status: "PROCESSING" | "COMPLETED" | "FAILED" | "ABORTED" | "UNCERTAIN" | "AUTO_OUTGOING";
    responseType?: "TEXT" | "STICKER" | "NONE";
    outgoingMessageId?: number;
    lockedAt: Date;
    completedAt?: Date;
    errorReason?: string;
    createdAt: Date;
}

export interface VaultNoteDoc {
    _id?: ObjectId;
    userId: string;
    title: string;
    text?: string;
    mediaBytes?: string;
    mediaType?: string;
    chatId?: string;
    messageId?: number;
    createdAt: Date;
    updatedAt?: Date;
}

export interface CloneBackupPhotoDoc {
    index: number;
    data: string;
}

export interface CloneBackupDoc {
    _id?: ObjectId;
    userId: string;
    firstName: string;
    lastName: string;
    about: string;
    photos: CloneBackupPhotoDoc[];
    hasClonedPhoto: boolean;
    createdAt: Date;
}

export interface ChatWatcherDoc {
    _id?: ObjectId;
    sessionUserId: string;
    sourceChatId: string;
    sourceTitle?: string;
    destinationChatId: string;
    destinationTopicId?: number;
    mode?: "ALL" | "TEXT_ONLY" | "MEDIA_ONLY";
    active: boolean;
    createdAt?: Date;
}
