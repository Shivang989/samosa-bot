import { MongoStore } from "../../../data/mongo/client";
import { PostgresStore } from "../../../data/postgres/client";
import { HelpAudit } from "../audit/help-audit";
import { getHelpCollections, isHelpDbAvailable } from "./collections";
import { HelpDashboardStats, SupportedLanguageConfig } from "./types";

const LANGUAGES_CONFIG_KEY = "help_supported_languages";

const DEFAULT_ENGLISH_LANGUAGE: SupportedLanguageConfig = {
    code: "en",
    name: "English",
    nativeName: "English",
    enabled: true,
    isDefault: true
};

export async function getConfiguredLanguages(): Promise<SupportedLanguageConfig[]> {
    let rawJson: string | null = null;

    if (PostgresStore.isPrimaryReady()) {
        const res = await PostgresStore.query<{ config_value: string }>(
            `SELECT config_value FROM system_config WHERE config_key = $1`,
            [LANGUAGES_CONFIG_KEY]
        ).catch(() => null);
        rawJson = res?.rows[0]?.config_value || null;
    }

    if (!rawJson) {
        try {
            const doc: any = await MongoStore.collections.vault.db
                .collection("bot_config")
                .findOne({ configKey: LANGUAGES_CONFIG_KEY });
            if (doc?.configValue) {
                rawJson = String(doc.configValue);
            }
        } catch {}
    }

    if (rawJson) {
        try {
            const parsed = JSON.parse(rawJson);
            if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed as SupportedLanguageConfig[];
            }
        } catch {}
    }

    return [DEFAULT_ENGLISH_LANGUAGE];
}

export async function fetchDocumentationDashboardStats(): Promise<HelpDashboardStats> {
    if (!isHelpDbAvailable()) { const l = await getConfiguredLanguages().catch(() => [DEFAULT_ENGLISH_LANGUAGE]); return { totalCommands: 0, publishedCommands: 0, draftCommands: 0, publishedGuides: 0, videoTutorials: 0, interactiveTutorials: 0, availableLanguages: l.filter((x) => x.enabled).length || 1, recentActivities: [] }; }
    const cols = getHelpCollections();

    const [
        totalCommands,
        publishedCommands,
        draftCommands,
        publishedGuides,
        videoTutorials,
        interactiveTutorials,
        languages,
        recentActivities
    ] = await Promise.all([
        cols.commands.countDocuments({ status: { $ne: "ARCHIVED" } }).catch(() => 0),
        cols.commands.countDocuments({ status: "PUBLISHED" }).catch(() => 0),
        cols.commands.countDocuments({ status: "DRAFT" }).catch(() => 0),
        cols.guides.countDocuments({ status: "PUBLISHED" }).catch(() => 0),
        cols.tutorials
            .countDocuments({ status: { $ne: "ARCHIVED" }, kind: "VIDEO_WRITTEN" })
            .catch(() => 0),
        cols.tutorials
            .countDocuments({
                status: { $ne: "ARCHIVED" },
                kind: { $in: ["STEP_BY_STEP", "QUIZ", "WORKFLOW"] }
            })
            .catch(() => 0),
        getConfiguredLanguages().catch(() => [DEFAULT_ENGLISH_LANGUAGE]),
        HelpAudit.listRecent(5, 0).catch(() => [])
    ]);

    const enabledLanguageCount = languages.filter((l) => l.enabled).length || 1;

    return {
        totalCommands,
        publishedCommands,
        draftCommands,
        publishedGuides,
        videoTutorials,
        interactiveTutorials,
        availableLanguages: enabledLanguageCount,
        recentActivities
    };
}
