import { HelpCache } from "../cache/help-cache";
import { getHelpCollections, isHelpDbAvailable } from "../shared/collections";
import {
    formatSyntaxForPlatform,
    getConfiguredPlatformPrefixes
} from "../shared/prefix-config";
import {
    HelpCommandDoc,
    HelpGuideDoc,
    HelpPlatform
} from "../shared/types";
import {
    normalizeLanguageCode,
    TranslationService
} from "../translations/translation-service";

export interface PublicSearchQuery {
    query: string;
    platform: HelpPlatform;
    languageCode?: string;
    actorRole?: "USER" | "ADMIN" | "OWNER";
    actorId?: string;
    page?: number;
    pageSize?: number;
}

export interface SearchCommandHit {
    commandKey: string;
    commandName: string;
    shortDescription: string;
    syntax: string;
    categoryId: string;
    categoryName: string;
    requiredPermissions: string;
    score: number;
}

export interface SearchGuideHit {
    guideId: string;
    title: string;
    intro: string;
    relatedCommandKey?: string;
    score: number;
}

export interface PublicSearchResult {
    query: string;
    languageCode: string;
    commands: SearchCommandHit[];
    guides: SearchGuideHit[];
    totalCommands: number;
    totalGuides: number;
    page: number;
    pageSize: number;
}

const searchRateWindows = new Map<string, { count: number; resetAt: number }>();
const MAX_SEARCHES_PER_MINUTE = 45;

export function clearSearchRateLimitForTests(): void {
    searchRateWindows.clear();
}

function checkSearchRateLimit(actorId?: string): void {
    if (!actorId) return;
    const now = Date.now();
    const current = searchRateWindows.get(actorId);
    if (!current || now > current.resetAt) {
        searchRateWindows.set(actorId, { count: 1, resetAt: now + 60_000 });
        return;
    }
    if (current.count >= MAX_SEARCHES_PER_MINUTE) {
        throw new Error("Search rate limit reached. Please wait a few seconds before searching again.");
    }
    current.count += 1;
}

function isCommandVisibleForRole(cmd: HelpCommandDoc, role?: string): boolean {
    const req = String(cmd.requiredPermissions || "USER").toUpperCase();
    if (req === "OWNER") {
        return role === "OWNER";
    }
    if (req === "ADMIN") {
        return role === "OWNER" || role === "ADMIN";
    }
    return true;
}

function isCommandCompatibleWithPlatform(cmd: HelpCommandDoc, platform: HelpPlatform): boolean {
    if (!cmd.visibility || !cmd.visibility[platform]) {
        return false;
    }
    if (platform === "bot" && cmd.targetAudience === "userbot") {
        return false;
    }
    if (platform === "userbot" && cmd.targetAudience === "bot") {
        return false;
    }
    return true;
}

export class CentralizedSearchService {
    public async search(params: PublicSearchQuery): Promise<PublicSearchResult> {
        checkSearchRateLimit(params.actorId);

        const cleanQuery = String(params.query || "").trim().slice(0, 80);
        const lang = normalizeLanguageCode(params.languageCode) || "en";
        const platform = params.platform;
        const role = params.actorRole || "USER";
        const page = Math.max(0, Math.floor(params.page || 0));
        const pageSize = Math.max(1, Math.min(20, Math.floor(params.pageSize || 6)));

        const cacheKey = `search:${platform}:${lang}:${role}:${cleanQuery.toLowerCase()}:p${page}:s${pageSize}`;

        return HelpCache.getOrLoad(
            cacheKey,
            async () => {
                const cols = getHelpCollections();
                const prefixes = await getConfiguredPlatformPrefixes();

                const [publishedCategories, publishedCommands, publishedGuides] = await Promise.all([
                    cols.categories
                        .find({ status: "PUBLISHED", [`visibility.${platform}`]: true })
                        .toArray(),
                    cols.commands
                        .find({ status: "PUBLISHED", [`visibility.${platform}`]: true })
                        .toArray(),
                    cols.guides
                        .find({ status: "PUBLISHED", [`visibility.${platform}`]: true })
                        .toArray()
                ]);

                const categoryNameMap = new Map<string, string>();
                for (const cat of publishedCategories) {
                    const locCat = await TranslationService.resolveLocalizedFields(
                        "category",
                        cat.categoryId,
                        lang,
                        { name: cat.name, description: cat.description }
                    );
                    categoryNameMap.set(cat.categoryId, locCat.data.name);
                }

                const needle = cleanQuery.toLowerCase();
                const normalizedCmdNeedle = needle.replace(/^[/.#]+/, "");

                const matchedCommands: SearchCommandHit[] = [];

                for (const cmd of publishedCommands) {
                    if (!isCommandCompatibleWithPlatform(cmd, platform)) continue;
                    if (!isCommandVisibleForRole(cmd, role)) continue;

                    const locCmd = await TranslationService.resolveLocalizedFields(
                        "command",
                        cmd.commandKey,
                        lang,
                        {
                            commandName: cmd.commandName,
                            shortDescription: cmd.shortDescription
                        }
                    );

                    const formatted = formatSyntaxForPlatform(cmd, platform, prefixes);
                    const catName = categoryNameMap.get(cmd.categoryId) || cmd.categoryId;

                    if (!needle) {
                        matchedCommands.push({
                            commandKey: cmd.commandKey,
                            commandName: locCmd.data.commandName,
                            shortDescription: locCmd.data.shortDescription,
                            syntax: formatted.primarySyntax,
                            categoryId: cmd.categoryId,
                            categoryName: catName,
                            requiredPermissions: cmd.requiredPermissions,
                            score: 1
                        });
                        continue;
                    }

                    let score = 0;
                    const keyLower = cmd.commandKey.toLowerCase();
                    const nameLower = locCmd.data.commandName.toLowerCase();
                    const engNameLower = cmd.commandName.toLowerCase();
                    const descLower = locCmd.data.shortDescription.toLowerCase();
                    const engDescLower = cmd.shortDescription.toLowerCase();
                    const syntaxLower = formatted.primarySyntax.toLowerCase();
                    const allAliases = formatted.aliases.map((a) => a.toLowerCase());
                    const tagsLower = (cmd.tags || []).map((t) => t.toLowerCase());

                    if (keyLower === normalizedCmdNeedle || allAliases.includes(normalizedCmdNeedle)) {
                        score += 100;
                    } else if (
                        keyLower.startsWith(normalizedCmdNeedle) ||
                        allAliases.some((a) => a.startsWith(normalizedCmdNeedle))
                    ) {
                        score += 70;
                    } else if (
                        keyLower.includes(normalizedCmdNeedle) ||
                        allAliases.some((a) => a.includes(normalizedCmdNeedle))
                    ) {
                        score += 45;
                    }

                    if (nameLower.includes(needle) || engNameLower.includes(needle)) score += 40;
                    if (syntaxLower.includes(needle)) score += 35;
                    if (tagsLower.some((t) => t.includes(needle))) score += 25;
                    if (catName.toLowerCase().includes(needle)) score += 20;
                    if (descLower.includes(needle) || engDescLower.includes(needle)) score += 15;

                    if (score > 0) {
                        matchedCommands.push({
                            commandKey: cmd.commandKey,
                            commandName: locCmd.data.commandName,
                            shortDescription: locCmd.data.shortDescription,
                            syntax: formatted.primarySyntax,
                            categoryId: cmd.categoryId,
                            categoryName: catName,
                            requiredPermissions: cmd.requiredPermissions,
                            score
                        });
                    }
                }

                matchedCommands.sort((a, b) => b.score - a.score || a.commandKey.localeCompare(b.commandKey));

                const matchedGuides: SearchGuideHit[] = [];
                for (const guide of publishedGuides) {
                    const locGuide = await TranslationService.resolveLocalizedFields(
                        "guide",
                        guide.guideId,
                        lang,
                        { title: guide.title, intro: guide.intro }
                    );

                    if (!needle) {
                        matchedGuides.push({
                            guideId: guide.guideId,
                            title: locGuide.data.title,
                            intro: locGuide.data.intro,
                            relatedCommandKey: guide.relatedCommandKey,
                            score: 1
                        });
                        continue;
                    }

                    let score = 0;
                    if (
                        locGuide.data.title.toLowerCase().includes(needle) ||
                        guide.title.toLowerCase().includes(needle)
                    ) {
                        score += 50;
                    }
                    if (
                        locGuide.data.intro.toLowerCase().includes(needle) ||
                        guide.intro.toLowerCase().includes(needle)
                    ) {
                        score += 25;
                    }
                    if (guide.relatedCommandKey?.toLowerCase().includes(normalizedCmdNeedle)) {
                        score += 30;
                    }

                    if (score > 0) {
                        matchedGuides.push({
                            guideId: guide.guideId,
                            title: locGuide.data.title,
                            intro: locGuide.data.intro,
                            relatedCommandKey: guide.relatedCommandKey,
                            score
                        });
                    }
                }

                matchedGuides.sort((a, b) => b.score - a.score || a.guideId.localeCompare(b.guideId));

                return {
                    query: cleanQuery,
                    languageCode: lang,
                    commands: matchedCommands.slice(page * pageSize, (page + 1) * pageSize),
                    guides: matchedGuides.slice(0, 5),
                    totalCommands: matchedCommands.length,
                    totalGuides: matchedGuides.length,
                    page,
                    pageSize
                };
            },
            180
        );
    }

    public async getSearchIndexDiagnostics(): Promise<{
        publishedCommands: number;
        publishedGuides: number;
        publishedCategories: number;
        publishedTutorials: number;
        cacheVersion: number;
    }> {
        if (!isHelpDbAvailable()) return { publishedCommands: 0, publishedGuides: 0, publishedCategories: 0, publishedTutorials: 0, cacheVersion: await HelpCache.getPublishedVersion() };
        const cols = getHelpCollections();
        const [publishedCommands, publishedGuides, publishedCategories, publishedTutorials, cacheVersion] =
            await Promise.all([
                cols.commands.countDocuments({ status: "PUBLISHED" }).catch(() => 0),
                cols.guides.countDocuments({ status: "PUBLISHED" }).catch(() => 0),
                cols.categories.countDocuments({ status: "PUBLISHED" }).catch(() => 0),
                cols.tutorials.countDocuments({ status: "PUBLISHED" }).catch(() => 0),
                HelpCache.getPublishedVersion()
            ]);

        return {
            publishedCommands,
            publishedGuides,
            publishedCategories,
            publishedTutorials,
            cacheVersion
        };
    }
}

export const SearchService = new CentralizedSearchService();
