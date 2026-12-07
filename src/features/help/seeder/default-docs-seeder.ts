import crypto from "crypto";
import { logger } from "../../../core/logger";
import { SpeedEngine } from "../../../speed/engine";
import { BotEvents } from "../../../telegram/bot/events";
import { HelpAudit } from "../audit/help-audit";
import { HelpCache } from "../cache/help-cache";
import { inspectCommandRuntimeAvailability } from "../commands/runtime-inspector";
import { getHelpCollections } from "../shared/collections";
import {
    HelpCategoryDoc,
    HelpCommandDoc,
    HelpGuideDoc,
    HelpTargetAudience,
    HelpTutorialDoc,
    PlatformCommandVariant,
    PlatformVisibility
} from "../shared/types";

export const SYSTEM_SEEDER_ACTOR_ID = "system_seeder";
export const SYSTEM_SEEDER_ACTOR_NAME = "Samosa Built-in Seeder";

export interface BuiltinCategorySpec {
    categoryId: string;
    name: string;
    description: string;
    icon: string;
    order: number;
    visibility?: PlatformVisibility;
}

export interface BuiltinCommandSpec {
    commandKey: string;
    commandName: string;
    shortDescription: string;
    categoryId: string;
    targetAudience: HelpTargetAudience;
    syntax: string;
    alternativeSyntax?: string[];
    aliases?: string[];
    requiredPermissions: "USER" | "ADMIN" | "OWNER";
    platformVariants?: {
        bot?: PlatformCommandVariant;
        userbot?: PlatformCommandVariant;
    };
    relatedGuideId?: string;
    relatedTutorialId?: string;
    tags?: string[];
    visibility?: PlatformVisibility;
    docOnly?: boolean;
}

export interface UnmappedRuntimeCommand {
    commandKey: string;
    platforms: Array<"bot" | "userbot">;
    runtimeDescription?: string;
    reason: string;
}

export interface DefaultSeedReport {
    seededCategories: string[];
    skippedCategories: string[];
    seededCommands: string[];
    skippedOwnerEditedCommands: string[];
    skippedUnchangedCommands: string[];
    implementedRuntimeCommands: string[];
    documentationOnlyCommands: string[];
    unmappedRuntimeCommands: UnmappedRuntimeCommand[];
    seededGuides: string[];
    skippedGuides: string[];
    seededTutorials: string[];
    skippedTutorials: string[];
}

export const BUILTIN_CATEGORIES: readonly BuiltinCategorySpec[] = [
    {
        categoryId: "system",
        name: "System & Diagnostics",
        description: "Core latency checks, session telemetry, resource optimization, and owner controls.",
        icon: "⚡",
        order: 1
    },
    {
        categoryId: "help",
        name: "Help & Control Panels",
        description: "Unified Help Center navigation, Owner Control Panel, and Documentation Manager commands.",
        icon: "📚",
        order: 2
    },
    {
        categoryId: "ai",
        name: "AI Assistant & Memory",
        description: "Autonomous away-mode proxy, long-term memory, custom personas, and sticker packs.",
        icon: "🤖",
        order: 3
    },
    {
        categoryId: "vault",
        name: "Encrypted Vault",
        description: "Save and retrieve personal notes, media attachments, and quick shortcuts.",
        icon: "🔐",
        order: 4
    },
    {
        categoryId: "moderation",
        name: "Group Moderation",
        description: "Member mentions, ghost-account cleanup, admin management, pinning, and sanctions.",
        icon: "🛡️",
        order: 5
    },
    {
        categoryId: "cleanup_presence",
        name: "Cleanup & Presence",
        description: "Message purging, self-destruct timers, AFK auto-replies, typing/online status, and invite links.",
        icon: "🧹",
        order: 6
    },
    {
        categoryId: "media_fun",
        name: "Media, Stickers & Fun",
        description: "Sticker conversion, quote stickers, TTS voice notes, translation, AI art, and arcade games.",
        icon: "🎨",
        order: 7
    },
    {
        categoryId: "automation",
        name: "Contacts, Tasks & Mirroring",
        description: "Quick-DM aliases, profile cloning, IST scheduled tasks, and automated chat mirroring.",
        icon: "⚙️",
        order: 8
    }
] as const;

export const BUILTIN_COMMANDS: readonly BuiltinCommandSpec[] = [
    // 1. System & Diagnostics
    {
        commandKey: "ping",
        commandName: "Ping & Latency",
        shortDescription: "Measure command latency and verify active session health.",
        categoryId: "system",
        targetAudience: "userbot",
        syntax: ".ping",
        alternativeSyntax: ["#ping"],
        requiredPermissions: "USER",
        tags: ["latency", "status", "health", "ping"]
    },
    {
        commandKey: "id",
        commandName: "Inspect IDs",
        shortDescription: "Display current chat ID, operator user ID, and replied user ID.",
        categoryId: "system",
        targetAudience: "userbot",
        syntax: ".id",
        alternativeSyntax: ["#id"],
        requiredPermissions: "USER",
        tags: ["id", "chat", "user", "inspect"]
    },
    {
        commandKey: "count",
        commandName: "Dialog Counter",
        shortDescription: "Count private chats, groups, channels, and bots on the connected account.",
        categoryId: "system",
        targetAudience: "userbot",
        syntax: ".count",
        alternativeSyntax: ["#count"],
        requiredPermissions: "USER",
        tags: ["dialogs", "stats", "groups", "channels"]
    },
    {
        commandKey: "optimize",
        commandName: "Resource Optimizer",
        shortDescription: "Run garbage collection cleanup and inspect live memory and CPU usage.",
        categoryId: "system",
        targetAudience: "userbot",
        syntax: ".optimize",
        alternativeSyntax: ["#optimize"],
        requiredPermissions: "USER",
        tags: ["memory", "cpu", "gc", "performance"]
    },
    {
        commandKey: "speed",
        commandName: "Speed Telemetry",
        shortDescription: "Display measured p50, p95, and p99 command execution latency metrics.",
        categoryId: "system",
        targetAudience: "userbot",
        syntax: ".speed",
        alternativeSyntax: ["#speed"],
        requiredPermissions: "USER",
        tags: ["benchmark", "p95", "p99", "telemetry"]
    },
    {
        commandKey: "owner",
        commandName: "Ownership Matrix",
        shortDescription: "Inspect Samosa root ownership configuration and 2FA encryption status.",
        categoryId: "system",
        targetAudience: "userbot",
        syntax: ".owner",
        alternativeSyntax: ["#owner"],
        requiredPermissions: "OWNER",
        tags: ["owner", "security", "admin"]
    },
    {
        commandKey: "ownerpass",
        commandName: "Encrypted 2FA Vault",
        shortDescription: "Store, audit, or clear AES-256-GCM encrypted owner 2FA password.",
        categoryId: "system",
        targetAudience: "userbot",
        syntax: ".ownerpass <set|status|clear>",
        alternativeSyntax: ["#ownerpass <set|status|clear>"],
        requiredPermissions: "OWNER",
        tags: ["2fa", "encryption", "security", "owner"]
    },

    // 2. Help & Control Panels
    {
        commandKey: "help",
        commandName: "Samosa Help Center",
        shortDescription: "Open the localized Samosa Help Center, search commands, guides, and interactive tutorials.",
        categoryId: "help",
        targetAudience: "both",
        syntax: ".help [query|command]",
        alternativeSyntax: ["#help [query|command]", "/help"],
        aliases: ["h", "docs"],
        requiredPermissions: "USER",
        platformVariants: {
            bot: {
                syntax: "/help",
                usageInstructions: "Opens the interactive inline Help Center menu in Telegram Bot DM."
            },
            userbot: {
                syntax: ".help [search <kw>|guide <id>|tutorial <id>|lang <code>]",
                alternativeSyntax: ["#help", ".h", ".docs"],
                aliases: ["h", "docs"],
                usageInstructions: "Works with both '.' and '#' prefixes in any chat."
            }
        },
        relatedGuideId: "getting_started_guide",
        relatedTutorialId: "samosa_quickstart_tutorial",
        tags: ["help", "docs", "guide", "tutorial", "search"]
    },
    {
        commandKey: "start",
        commandName: "Bot Dashboard",
        shortDescription: "Launch the Samosa Concierge Bot main menu, session login, and quick links.",
        categoryId: "help",
        targetAudience: "bot",
        syntax: "/start",
        requiredPermissions: "USER",
        platformVariants: {
            bot: {
                syntax: "/start",
                usageInstructions: "Send /start in private DM with the Samosa Bot."
            }
        },
        visibility: { bot: true, userbot: false, web: true },
        tags: ["start", "login", "dashboard", "bot"]
    },
    {
        commandKey: "panel",
        commandName: "Owner Control Panel",
        shortDescription: "Open the Owner Control Panel for runtime metrics, sessions, and documentation management.",
        categoryId: "help",
        targetAudience: "bot",
        syntax: "/panel",
        requiredPermissions: "OWNER",
        platformVariants: {
            bot: {
                syntax: "/panel",
                usageInstructions: "Available exclusively in private Bot DM for configured OWNER_IDS."
            }
        },
        visibility: { bot: true, userbot: false, web: false },
        tags: ["panel", "owner", "admin", "control"]
    },
    {
        commandKey: "docs",
        commandName: "Documentation Manager",
        shortDescription: "Open the Documentation Manager dashboard to manage commands, guides, translations, and publishing.",
        categoryId: "help",
        targetAudience: "bot",
        syntax: "/docs",
        requiredPermissions: "ADMIN",
        platformVariants: {
            bot: {
                syntax: "/docs",
                usageInstructions: "Available in private Bot DM for Root Owners and delegated Documentation Admins."
            }
        },
        visibility: { bot: true, userbot: false, web: false },
        tags: ["docs", "cms", "documentation", "admin"]
    },
    {
        commandKey: "dmui",
        commandName: "DM /start Customizer",
        shortDescription: "Configure custom welcome text, media, and template variables for private /start messages.",
        categoryId: "help",
        targetAudience: "bot",
        syntax: "/dmui",
        requiredPermissions: "OWNER",
        platformVariants: {
            bot: {
                syntax: "/dmui",
                usageInstructions: "Owner-only private DM builder for customizing /start greetings."
            }
        },
        visibility: { bot: true, userbot: false, web: false },
        tags: ["dmui", "welcome", "start", "template"]
    },
    {
        commandKey: "cancel",
        commandName: "Cancel Active Input",
        shortDescription: "Cancel any pending multi-step interactive workflow in Bot DM.",
        categoryId: "help",
        targetAudience: "bot",
        syntax: "/cancel",
        requiredPermissions: "USER",
        platformVariants: {
            bot: {
                syntax: "/cancel",
                usageInstructions: "Aborts active login, panel, or documentation editor input prompts."
            }
        },
        visibility: { bot: true, userbot: false, web: true },
        tags: ["cancel", "abort", "reset"]
    },
    {
        commandKey: "faq",
        commandName: "Frequently Asked Questions",
        shortDescription: "Browse published Frequently Asked Questions for Samosa Bot and Userbot.",
        categoryId: "help",
        targetAudience: "both",
        syntax: ".faq",
        aliases: ["faqs"],
        requiredPermissions: "USER",
        platformVariants: {
            bot: {
                syntax: "/faq",
                aliases: ["/faqs"],
                usageInstructions: "Send /faq in Bot DM to browse categorized FAQs."
            },
            userbot: {
                syntax: ".faq",
                aliases: ["#faq", ".faqs"],
                usageInstructions: "Run .faq in any chat to view Userbot FAQs."
            }
        },
        visibility: { bot: true, userbot: true, web: true },
        tags: ["faq", "questions", "help", "support"]
    },

    // 3. AI Assistant & Memory
    {
        commandKey: "assist",
        commandName: "AI Away Proxy",
        shortDescription: "Toggle autonomous AI away-mode proxy that replies on your behalf when inactive.",
        categoryId: "ai",
        targetAudience: "userbot",
        syntax: ".assist <on|off|away <minutes>>",
        alternativeSyntax: ["#assist <on|off|away <minutes>>"],
        requiredPermissions: "USER",
        tags: ["ai", "assist", "auto-reply", "proxy"]
    },
    {
        commandKey: "memory",
        commandName: "AI Long-Term Memory",
        shortDescription: "Add, list, delete, or clear isolated AI long-term memory facts.",
        categoryId: "ai",
        targetAudience: "userbot",
        syntax: ".memory <add|list|del|clear> [text|id]",
        alternativeSyntax: ["#memory <add|list|del|clear>"],
        requiredPermissions: "USER",
        tags: ["ai", "memory", "context", "facts"]
    },
    {
        commandKey: "savememory",
        commandName: "AI Persona Directives",
        shortDescription: "Set or inspect custom AI persona instructions used by Samosa Assist.",
        categoryId: "ai",
        targetAudience: "userbot",
        syntax: ".savememory <directive>",
        alternativeSyntax: ["#savememory <directive>", ".checkmemory"],
        aliases: ["checkmemory"],
        requiredPermissions: "USER",
        tags: ["ai", "persona", "prompt", "memory"]
    },
    {
        commandKey: "assistpack",
        commandName: "AI Sticker Packs",
        shortDescription: "Import, inspect, list, or delete personal sticker packs for AI Assist replies.",
        categoryId: "ai",
        targetAudience: "userbot",
        syntax: ".assistpack <import|list|del> [pack_name]",
        alternativeSyntax: ["#assistpack", ".assistpackdlt <pack_name>"],
        aliases: ["assistpackdlt"],
        requiredPermissions: "USER",
        tags: ["ai", "stickers", "pack"]
    },

    // 4. Encrypted Vault
    {
        commandKey: "save",
        commandName: "Save to Vault",
        shortDescription: "Save a replied text note or media attachment into your personal vault.",
        categoryId: "vault",
        targetAudience: "userbot",
        syntax: ".save <key_name>",
        alternativeSyntax: ["#save <key_name>", ".s <key_name>"],
        requiredPermissions: "USER",
        relatedGuideId: "vault_usage_guide",
        tags: ["vault", "save", "notes", "storage"]
    },
    {
        commandKey: "list",
        commandName: "List Vault Items",
        shortDescription: "List all saved note and media keys in your personal vault.",
        categoryId: "vault",
        targetAudience: "userbot",
        syntax: ".list",
        alternativeSyntax: ["#list"],
        requiredPermissions: "USER",
        relatedGuideId: "vault_usage_guide",
        tags: ["vault", "list", "keys"]
    },
    {
        commandKey: "get",
        commandName: "Retrieve Vault Item",
        shortDescription: "Retrieve and send a saved vault note or media attachment by key name.",
        categoryId: "vault",
        targetAudience: "userbot",
        syntax: ".get <key_name>",
        alternativeSyntax: ["#get <key_name>"],
        requiredPermissions: "USER",
        relatedGuideId: "vault_usage_guide",
        tags: ["vault", "get", "retrieve", "notes"]
    },

    // 5. Group Moderation
    {
        commandKey: "tagall",
        commandName: "Mention All Members",
        shortDescription: "Mention group members cleanly using single-letter UTF-16 entities.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".tagall [announcement_text]",
        alternativeSyntax: ["#tagall [text]", ".tag [text]"],
        aliases: ["tag"],
        requiredPermissions: "USER",
        tags: ["group", "mention", "tagall", "announcement"]
    },
    {
        commandKey: "stop",
        commandName: "Stop Active Mention Loop",
        shortDescription: "Immediately stop a running .tagall mention loop in the current chat.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".stop",
        alternativeSyntax: ["#stop"],
        requiredPermissions: "USER",
        tags: ["stop", "tagall", "abort"]
    },
    {
        commandKey: "da",
        commandName: "Count Deleted Accounts",
        shortDescription: "Scan and count deleted (ghost) accounts in the current group.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".da",
        alternativeSyntax: ["#da"],
        requiredPermissions: "USER",
        tags: ["deleted", "ghost", "audit", "group"]
    },
    {
        commandKey: "rda",
        commandName: "Purge Deleted Accounts",
        shortDescription: "Remove deleted (ghost) accounts from the current group.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".rda",
        alternativeSyntax: ["#rda"],
        requiredPermissions: "USER",
        tags: ["deleted", "ghost", "clean", "group"]
    },
    {
        commandKey: "admins",
        commandName: "List Chat Admins",
        shortDescription: "List all administrators and their titles in the current chat.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".admins",
        alternativeSyntax: ["#admins"],
        requiredPermissions: "USER",
        tags: ["admins", "staff", "group"]
    },
    {
        commandKey: "pin",
        commandName: "Pin Replied Message",
        shortDescription: "Pin the replied message in the current chat (supports silent pinning).",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".pin [silent]",
        alternativeSyntax: ["#pin [silent]"],
        requiredPermissions: "USER",
        tags: ["pin", "message", "group"]
    },
    {
        commandKey: "promote",
        commandName: "Promote Admin",
        shortDescription: "Promote a replied or specified user to admin with tier presets (1/2/3) or custom title.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".promote [1|2|3|custom_title]",
        alternativeSyntax: ["#promote [tier]"],
        requiredPermissions: "USER",
        tags: ["promote", "admin", "rights", "moderation"]
    },
    {
        commandKey: "demote",
        commandName: "Demote Admin",
        shortDescription: "Revoke administrator rights from a replied or specified user.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".demote [id|@username]",
        alternativeSyntax: ["#demote [id|@username]"],
        requiredPermissions: "USER",
        tags: ["demote", "admin", "moderation"]
    },
    {
        commandKey: "kick",
        commandName: "Kick Participant",
        shortDescription: "Kick a replied or specified participant from the current group.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".kick [id|@username]",
        alternativeSyntax: ["#kick [id|@username]"],
        requiredPermissions: "USER",
        tags: ["kick", "remove", "moderation"]
    },
    {
        commandKey: "ban",
        commandName: "Ban User",
        shortDescription: "Permanently ban a replied or specified user from the current group.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".ban [id|@username]",
        alternativeSyntax: ["#ban [id|@username]"],
        requiredPermissions: "USER",
        tags: ["ban", "moderation", "security"]
    },
    {
        commandKey: "unban",
        commandName: "Unban User",
        shortDescription: "Lift a ban for a replied or specified user in the current group.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".unban [id|@username]",
        alternativeSyntax: ["#unban [id|@username]"],
        requiredPermissions: "USER",
        tags: ["unban", "moderation"]
    },
    {
        commandKey: "mute",
        commandName: "Mute User",
        shortDescription: "Restrict a replied or specified user from sending messages in the current group.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".mute [id|@username]",
        alternativeSyntax: ["#mute [id|@username]"],
        requiredPermissions: "USER",
        tags: ["mute", "restrict", "moderation"]
    },
    {
        commandKey: "unmute",
        commandName: "Unmute User",
        shortDescription: "Restore message-sending rights for a muted user.",
        categoryId: "moderation",
        targetAudience: "userbot",
        syntax: ".unmute [id|@username]",
        alternativeSyntax: ["#unmute [id|@username]"],
        requiredPermissions: "USER",
        tags: ["unmute", "moderation"]
    },

    // 6. Cleanup & Presence
    {
        commandKey: "d",
        commandName: "Delete Replied Message",
        shortDescription: "Delete both the replied message and your trigger command immediately.",
        categoryId: "cleanup_presence",
        targetAudience: "userbot",
        syntax: ".d",
        alternativeSyntax: ["#d"],
        requiredPermissions: "USER",
        tags: ["delete", "purge", "cleanup"]
    },
    {
        commandKey: "dall",
        commandName: "Bulk Delete Messages",
        shortDescription: "Delete the most recent N messages in the current chat.",
        categoryId: "cleanup_presence",
        targetAudience: "userbot",
        syntax: ".dall <count>",
        alternativeSyntax: ["#dall <count>"],
        requiredPermissions: "USER",
        tags: ["delete", "bulk", "purge", "cleanup"]
    },
    {
        commandKey: "destruct",
        commandName: "Self-Destruct Message",
        shortDescription: "Send a message that automatically deletes itself after N seconds.",
        categoryId: "cleanup_presence",
        targetAudience: "userbot",
        syntax: ".destruct <seconds> <message>",
        alternativeSyntax: ["#destruct <seconds> <message>"],
        requiredPermissions: "USER",
        tags: ["timer", "ephemeral", "self-destruct"]
    },
    {
        commandKey: "afk",
        commandName: "AFK Auto-Reply",
        shortDescription: "Toggle Away-From-Keyboard status with an optional custom away reason.",
        categoryId: "cleanup_presence",
        targetAudience: "userbot",
        syntax: ".afk [reason]",
        alternativeSyntax: ["#afk [reason]"],
        requiredPermissions: "USER",
        tags: ["afk", "away", "status", "auto-reply"]
    },
    {
        commandKey: "online",
        commandName: "Always Online Presence",
        shortDescription: "Keep your Telegram account status continuously marked as online.",
        categoryId: "cleanup_presence",
        targetAudience: "userbot",
        syntax: ".online <on|off>",
        alternativeSyntax: ["#online <on|off>"],
        requiredPermissions: "USER",
        tags: ["online", "presence", "status"]
    },
    {
        commandKey: "typing",
        commandName: "Continuous Typing Indicator",
        shortDescription: "Simulate a continuous typing action in the current chat.",
        categoryId: "cleanup_presence",
        targetAudience: "userbot",
        syntax: ".typing <on|off>",
        alternativeSyntax: ["#typing <on|off>"],
        requiredPermissions: "USER",
        tags: ["typing", "presence", "action"]
    },
    {
        commandKey: "link",
        commandName: "Export Invite Link",
        shortDescription: "Export the current chat's invite link or send it directly via DM.",
        categoryId: "cleanup_presence",
        targetAudience: "userbot",
        syntax: ".link [user_id|@username]",
        alternativeSyntax: ["#link"],
        requiredPermissions: "USER",
        tags: ["invite", "link", "group"]
    },

    // 7. Media, Stickers & Fun
    {
        commandKey: "sticker",
        commandName: "Convert Image to Sticker",
        shortDescription: "Convert a replied photo or static image into a Telegram WebP sticker.",
        categoryId: "media_fun",
        targetAudience: "userbot",
        syntax: ".sticker",
        alternativeSyntax: ["#sticker", ".s"],
        requiredPermissions: "USER",
        tags: ["sticker", "webp", "image", "convert"]
    },
    {
        commandKey: "s",
        commandName: "Smart Vault / Sticker Shortcut",
        shortDescription: "Smart dual-purpose shortcut: `.s <name>` saves to vault; `.s` on a photo creates a sticker.",
        categoryId: "media_fun",
        targetAudience: "userbot",
        syntax: ".s [vault_name]",
        alternativeSyntax: ["#s [vault_name]"],
        requiredPermissions: "USER",
        tags: ["shortcut", "vault", "sticker"]
    },
    {
        commandKey: "q",
        commandName: "Quote Sticker",
        shortDescription: "Render a replied message with sender avatar and name as a quote sticker.",
        categoryId: "media_fun",
        targetAudience: "userbot",
        syntax: ".q",
        alternativeSyntax: ["#q"],
        requiredPermissions: "USER",
        tags: ["quote", "sticker", "meme"]
    },
    {
        commandKey: "say",
        commandName: "Text-to-Speech Voice Note",
        shortDescription: "Convert inline or replied text into a Telegram voice note.",
        categoryId: "media_fun",
        targetAudience: "userbot",
        syntax: ".say <text>",
        alternativeSyntax: ["#say <text>"],
        requiredPermissions: "USER",
        tags: ["tts", "voice", "audio", "speech"]
    },
    {
        commandKey: "tsay",
        commandName: "Translate & Speak",
        shortDescription: "Translate text into a target language and send it as a voice note.",
        categoryId: "media_fun",
        targetAudience: "userbot",
        syntax: ".tsay <lang_code> <text>",
        alternativeSyntax: ["#tsay <lang_code> <text>"],
        requiredPermissions: "USER",
        tags: ["translate", "tts", "voice"]
    },
    {
        commandKey: "tr",
        commandName: "Translate Text",
        shortDescription: "Translate replied or inline text into English or a specified target language.",
        categoryId: "media_fun",
        targetAudience: "userbot",
        syntax: ".tr [target_lang] [text]",
        alternativeSyntax: ["#tr [target_lang] [text]"],
        requiredPermissions: "USER",
        tags: ["translate", "language", "text"]
    },
    {
        commandKey: "pat",
        commandName: "Animated Head-Pat",
        shortDescription: "Send an animated head-pat GIF replying to a user.",
        categoryId: "media_fun",
        targetAudience: "userbot",
        syntax: ".pat",
        alternativeSyntax: ["#pat"],
        requiredPermissions: "USER",
        tags: ["fun", "gif", "pat"]
    },
    {
        commandKey: "draw",
        commandName: "AI Image Generator",
        shortDescription: "Generate AI artwork directly from a descriptive text prompt.",
        categoryId: "media_fun",
        targetAudience: "userbot",
        syntax: ".draw <prompt>",
        alternativeSyntax: ["#draw <prompt>"],
        requiredPermissions: "USER",
        tags: ["ai", "image", "draw", "art"]
    },
    {
        commandKey: "game",
        commandName: "Arcade Dice & Games",
        shortDescription: "Send an interactive Telegram animated dice, dart, basketball, football, or slot game.",
        categoryId: "media_fun",
        targetAudience: "userbot",
        syntax: ".game [dice|dart|basketball|football|bowling|slot]",
        alternativeSyntax: ["#game"],
        requiredPermissions: "USER",
        tags: ["game", "dice", "fun"]
    },

    // 8. Contacts, Profile, Tasks & Mirroring
    {
        commandKey: "check",
        commandName: "Check Samosa Session",
        shortDescription: "Verify whether the replied user has an active connected Samosa session.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".check",
        alternativeSyntax: ["#check"],
        requiredPermissions: "USER",
        tags: ["check", "session", "user"]
    },
    {
        commandKey: "dmsave",
        commandName: "Save Quick-DM Alias",
        shortDescription: "Save a short alias mapped to a Telegram user ID or username for fast DMs.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".dmsave <alias> <user_id|@username>",
        alternativeSyntax: ["#dmsave <alias> <target>"],
        requiredPermissions: "USER",
        tags: ["dm", "alias", "contacts"]
    },
    {
        commandKey: "dmsavedlt",
        commandName: "Delete Quick-DM Alias",
        shortDescription: "Remove a saved quick-DM alias or target user mapping.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".dmsavedlt <alias>",
        alternativeSyntax: ["#dmsavedlt <alias>"],
        requiredPermissions: "USER",
        tags: ["dm", "alias", "delete"]
    },
    {
        commandKey: "dmlist",
        commandName: "List Quick-DM Aliases",
        shortDescription: "Display all saved quick-DM contact aliases.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".dmlist",
        alternativeSyntax: ["#dmlist"],
        requiredPermissions: "USER",
        tags: ["dm", "alias", "list"]
    },
    {
        commandKey: "dm",
        commandName: "Send Quick DM",
        shortDescription: "Send text or forward a replied message directly to a saved alias or user ID.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".dm <alias|user_id|@username> [message]",
        alternativeSyntax: ["#dm <alias|target> [message]"],
        requiredPermissions: "USER",
        tags: ["dm", "message", "forward"]
    },
    {
        commandKey: "clone",
        commandName: "Clone User Profile",
        shortDescription: "Back up your current profile and clone the replied user's name, bio, and photo.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".clone",
        alternativeSyntax: ["#clone"],
        requiredPermissions: "USER",
        tags: ["profile", "clone", "backup"]
    },
    {
        commandKey: "return",
        commandName: "Restore Original Profile",
        shortDescription: "Restore your original backed-up profile name, bio, and profile photos.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".return",
        alternativeSyntax: ["#return", ".wapis"],
        aliases: ["wapis"],
        requiredPermissions: "USER",
        tags: ["profile", "restore", "return"]
    },
    {
        commandKey: "set",
        commandName: "Schedule Native Telegram Message",
        shortDescription: "Schedule a native Telegram cloud message using IST (UTC+5:30) date and time.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".set <DD/MM/YYYY HH:mm> <message>",
        alternativeSyntax: ["#set <DD/MM/YYYY HH:mm> <message>"],
        requiredPermissions: "USER",
        tags: ["schedule", "ist", "timer", "message"]
    },
    {
        commandKey: "dbset",
        commandName: "Schedule Recurring Worker Task",
        shortDescription: "Schedule a persistent recurring message executed by Samosa's background worker.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".dbset <interval_seconds> <repeat_count> <message>",
        alternativeSyntax: ["#dbset <interval_seconds> <repeat_count> <message>"],
        requiredPermissions: "USER",
        tags: ["schedule", "recurring", "worker", "automation"]
    },
    {
        commandKey: "tasks",
        commandName: "List Scheduled Tasks",
        shortDescription: "List active and pending scheduled background worker tasks.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".tasks",
        alternativeSyntax: ["#tasks"],
        requiredPermissions: "USER",
        tags: ["tasks", "schedule", "list"]
    },
    {
        commandKey: "canceltask",
        commandName: "Cancel Scheduled Task",
        shortDescription: "Cancel a pending scheduled database worker task by ID.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".canceltask <task_id>",
        alternativeSyntax: ["#canceltask <task_id>"],
        requiredPermissions: "USER",
        tags: ["tasks", "cancel", "schedule"]
    },
    {
        commandKey: "watch",
        commandName: "Start Chat Mirroring",
        shortDescription: "Mirror incoming messages from the current chat into a destination chat ID.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".watch <destination_chat_id>",
        alternativeSyntax: ["#watch <destination_chat_id>"],
        requiredPermissions: "USER",
        tags: ["archive", "mirror", "forward", "watch"]
    },
    {
        commandKey: "unwatch",
        commandName: "Stop Chat Mirroring",
        shortDescription: "Stop mirroring messages from the current or specified source chat ID.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".unwatch [source_chat_id]",
        alternativeSyntax: ["#unwatch [source_chat_id]"],
        requiredPermissions: "USER",
        tags: ["archive", "unwatch", "stop"]
    },
    {
        commandKey: "watchers",
        commandName: "List Chat Mirror Rules",
        shortDescription: "Display all active source-to-destination chat mirroring rules.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".watchers",
        alternativeSyntax: ["#watchers"],
        requiredPermissions: "USER",
        tags: ["archive", "watchers", "list"]
    },
    {
        commandKey: "fetch",
        commandName: "Batch Fetch Chat History",
        shortDescription: "Copy recent messages from a source chat into a destination chat.",
        categoryId: "automation",
        targetAudience: "userbot",
        syntax: ".fetch <source_chat_id> <destination_chat_id> [limit]",
        alternativeSyntax: ["#fetch <source_id> <dest_id> [limit]"],
        requiredPermissions: "USER",
        tags: ["archive", "fetch", "history", "export"]
    }
] as const;

const BUILTIN_GUIDES: readonly Omit<
    HelpGuideDoc,
    "_id" | "createdBy" | "updatedBy" | "createdAt" | "updatedAt"
>[] = [
    {
        guideId: "getting_started_guide",
        title: "Getting Started with Samosa Bot & Userbot",
        intro: "Learn how to navigate Samosa's dual-prefix Userbot commands, Bot DM menus, and Help Center.",
        relatedCommandKey: "help",
        blocks: [
            {
                blockId: "gs_intro",
                type: "intro",
                title: "Dual-Platform Architecture",
                content:
                    "Samosa combines a Telegram Bot (/help, /start, /panel) with a high-speed MTProto Userbot (.help, #help) backed by a unified documentation engine."
            },
            {
                blockId: "gs_steps",
                type: "steps",
                title: "Quick Navigation",
                content: "Follow these steps to explore commands:",
                items: [
                    "Send /help in Bot DM or .help in any Userbot chat.",
                    "Browse by category or search keywords with `.help search <keyword>`.",
                    "Switch your display language anytime via `.help lang <code>` or the Bot Language button."
                ]
            },
            {
                blockId: "gs_faq",
                type: "faq",
                title: "Do both . and # prefixes work for Userbot commands?",
                content:
                    "Yes. Every Userbot command responds identically to both `.` and `#` prefixes (for example, `.ping` and `#ping`)."
            }
        ],
        mediaIds: [],
        tutorialIds: ["samosa_quickstart_tutorial"],
        visibility: { bot: true, userbot: true, web: true },
        status: "PUBLISHED",
        version: 1
    },
    {
        guideId: "vault_usage_guide",
        title: "Personal Vault & Smart Shortcut Guide",
        intro: "Store reusable notes, templates, and media attachments securely and retrieve them in milliseconds.",
        relatedCommandKey: "save",
        blocks: [
            {
                blockId: "vault_exp",
                type: "explanation",
                title: "How Vault Keys Work",
                content:
                    "Reply to any text message, photo, video, or document with `.save <name>` (or `.s <name>`). Retrieve it later in any chat with `.get <name>`."
            },
            {
                blockId: "vault_note",
                type: "note",
                title: "Smart `.s` Disambiguation",
                content:
                    "Running `.s` with a name (e.g. `.s rules`) saves to your vault, whereas running `.s` alone while replying to a photo converts it into a WebP sticker."
            }
        ],
        mediaIds: [],
        tutorialIds: [],
        visibility: { bot: true, userbot: true, web: true },
        status: "PUBLISHED",
        version: 1
    }
];

const BUILTIN_TUTORIALS: readonly Omit<
    HelpTutorialDoc,
    "_id" | "createdBy" | "updatedBy" | "createdAt" | "updatedAt"
>[] = [
    {
        tutorialId: "samosa_quickstart_tutorial",
        title: "Samosa Quick-Start Walkthrough",
        summary: "A 2-step interactive introduction to Samosa prefixes and Help Center discovery.",
        kind: "STEP_BY_STEP",
        relatedCommandKey: "help",
        relatedGuideId: "getting_started_guide",
        steps: [
            {
                stepId: "qs_step_1",
                order: 1,
                title: "Dual Prefix Execution",
                body: "In Samosa Userbot, every command can be triggered with either `.` or `#` — for example `.ping` and `#ping` execute the exact same handler."
            },
            {
                stepId: "qs_step_2",
                order: 2,
                title: "Quick Knowledge Check",
                body: "Verify how Samosa handles `.s` shortcuts.",
                isQuiz: true,
                question: "What does `.s` without arguments do when replying to an image?",
                options: [
                    { optionId: "A", label: "Converts the image into a Telegram sticker" },
                    { optionId: "B", label: "Deletes the chat history" },
                    { optionId: "C", label: "Exports chat invite links" }
                ],
                correctOptionId: "A",
                explanation: "`.s` alone converts a replied photo into a sticker, while `.s <name>` saves content to your vault."
            }
        ],
        mediaIds: [],
        visibility: { bot: true, userbot: true, web: true },
        status: "PUBLISHED",
        version: 1
    }
];

function defaultVisibilityForAudience(audience: HelpTargetAudience): PlatformVisibility {
    if (audience === "bot") return { bot: true, userbot: false, web: true };
    if (audience === "userbot") return { bot: false, userbot: true, web: true };
    return { bot: true, userbot: true, web: true };
}

function isOwnerOrAdminEdited(doc: {
    createdBy?: string;
    updatedBy?: string;
    version?: number;
}): boolean {
    if (doc.createdBy && doc.createdBy !== SYSTEM_SEEDER_ACTOR_ID) {
        return true;
    }
    if (doc.updatedBy && doc.updatedBy !== SYSTEM_SEEDER_ACTOR_ID) {
        return true;
    }
    if (typeof doc.version === "number" && doc.version > 1) {
        return true;
    }
    return false;
}

/**
 * Idempotent built-in documentation seeder.
 * - Never creates duplicate records.
 * - Never overwrites Owner- or Admin-edited documentation.
 * - Cross-checks live runtime commands (`SpeedEngine` + `BotEvents`) to distinguish
 *   implemented runtime commands from documentation-only entries.
 * - Reports any live runtime commands lacking curated metadata instead of inventing descriptions/syntax.
 */
export async function seedDefaultDocumentation(): Promise<DefaultSeedReport> {
    const cols = getHelpCollections();
    const now = new Date();

    const report: DefaultSeedReport = {
        seededCategories: [],
        skippedCategories: [],
        seededCommands: [],
        skippedOwnerEditedCommands: [],
        skippedUnchangedCommands: [],
        implementedRuntimeCommands: [],
        documentationOnlyCommands: [],
        unmappedRuntimeCommands: [],
        seededGuides: [],
        skippedGuides: [],
        seededTutorials: [],
        skippedTutorials: []
    };

    // 1. Seed Categories (never overwrite existing categories)
    for (const cat of BUILTIN_CATEGORIES) {
        const existing = await cols.categories.findOne({ categoryId: cat.categoryId });
        if (existing) {
            report.skippedCategories.push(cat.categoryId);
            continue;
        }

        const doc: HelpCategoryDoc = {
            categoryId: cat.categoryId,
            name: cat.name,
            description: cat.description,
            icon: cat.icon,
            order: cat.order,
            visibility: cat.visibility || { bot: true, userbot: true, web: true },
            status: "PUBLISHED",
            createdBy: SYSTEM_SEEDER_ACTOR_ID,
            updatedBy: SYSTEM_SEEDER_ACTOR_ID,
            createdAt: now,
            updatedAt: now
        };

        await cols.categories.insertOne(doc);
        report.seededCategories.push(cat.categoryId);
    }

    // 2. Seed Commands (cross-checking live runtime registration)
    const curatedMap = new Map<string, BuiltinCommandSpec>();
    for (const spec of BUILTIN_COMMANDS) {
        curatedMap.set(spec.commandKey, spec);

        const runtimeInfo = inspectCommandRuntimeAvailability(spec.commandKey, spec.targetAudience);
        const isRuntimeImplemented =
            runtimeInfo.botImplemented || runtimeInfo.userbotImplemented;

        if (isRuntimeImplemented) {
            report.implementedRuntimeCommands.push(spec.commandKey);
        } else {
            report.documentationOnlyCommands.push(spec.commandKey);
        }

        const existing = await cols.commands.findOne({ commandKey: spec.commandKey });
        if (existing) {
            if (isOwnerOrAdminEdited(existing)) {
                report.skippedOwnerEditedCommands.push(spec.commandKey);
            } else {
                report.skippedUnchangedCommands.push(spec.commandKey);
            }
            continue;
        }

        const visibility = spec.visibility || defaultVisibilityForAudience(spec.targetAudience);
        const doc: HelpCommandDoc = {
            commandKey: spec.commandKey,
            commandName: spec.commandName,
            shortDescription: spec.shortDescription,
            categoryId: spec.categoryId,
            targetAudience: spec.targetAudience,
            syntax: spec.syntax,
            alternativeSyntax: [...(spec.alternativeSyntax || [])],
            aliases: [...(spec.aliases || [])],
            requiredPermissions: spec.requiredPermissions,
            platformVariants: spec.platformVariants ? { ...spec.platformVariants } : {},
            relatedGuideId: spec.relatedGuideId,
            relatedTutorialId: spec.relatedTutorialId,
            tags: [...(spec.tags || [])],
            visibility,
            status: "PUBLISHED",
            version: 1,
            createdBy: SYSTEM_SEEDER_ACTOR_ID,
            updatedBy: SYSTEM_SEEDER_ACTOR_ID,
            createdAt: now,
            updatedAt: now
        };

        await cols.commands.insertOne(doc);
        await cols.revisions.insertOne({
            revisionId: crypto.randomUUID(),
            entityType: "command",
            entityId: spec.commandKey,
            version: 1,
            snapshot: { ...doc } as unknown as Record<string, unknown>,
            changeDescription: `Seeded built-in command '${spec.commandKey}' (${isRuntimeImplemented ? "runtime-verified" : "documentation-only"})`,
            updatedBy: SYSTEM_SEEDER_ACTOR_ID,
            createdAt: now
        });

        report.seededCommands.push(spec.commandKey);
    }

    // 3. Detect live runtime commands in SpeedEngine or BotEvents that have NO curated mapping
    //    (Never invent descriptions or syntax—report them transparently instead)
    const runtimeDiscovered = new Map<
        string,
        { platforms: Set<"bot" | "userbot">; runtimeDescription?: string }
    >();

    for (const ubCmd of SpeedEngine.registry.listPrimaryCommands()) {
        const cleanKey = ubCmd.name.toLowerCase().replace(/^[/.#]+/, "").trim();
        if (!cleanKey) continue;
        const entry = runtimeDiscovered.get(cleanKey) || {
            platforms: new Set<"bot" | "userbot">(),
            runtimeDescription: ubCmd.description
        };
        entry.platforms.add("userbot");
        runtimeDiscovered.set(cleanKey, entry);
    }

    for (const botCmd of BotEvents.listRegisteredBotCommands()) {
        const cleanKey = botCmd.toLowerCase().replace(/^[/.#]+/, "").trim();
        if (!cleanKey) continue;
        const entry = runtimeDiscovered.get(cleanKey) || {
            platforms: new Set<"bot" | "userbot">()
        };
        entry.platforms.add("bot");
        runtimeDiscovered.set(cleanKey, entry);
    }

    for (const [runtimeKey, meta] of runtimeDiscovered.entries()) {
        if (!curatedMap.has(runtimeKey)) {
            report.unmappedRuntimeCommands.push({
                commandKey: runtimeKey,
                platforms: Array.from(meta.platforms),
                runtimeDescription: meta.runtimeDescription,
                reason:
                    "Registered in live runtime without curated syntax/category mapping; skipped instead of inventing documentation."
            });
        }
    }

    // 4. Seed Built-in Guides (never overwrite existing guides)
    for (const guide of BUILTIN_GUIDES) {
        const existing = await cols.guides.findOne({ guideId: guide.guideId });
        if (existing) {
            report.skippedGuides.push(guide.guideId);
            continue;
        }
        const doc: HelpGuideDoc = {
            ...guide,
            createdBy: SYSTEM_SEEDER_ACTOR_ID,
            updatedBy: SYSTEM_SEEDER_ACTOR_ID,
            createdAt: now,
            updatedAt: now
        };
        await cols.guides.insertOne(doc);
        report.seededGuides.push(guide.guideId);
    }

    // 5. Seed Built-in Tutorials (never overwrite existing tutorials)
    for (const tut of BUILTIN_TUTORIALS) {
        const existing = await cols.tutorials.findOne({ tutorialId: tut.tutorialId });
        if (existing) {
            report.skippedTutorials.push(tut.tutorialId);
            continue;
        }
        const doc: HelpTutorialDoc = {
            ...tut,
            createdBy: SYSTEM_SEEDER_ACTOR_ID,
            updatedBy: SYSTEM_SEEDER_ACTOR_ID,
            createdAt: now,
            updatedAt: now
        };
        await cols.tutorials.insertOne(doc);
        report.seededTutorials.push(tut.tutorialId);
    }

    const totalNewItems =
        report.seededCategories.length +
        report.seededCommands.length +
        report.seededGuides.length +
        report.seededTutorials.length;

    if (totalNewItems > 0) {
        await HelpAudit.record({
            actorId: SYSTEM_SEEDER_ACTOR_ID,
            actorName: SYSTEM_SEEDER_ACTOR_NAME,
            action: "DEFAULT_DOCS_SEEDED",
            entityType: "system",
            entityId: "help_center",
            summary: `Seeded ${report.seededCategories.length} categories, ${report.seededCommands.length} commands, ${report.seededGuides.length} guides, ${report.seededTutorials.length} tutorials`
        });
        await HelpCache.bumpPublishedVersion();
    }

    logger.info("help_seeder", "seed_completed", {
        seededCategories: report.seededCategories.length,
        seededCommands: report.seededCommands.length,
        skippedOwnerEditedCommands: report.skippedOwnerEditedCommands.length,
        implementedRuntimeCommands: report.implementedRuntimeCommands.length,
        documentationOnlyCommands: report.documentationOnlyCommands.length,
        unmappedRuntimeCommands: report.unmappedRuntimeCommands.length
    });

    return report;
}
