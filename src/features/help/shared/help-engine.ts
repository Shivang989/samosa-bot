import { HelpCache } from "../cache/help-cache";
import { GuideService } from "../guides/guide-service";
import { MediaService } from "../media/media-service";
import { getHelpCollections } from "./collections";
import {
    formatSyntaxForPlatform,
    getConfiguredPlatformPrefixes
} from "./prefix-config";
import {
    HelpCommandDoc,
    HelpMediaDoc,
    HelpPlatform,
    SupportedLanguageConfig
} from "./types";
import {
    normalizeLanguageCode,
    TranslationService
} from "../translations/translation-service";

export interface HelpContextParams {
    platform: HelpPlatform;
    languageCode?: string;
    actorRole?: "USER" | "ADMIN" | "OWNER";
}

export interface LocalizedCategoryView {
    categoryId: string;
    name: string;
    description: string;
    icon: string;
    order: number;
    commandCount: number;
}

export interface LocalizedCommandSummary {
    commandKey: string;
    commandName: string;
    shortDescription: string;
    syntax: string;
    categoryId: string;
    availablePlatformsLabel: string;
    requiredPermissions: string;
    hasGuide: boolean;
    hasTutorial: boolean;
}

export interface LocalizedCommandDetail {
    commandKey: string;
    commandName: string;
    shortDescription: string;
    categoryId: string;
    categoryName: string;
    syntax: string;
    alternativeSyntax: string[];
    aliases: string[];
    availablePlatformsLabel: string;
    requiredPermissions: string;
    usageInstructions?: string;
    permissionNote?: string;
    explanation?: string;
    usageExample?: string;
    importantNotes?: string;
    relatedCommands: Array<{ commandKey: string; commandName: string; syntax: string }>;
    relatedGuideId?: string;
    relatedGuideTitle?: string;
    relatedTutorialId?: string;
}

export interface LocalizedGuideDetail {
    guideId: string;
    title: string;
    intro: string;
    renderedBody: string;
    relatedCommandKey?: string;
    mediaAssets: HelpMediaDoc[];
    tutorialIds: string[];
}

export interface LocalizedTutorialSummary {
    tutorialId: string;
    title: string;
    summary: string;
    kind: string;
    stepCount: number;
    relatedCommandKey?: string;
}

export interface LocalizedFaqEntry {
    guideId: string;
    guideTitle: string;
    relatedCommandKey?: string;
    question: string;
    answer: string;
}

export interface HelpCenterLandingData {
    platform: HelpPlatform;
    languageCode: string;
    availableLanguages: SupportedLanguageConfig[];
    commandCount: number;
    categoryCount: number;
    guideCount: number;
    tutorialCount: number;
    videoCount: number;
}

function isCommandAllowedForUser(cmd: HelpCommandDoc, role?: string): boolean {
    const req = String(cmd.requiredPermissions || "USER").toUpperCase();
    if (req === "OWNER") return role === "OWNER";
    if (req === "ADMIN") return role === "OWNER" || role === "ADMIN";
    return true;
}

function isCommandAllowedOnPlatform(cmd: HelpCommandDoc, platform: HelpPlatform): boolean {
    if (!cmd.visibility || !cmd.visibility[platform]) return false;
    if (platform === "bot" && cmd.targetAudience === "userbot") return false;
    if (platform === "userbot" && cmd.targetAudience === "bot") return false;
    return true;
}

function buildPlatformAvailabilityLabel(cmd: HelpCommandDoc): string {
    const parts: string[] = [];
    if (cmd.visibility?.bot && cmd.targetAudience !== "userbot") parts.push("Bot");
    if (cmd.visibility?.userbot && cmd.targetAudience !== "bot") parts.push("Userbot");
    if (cmd.visibility?.web) parts.push("Web");
    return parts.join(" · ") || "Shared";
}

export class UnifiedHelpCenterEngine {
    public async getLandingData(params: HelpContextParams): Promise<HelpCenterLandingData> {
        const lang = normalizeLanguageCode(params.languageCode) || "en";
        const platform = params.platform;
        const role = params.actorRole || "USER";

        return HelpCache.getOrLoad(
            `landing:${platform}:${lang}:${role}`,
            async () => {
                const cols = getHelpCollections();
                const [categories, commandsRes, guidesCount, tutorials, languages] = await Promise.all([
                    this.listCategories(params),
                    this.listCommands({ ...params, page: 0, pageSize: 500 }),
                    cols.guides.countDocuments({
                        status: "PUBLISHED",
                        [`visibility.${platform}`]: true
                    }),
                    this.listTutorials(params),
                    TranslationService.listLanguages({ enabledOnly: true })
                ]);

                const videoCount = tutorials.filter((t) => t.kind === "VIDEO_WRITTEN").length;

                return {
                    platform,
                    languageCode: lang,
                    availableLanguages: languages,
                    commandCount: commandsRes.total,
                    categoryCount: categories.length,
                    guideCount: guidesCount,
                    tutorialCount: tutorials.length,
                    videoCount
                };
            },
            180
        );
    }

    public async listCategories(params: HelpContextParams): Promise<LocalizedCategoryView[]> {
        const lang = normalizeLanguageCode(params.languageCode) || "en";
        const platform = params.platform;
        const role = params.actorRole || "USER";

        return HelpCache.getOrLoad(
            `cats:${platform}:${lang}:${role}`,
            async () => {
                const cols = getHelpCollections();
                const [categories, commands] = await Promise.all([
                    cols.categories
                        .find({ status: "PUBLISHED", [`visibility.${platform}`]: true })
                        .sort({ order: 1, name: 1 })
                        .toArray(),
                    cols.commands
                        .find({ status: "PUBLISHED", [`visibility.${platform}`]: true })
                        .toArray()
                ]);

                const visibleCmds = commands.filter(
                    (c) =>
                        isCommandAllowedOnPlatform(c, platform) &&
                        isCommandAllowedForUser(c, role)
                );

                const result: LocalizedCategoryView[] = [];
                for (const cat of categories) {
                    const count = visibleCmds.filter((c) => c.categoryId === cat.categoryId).length;
                    if (count === 0) continue;
                    const loc = await TranslationService.resolveLocalizedFields(
                        "category",
                        cat.categoryId,
                        lang,
                        { name: cat.name, description: cat.description }
                    );
                    result.push({
                        categoryId: cat.categoryId,
                        name: loc.data.name,
                        description: loc.data.description,
                        icon: cat.icon || "🗂️",
                        order: cat.order,
                        commandCount: count
                    });
                }

                return result;
            },
            180
        );
    }

    public async listCommands(
        params: HelpContextParams & {
            categoryId?: string;
            page?: number;
            pageSize?: number;
        }
    ): Promise<{
        items: LocalizedCommandSummary[];
        total: number;
        page: number;
        pageSize: number;
    }> {
        const lang = normalizeLanguageCode(params.languageCode) || "en";
        const platform = params.platform;
        const role = params.actorRole || "USER";
        const catFilter = params.categoryId ? params.categoryId.trim() : "";
        const page = Math.max(0, Math.floor(params.page || 0));
        const pageSize = Math.max(1, Math.min(500, Math.floor(params.pageSize || 6)));

        return HelpCache.getOrLoad(
            `cmds:${platform}:${lang}:${role}:cat=${catFilter}:p${page}:s${pageSize}`,
            async () => {
                const cols = getHelpCollections();
                const prefixes = await getConfiguredPlatformPrefixes();

                const filter: Record<string, unknown> = {
                    status: "PUBLISHED",
                    [`visibility.${platform}`]: true
                };
                if (catFilter) {
                    filter.categoryId = catFilter;
                }

                const [rawCmds, publishedGuides, publishedTutorials] = await Promise.all([
                    cols.commands.find(filter).sort({ commandKey: 1 }).toArray(),
                    cols.guides
                        .find({ status: "PUBLISHED", [`visibility.${platform}`]: true })
                        .toArray(),
                    cols.tutorials
                        .find({ status: "PUBLISHED", [`visibility.${platform}`]: true })
                        .toArray()
                ]);

                const validGuideIds = new Set(publishedGuides.map((g) => g.guideId));
                const guideByCmd = new Map<string, string>();
                for (const g of publishedGuides) {
                    if (g.relatedCommandKey) guideByCmd.set(g.relatedCommandKey, g.guideId);
                }

                const validTutorialIds = new Set(publishedTutorials.map((t) => t.tutorialId));
                const tutorialByCmd = new Map<string, string>();
                for (const t of publishedTutorials) {
                    if (t.relatedCommandKey) tutorialByCmd.set(t.relatedCommandKey, t.tutorialId);
                }

                const filtered = rawCmds.filter(
                    (c) =>
                        isCommandAllowedOnPlatform(c, platform) &&
                        isCommandAllowedForUser(c, role)
                );

                const slice = filtered.slice(page * pageSize, (page + 1) * pageSize);
                const items: LocalizedCommandSummary[] = [];

                for (const cmd of slice) {
                    const loc = await TranslationService.resolveLocalizedFields(
                        "command",
                        cmd.commandKey,
                        lang,
                        {
                            commandName: cmd.commandName,
                            shortDescription: cmd.shortDescription
                        }
                    );
                    const formatted = formatSyntaxForPlatform(cmd, platform, prefixes);
                    const resolvedGuideId =
                        (cmd.relatedGuideId && validGuideIds.has(cmd.relatedGuideId)
                            ? cmd.relatedGuideId
                            : undefined) || guideByCmd.get(cmd.commandKey);
                    const resolvedTutorialId =
                        (cmd.relatedTutorialId && validTutorialIds.has(cmd.relatedTutorialId)
                            ? cmd.relatedTutorialId
                            : undefined) || tutorialByCmd.get(cmd.commandKey);

                    items.push({
                        commandKey: cmd.commandKey,
                        commandName: loc.data.commandName,
                        shortDescription: loc.data.shortDescription,
                        syntax: formatted.primarySyntax,
                        categoryId: cmd.categoryId,
                        availablePlatformsLabel: buildPlatformAvailabilityLabel(cmd),
                        requiredPermissions: cmd.requiredPermissions,
                        hasGuide: Boolean(resolvedGuideId),
                        hasTutorial: Boolean(resolvedTutorialId)
                    });
                }

                return {
                    items,
                    total: filtered.length,
                    page,
                    pageSize
                };
            },
            180
        );
    }

    public async getCommandDetails(
        params: HelpContextParams & { commandKey: string }
    ): Promise<LocalizedCommandDetail | null> {
        const cleanKey = String(params.commandKey || "").toLowerCase().trim();
        if (!cleanKey) return null;

        const lang = normalizeLanguageCode(params.languageCode) || "en";
        const platform = params.platform;
        const role = params.actorRole || "USER";

        return HelpCache.getOrLoad(
            `cmddetail:${platform}:${lang}:${role}:${cleanKey}`,
            async () => {
                const cols = getHelpCollections();
                const cmd = await cols.commands.findOne({
                    commandKey: cleanKey,
                    status: "PUBLISHED"
                });

                if (!cmd) return null;
                if (!isCommandAllowedOnPlatform(cmd, platform)) return null;
                if (!isCommandAllowedForUser(cmd, role)) return null;

                const prefixes = await getConfiguredPlatformPrefixes();
                const formatted = formatSyntaxForPlatform(cmd, platform, prefixes);

                const locCmd = await TranslationService.resolveLocalizedFields(
                    "command",
                    cmd.commandKey,
                    lang,
                    {
                        commandName: cmd.commandName,
                        shortDescription: cmd.shortDescription
                    }
                );

                const cat = await cols.categories.findOne({ categoryId: cmd.categoryId });
                let categoryName = cmd.categoryId;
                if (cat) {
                    const locCat = await TranslationService.resolveLocalizedFields(
                        "category",
                        cat.categoryId,
                        lang,
                        { name: cat.name, description: cat.description }
                    );
                    categoryName = locCat.data.name;
                }

                // Resolve linked published guide visible on this platform
                const linkedGuide =
                    (cmd.relatedGuideId
                        ? await cols.guides.findOne({
                              guideId: cmd.relatedGuideId,
                              status: "PUBLISHED",
                              [`visibility.${platform}`]: true
                          })
                        : null) ||
                    (await cols.guides.findOne({
                        relatedCommandKey: cmd.commandKey,
                        status: "PUBLISHED",
                        [`visibility.${platform}`]: true
                    }));

                // Resolve linked published tutorial visible on this platform
                const linkedTutorial =
                    (cmd.relatedTutorialId
                        ? await cols.tutorials.findOne({
                              tutorialId: cmd.relatedTutorialId,
                              status: "PUBLISHED",
                              [`visibility.${platform}`]: true
                          })
                        : null) ||
                    (await cols.tutorials.findOne({
                        relatedCommandKey: cmd.commandKey,
                        status: "PUBLISHED",
                        [`visibility.${platform}`]: true
                    }));

                let explanation: string | undefined;
                let usageExample: string | undefined;
                let importantNotes: string | undefined;
                let relatedGuideTitle: string | undefined;

                if (linkedGuide) {
                    const locLinkedGuide = await TranslationService.resolveLocalizedFields(
                        "guide",
                        linkedGuide.guideId,
                        lang,
                        { title: linkedGuide.title, intro: linkedGuide.intro }
                    );
                    relatedGuideTitle = locLinkedGuide.data.title;
                    const visibleBlocks = (linkedGuide.blocks || []).filter(
                        (b) => !b.platforms || b.platforms.length === 0 || b.platforms.includes(platform)
                    );
                    explanation = visibleBlocks.find((b) => b.type === "explanation")?.content;
                    usageExample = visibleBlocks.find((b) => b.type === "code")?.content;
                    importantNotes = visibleBlocks
                        .filter((b) => b.type === "note" || b.type === "warning")
                        .map((b) => b.content)
                        .join(" | ") || undefined;
                }

                // Related commands in same category
                const siblings = await cols.commands
                    .find({
                        categoryId: cmd.categoryId,
                        commandKey: { $ne: cmd.commandKey },
                        status: "PUBLISHED",
                        [`visibility.${platform}`]: true
                    })
                    .limit(4)
                    .toArray();

                const relatedCommands: Array<{
                    commandKey: string;
                    commandName: string;
                    syntax: string;
                }> = [];

                for (const sib of siblings) {
                    if (!isCommandAllowedOnPlatform(sib, platform) || !isCommandAllowedForUser(sib, role)) {
                        continue;
                    }
                    const locSib = await TranslationService.resolveLocalizedFields(
                        "command",
                        sib.commandKey,
                        lang,
                        { commandName: sib.commandName, shortDescription: sib.shortDescription }
                    );
                    const sibFmt = formatSyntaxForPlatform(sib, platform, prefixes);
                    relatedCommands.push({
                        commandKey: sib.commandKey,
                        commandName: locSib.data.commandName,
                        syntax: sibFmt.primarySyntax
                    });
                }

                return {
                    commandKey: cmd.commandKey,
                    commandName: locCmd.data.commandName,
                    shortDescription: locCmd.data.shortDescription,
                    categoryId: cmd.categoryId,
                    categoryName,
                    syntax: formatted.primarySyntax,
                    alternativeSyntax: formatted.alternativeSyntax,
                    aliases: formatted.aliases,
                    availablePlatformsLabel: buildPlatformAvailabilityLabel(cmd),
                    requiredPermissions: cmd.requiredPermissions,
                    usageInstructions: formatted.usageInstructions,
                    permissionNote: formatted.permissionNote,
                    explanation,
                    usageExample,
                    importantNotes,
                    relatedCommands,
                    relatedGuideId: linkedGuide?.guideId,
                    relatedGuideTitle,
                    relatedTutorialId: linkedTutorial?.tutorialId
                };
            },
            180
        );
    }

    public async getGuideDetails(
        params: HelpContextParams & { guideId: string }
    ): Promise<LocalizedGuideDetail | null> {
        const cleanId = String(params.guideId || "").toLowerCase().trim();
        if (!cleanId) return null;

        const lang = normalizeLanguageCode(params.languageCode) || "en";
        const platform = params.platform;

        return HelpCache.getOrLoad(
            `guidedetail:${platform}:${lang}:${cleanId}`,
            async () => {
                const guide = await getHelpCollections().guides.findOne({
                    guideId: cleanId,
                    status: "PUBLISHED",
                    [`visibility.${platform}`]: true
                });
                if (!guide) return null;

                const locGuide = await TranslationService.resolveLocalizedFields(
                    "guide",
                    guide.guideId,
                    lang,
                    { title: guide.title, intro: guide.intro }
                );

                const localizedDoc = {
                    ...guide,
                    title: locGuide.data.title,
                    intro: locGuide.data.intro
                };

                const renderedBody = GuideService.renderGuideForPlatform(localizedDoc, platform);

                const mediaAssets: HelpMediaDoc[] = [];
                for (const mId of guide.mediaIds || []) {
                    const asset = await MediaService.getMedia(mId);
                    if (asset) mediaAssets.push(asset);
                }

                return {
                    guideId: guide.guideId,
                    title: locGuide.data.title,
                    intro: locGuide.data.intro,
                    renderedBody,
                    relatedCommandKey: guide.relatedCommandKey,
                    mediaAssets,
                    tutorialIds: guide.tutorialIds || []
                };
            },
            180
        );
    }

    public async listTutorials(
        params: HelpContextParams & { videoOnly?: boolean }
    ): Promise<LocalizedTutorialSummary[]> {
        const lang = normalizeLanguageCode(params.languageCode) || "en";
        const platform = params.platform;
        const videoOnly = Boolean(params.videoOnly);

        return HelpCache.getOrLoad(
            `tuts:${platform}:${lang}:vid=${videoOnly}`,
            async () => {
                const filter: Record<string, unknown> = {
                    status: "PUBLISHED",
                    [`visibility.${platform}`]: true
                };
                if (videoOnly) {
                    filter.kind = "VIDEO_WRITTEN";
                }

                const list = await getHelpCollections()
                    .tutorials.find(filter)
                    .sort({ updatedAt: -1 })
                    .toArray();

                const out: LocalizedTutorialSummary[] = [];
                for (const t of list) {
                    const loc = await TranslationService.resolveLocalizedFields(
                        "tutorial",
                        t.tutorialId,
                        lang,
                        { title: t.title, summary: t.summary }
                    );
                    out.push({
                        tutorialId: t.tutorialId,
                        title: loc.data.title,
                        summary: loc.data.summary,
                        kind: t.kind,
                        stepCount: Array.isArray(t.steps) ? t.steps.length : 0,
                        relatedCommandKey: t.relatedCommandKey
                    });
                }

                return out;
            },
            180
        );
    }

    public async listFaqs(params: HelpContextParams): Promise<LocalizedFaqEntry[]> {
        const lang = normalizeLanguageCode(params.languageCode) || "en";
        const platform = params.platform;

        return HelpCache.getOrLoad(
            `faqs:${platform}:${lang}`,
            async () => {
                const guides = await getHelpCollections()
                    .guides.find({
                        status: "PUBLISHED",
                        [`visibility.${platform}`]: true
                    })
                    .toArray();

                const faqs: LocalizedFaqEntry[] = [];
                for (const g of guides) {
                    const loc = await TranslationService.resolveLocalizedFields(
                        "guide",
                        g.guideId,
                        lang,
                        { title: g.title, intro: g.intro }
                    );
                    for (const b of g.blocks || []) {
                        if (b.type !== "faq") continue;
                        if (b.platforms && b.platforms.length > 0 && !b.platforms.includes(platform)) {
                            continue;
                        }
                        faqs.push({
                            guideId: g.guideId,
                            guideTitle: loc.data.title,
                            relatedCommandKey: g.relatedCommandKey,
                            question: b.title || loc.data.title,
                            answer: b.content
                        });
                    }
                }
                return faqs;
            },
            180
        );
    }
}

export const HelpCenterEngine = new UnifiedHelpCenterEngine();
