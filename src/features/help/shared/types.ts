import { ObjectId } from "mongodb";

export type HelpPlatform = "bot" | "userbot" | "web";
export type HelpTargetAudience = "bot" | "userbot" | "both";
export type DocStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";

export type HelpPermission =
    | "help.command.create"
    | "help.command.edit"
    | "help.command.delete"
    | "help.category.manage"
    | "help.guide.edit"
    | "help.translation.edit"
    | "help.media.manage"
    | "help.tutorial.manage"
    | "help.publish"
    | "help.revision.restore"
    | "help.permission.manage";

export const ALL_HELP_PERMISSIONS: readonly HelpPermission[] = [
    "help.command.create",
    "help.command.edit",
    "help.command.delete",
    "help.category.manage",
    "help.guide.edit",
    "help.translation.edit",
    "help.media.manage",
    "help.tutorial.manage",
    "help.publish",
    "help.revision.restore",
    "help.permission.manage"
] as const;

export interface PlatformVisibility {
    bot: boolean;
    userbot: boolean;
    web: boolean;
}

export interface PlatformCommandVariant {
    syntax: string;
    alternativeSyntax?: string[];
    aliases?: string[];
    usageInstructions?: string;
    permissionNote?: string;
}

export interface HelpCategoryDoc {
    _id?: ObjectId;
    categoryId: string;
    name: string;
    description: string;
    icon: string;
    order: number;
    visibility: PlatformVisibility;
    status: DocStatus;
    createdBy: string;
    updatedBy: string;
    createdAt: Date;
    updatedAt: Date;
}

export interface HelpCommandDoc {
    _id?: ObjectId;
    commandKey: string;
    commandName: string;
    shortDescription: string;
    categoryId: string;
    targetAudience: HelpTargetAudience;
    syntax: string;
    alternativeSyntax: string[];
    aliases: string[];
    requiredPermissions: "USER" | "ADMIN" | "OWNER" | string;
    platformVariants: {
        bot?: PlatformCommandVariant;
        userbot?: PlatformCommandVariant;
    };
    relatedGuideId?: string;
    relatedTutorialId?: string;
    tags: string[];
    visibility: PlatformVisibility;
    status: DocStatus;
    version: number;
    createdBy: string;
    updatedBy: string;
    createdAt: Date;
    updatedAt: Date;
}

export type GuideBlockType =
    | "intro"
    | "command_ref"
    | "syntax"
    | "explanation"
    | "steps"
    | "bullets"
    | "code"
    | "image"
    | "video"
    | "note"
    | "warning"
    | "permissions"
    | "related_commands"
    | "faq"
    | "tutorial_ref";

export interface GuideBlock {
    blockId: string;
    type: GuideBlockType;
    title?: string;
    content: string;
    items?: string[];
    mediaId?: string;
    tutorialId?: string;
    platforms?: HelpPlatform[];
}

export interface HelpGuideDoc {
    _id?: ObjectId;
    guideId: string;
    title: string;
    intro: string;
    relatedCommandKey?: string;
    blocks: GuideBlock[];
    mediaIds: string[];
    tutorialIds: string[];
    visibility: PlatformVisibility;
    status: DocStatus;
    version: number;
    createdBy: string;
    updatedBy: string;
    createdAt: Date;
    updatedAt: Date;
}

export type TranslationEntityType = "category" | "command" | "guide" | "tutorial";

export interface HelpTranslationDoc {
    _id?: ObjectId;
    entityType: TranslationEntityType;
    entityId: string;
    languageCode: string;
    fields: Record<string, string | string[]>;
    complete: boolean;
    updatedBy: string;
    updatedAt: Date;
}

export interface SupportedLanguageConfig {
    code: string;
    name: string;
    nativeName: string;
    enabled: boolean;
    isDefault?: boolean;
}

export type TutorialKind = "STEP_BY_STEP" | "QUIZ" | "VIDEO_WRITTEN" | "WORKFLOW";

export interface TutorialQuizOption {
    optionId: string;
    label: string;
}

export interface TutorialStep {
    stepId: string;
    order: number;
    title: string;
    body: string;
    mediaId?: string;
    isQuiz?: boolean;
    question?: string;
    options?: TutorialQuizOption[];
    correctOptionId?: string;
    explanation?: string;
}

export interface HelpTutorialDoc {
    _id?: ObjectId;
    tutorialId: string;
    title: string;
    summary: string;
    kind: TutorialKind;
    relatedCommandKey?: string;
    relatedGuideId?: string;
    steps: TutorialStep[];
    mediaIds: string[];
    visibility: PlatformVisibility;
    status: DocStatus;
    version: number;
    createdBy: string;
    updatedBy: string;
    createdAt: Date;
    updatedAt: Date;
}

export type HelpMediaAssetType = "image" | "video" | "gif" | "attachment";

export interface TelegramMediaReference {
    telegramId: string;
    accessHash: string;
    fileReferenceBase64: string;
    mimeType?: string;
    sourceChatId?: string;
    sourceMessageId?: number;
}

export interface HelpMediaDoc {
    _id?: ObjectId;
    mediaId: string;
    name: string;
    description: string;
    assetType: HelpMediaAssetType;
    webUrl?: string;
    botFileId?: string;
    botFileRef?: TelegramMediaReference;
    userbotFileRef?: TelegramMediaReference;
    mimeType?: string;
    fileSizeBytes?: number;
    uploadedBy: string;
    createdAt: Date;
    updatedAt: Date;
}

export type RevisionEntityType = "command" | "category" | "guide" | "tutorial";

export interface HelpRevisionDoc {
    _id?: ObjectId;
    revisionId: string;
    entityType: RevisionEntityType;
    entityId: string;
    version: number;
    snapshot: Record<string, unknown>;
    changeDescription: string;
    updatedBy: string;
    createdAt: Date;
}

export interface HelpAuditLogDoc {
    _id?: ObjectId;
    auditId: string;
    actorId: string;
    actorName: string;
    action: string;
    entityType: string;
    entityId: string;
    summary: string;
    createdAt: Date;
}

export interface HelpUserPreferenceDoc {
    _id?: ObjectId;
    userId: string;
    languageCode: string;
    manualSelection: boolean;
    completedTutorials: string[];
    updatedAt: Date;
}

export interface HelpDashboardStats {
    totalCommands: number;
    publishedCommands: number;
    draftCommands: number;
    publishedGuides: number;
    videoTutorials: number;
    interactiveTutorials: number;
    availableLanguages: number;
    recentActivities: HelpAuditLogDoc[];
}
