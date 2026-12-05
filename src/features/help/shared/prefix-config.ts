import { MongoStore } from "../../../data/mongo/client";
import { PostgresStore } from "../../../data/postgres/client";
import { HelpCommandDoc, HelpPlatform } from "./types";

const PREFIX_CONFIG_KEY = "userbot_command_prefixes";

export interface PlatformPrefixes {
    bot: string[];
    userbot: string[];
    web: string[];
}

export async function getConfiguredPlatformPrefixes(): Promise<PlatformPrefixes> {
    let rawPrefixes = process.env.USERBOT_PREFIXES || "";

    if (!rawPrefixes && PostgresStore.isPrimaryReady()) {
        const res = await PostgresStore.query<{ config_value: string }>(
            `SELECT config_value FROM system_config WHERE config_key = $1`,
            [PREFIX_CONFIG_KEY]
        ).catch(() => null);
        rawPrefixes = res?.rows[0]?.config_value || "";
    }

    if (!rawPrefixes) {
        try {
            const doc: any = await MongoStore.collections.vault.db
                .collection("bot_config")
                .findOne({ configKey: PREFIX_CONFIG_KEY });
            if (doc?.configValue) {
                rawPrefixes = String(doc.configValue);
            }
        } catch {}
    }

    const parsedUserbot = rawPrefixes
        ? rawPrefixes
              .split(/[,\s]+/)
              .map((p) => p.trim())
              .filter((p) => p.length > 0 && p.length <= 3)
        : [".", "#"];

    return {
        bot: ["/"],
        userbot: parsedUserbot.length > 0 ? parsedUserbot : [".", "#"],
        web: ["/"]
    };
}

export function formatSyntaxForPlatform(
    command: HelpCommandDoc,
    platform: HelpPlatform,
    prefixes: PlatformPrefixes
): {
    primarySyntax: string;
    alternativeSyntax: string[];
    aliases: string[];
    usageInstructions?: string;
    permissionNote?: string;
} {
    if (platform === "bot" && command.platformVariants?.bot?.syntax) {
        const v = command.platformVariants.bot;
        return {
            primarySyntax: v.syntax,
            alternativeSyntax: v.alternativeSyntax || command.alternativeSyntax || [],
            aliases: Array.from(new Set([...(command.aliases || []), ...(v.aliases || [])])),
            usageInstructions: v.usageInstructions,
            permissionNote: v.permissionNote
        };
    }

    if (platform === "userbot" && command.platformVariants?.userbot?.syntax) {
        const v = command.platformVariants.userbot;
        return {
            primarySyntax: v.syntax,
            alternativeSyntax: v.alternativeSyntax || command.alternativeSyntax || [],
            aliases: Array.from(new Set([...(command.aliases || []), ...(v.aliases || [])])),
            usageInstructions: v.usageInstructions,
            permissionNote: v.permissionNote
        };
    }

    const activePrefixes =
        platform === "bot"
            ? prefixes.bot
            : platform === "userbot"
            ? prefixes.userbot
            : prefixes.userbot;

    const primaryPrefix = activePrefixes[0] || (platform === "bot" ? "/" : ".");
    const rawSyntax = command.syntax.trim();
    const withoutLeadingPrefix = rawSyntax.replace(/^[/.#]+/, "");
    const primarySyntax = `${primaryPrefix}${withoutLeadingPrefix}`;

    const altList = new Set<string>(command.alternativeSyntax || []);
    if (platform === "userbot" && activePrefixes.length > 1) {
        for (const extraPrefix of activePrefixes.slice(1)) {
            altList.add(`${extraPrefix}${withoutLeadingPrefix}`);
        }
    }

    return {
        primarySyntax,
        alternativeSyntax: Array.from(altList),
        aliases: [...(command.aliases || [])]
    };
}
