export type HelpSection = "bot" | "userbot";

export interface HelpVideoRef {
    assetType: "video" | "animation" | "document";
    botFileId?: string;
    telegramId: string;
    accessHash: string;
    fileReferenceBase64: string;
    mimeType?: string;
    sourceChatId?: string;
    sourceMessageId?: number;
}

export interface HelpDocRecord {
    docId: string;
    section: HelpSection;
    displayName: string;
    normalizedCommand: string;
    explanation: string;
    video: HelpVideoRef | null;
    page: number;
    slot: number;
    status: "PUBLISHED" | "DRAFT";
    createdAt: Date;
    updatedAt: Date;
}

export interface FaqQuestionRecord {
    questionId: string;
    questionText: string;
    authorUserId: string;
    answerText: string | null;
    answeredBy: string | null;
    status: "OPEN" | "ANSWERED";
    createdAt: Date;
    updatedAt: Date;
}

export interface FaqBlockRecord {
    userId: string;
    blockedBy: string;
    blockedAt: Date;
}

export type HelpFlowKind =
    | "USER_SEARCH"
    | "USER_FAQ_ADD"
    | "OWNER_DOC_ADD"
    | "OWNER_DOC_EXP"
    | "OWNER_DOC_VID"
    | "OWNER_DOC_DEL"
    | "OWNER_FAQ_ANS_NUM"
    | "OWNER_FAQ_ANS_TEXT"
    | "OWNER_FAQ_EDIT_NUM"
    | "OWNER_FAQ_EDIT_TEXT"
    | "OWNER_FAQ_DEL_NUM"
    | "OWNER_FAQ_BLOCK_NUM"
    | "OWNER_FAQ_UNBLOCK_ID";

export interface HelpInteractionFlow {
    userId: string;
    kind: HelpFlowKind;
    section?: HelpSection;
    docId?: string;
    page?: number;
    questionId?: string;
    questionNumber?: number;
    expiresAt: number;
}

