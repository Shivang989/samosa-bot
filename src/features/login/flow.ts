import { CountryCode, getCountryCallingCode, isSupportedCountry } from "libphonenumber-js/max";
import { TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { ENV } from "../../config/env";
import { logger } from "../../core/logger";
import { BotEvents } from "../../telegram/bot/events";
import { ButtonRouter } from "../../telegram/router/buttons";
import { BotMessageContext } from "../../telegram/types";
import { UserAccounts } from "../../telegram/user/accounts";
import { buildMainDashboard, editMenuMessage } from "../menus/screens";
import { applyKeypadAction, buildOtpVerificationScreen } from "./code-input";
import { createLoginClient, requestTelegramOtp, verifyTelegramOtp } from "./code-request";
import { attemptResendVerificationCode } from "./code-resend";
import {
    COUNTRY_MATRIX_COLS,
    COUNTRY_PAGE_SIZE,
    formatCountryLabel,
    getAllCountries,
    getCountryByIso,
    paginateCountries
} from "./country";
import { formatRemainingTime, mapTelegramAuthError } from "./errors";
import { maskPhoneNumber, normalizeInternationalPhone } from "./phone-parser";
import { startQrLoginSession } from "./qr-login";
import { buildRateLimitCooldownMessage, loginRateLimiter } from "./rate-limit";
import { saveAndActivateUserSession } from "./session-save";
import {
    acquireLoginMutex,
    ActiveLoginSession,
    createFreshLoginSession,
    getActiveLoginStateForTest,
    initLoginFlowCoordinator,
    loadLoginSession,
    persistLoginSession,
    releaseLoginMutex,
    terminateLoginSession
} from "./state";
import { fetchTwoFaHint, verifyTelegramTwoFa } from "./two-step";

export { clearLoginState } from "./state-compat";
export { getActiveLoginStateForTest };

const MAX_INVALID_OTP_ATTEMPTS = 5;

async function deleteSensitiveMessage(message: any, botClient: TelegramClient): Promise<boolean> {
    if (typeof message?.delete === "function") {
        try {
            await message.delete({ revoke: true });
            return true;
        } catch {}
    }
    try {
        if (message?.id && message?.peerId && typeof botClient?.deleteMessages === "function") {
            await botClient.deleteMessages(message.peerId, [message.id], { revoke: true });
            return true;
        }
    } catch {}
    return false;
}

async function notifyOwnersOfApiCredentialIssue(botClient: TelegramClient, reason: string): Promise<void> {
    for (const ownerId of ENV.OWNER_IDS) {
        await botClient
            .sendMessage(ownerId, {
                message: `🚨 **Samosa Auth Configuration Alert**\n━━━━━━━━━━━━━━━━━━━━━━\n${reason}`
            })
            .catch(() => {});
    }
}

async function updateAuthPrompt(
    botClient: TelegramClient,
    targetPeer: any,
    session: ActiveLoginSession,
    text: string,
    buttons: ReturnType<typeof Button.inline>[][]
): Promise<void> {
    if (session.promptMessageId && typeof session.promptMessageId === "number") {
        try {
            await botClient.editMessage(targetPeer, {
                message: session.promptMessageId,
                text,
                buttons
            });
            return;
        } catch {}
    }
    try {
        const sent: any = await botClient.sendMessage(targetPeer, { message: text, buttons });
        if (sent?.id && typeof sent.id === "number") {
            session.promptMessageId = sent.id;
            await persistLoginSession(session);
        }
    } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errMsg.includes("ENTITY_BOUNDS_INVALID")) {
            try {
                const plainText = text.replace(/\*\*|`/g, "");
                const sent: any = await botClient.sendMessage(targetPeer, { message: plainText, buttons });
                if (sent?.id && typeof sent.id === "number") {
                    session.promptMessageId = sent.id;
                    await persistLoginSession(session);
                }
            } catch {}
        }
    }
}

function buildAlreadyConnectedScreen(userId: string, firstName?: string): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const identity = UserAccounts.getIdentity(userId);
    const name = (identity?.firstName || firstName || "User").trim();
    const usernameLine = identity?.username ? `\n• **Username:** @${identity.username}` : "";

    const text = [
        "🟢 **Account Already Connected**",
        "━━━━━━━━━━━━━━━━━━━━━━",
        `• **Status:** Connected & Active`,
        `• **Account:** ${name} (\`${userId}\`)${usernameLine}`,
        "",
        "Your Telegram assistant is already linked. Use **Manage Session** to restart, inspect health, or disconnect your active session."
    ].join("\n");

    const buttons = [
        [Button.inline("🟢 Manage Session", Buffer.from("menu_manage"))],
        [Button.inline("Back to Main Menu", Buffer.from("menu_home"))]
    ];

    return { text, buttons };
}

export function buildConnectEntryScreen(
    nonce: string,
    errorNotice?: string
): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const lines = [
        "🔐 Connect Your Assistant",
        "━━━━━━━━━━━━━━━━━━━━━━",
        "",
        "📱 Send phone number with your country code.",
        "",
        "Example: \"+91 9876543210\"",
        "",
        "🌍 Country will be detected automatically from your phone number.",
        "",
        "🔒 By connecting, you allow Samosa to assist your Telegram account. Your authentication information will be handled securely."
    ];

    if (errorNotice) {
        lines.push("", `⚠️ ${errorNotice}`);
    }

    const buttons: ReturnType<typeof Button.inline>[][] = [
        [Button.inline("Connect with QR", Buffer.from(`auth_qr:${nonce}`))],
        [Button.inline("Cancel", Buffer.from("auth_cancel"))]
    ];

    return { text: lines.join("\n"), buttons };
}

function findPageForCountry(iso: CountryCode | undefined, query = ""): number {
    if (!iso) return 0;
    const all = query ? paginateCountries(query, 0, 1000).items : getAllCountries();
    const idx = all.findIndex((c) => c.iso === iso);
    if (idx < 0) return 0;
    return Math.floor(idx / COUNTRY_PAGE_SIZE);
}

export function buildCountrySelectorScreen(
    session: ActiveLoginSession,
    page = 0,
    query = ""
): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const paged = paginateCountries(query, page, COUNTRY_PAGE_SIZE);
    const detectedMeta = getCountryByIso(session.detectedCountryIso || session.countryIso);
    const maskedDisplay = session.maskedPhone || (session.pendingDigits ? maskPhoneNumber(session.pendingDigits) : "");

    const lines = [
        "🌍 Select Your Country",
        "━━━━━━━━━━━━━━━━━━━━━━"
    ];

    if (maskedDisplay) {
        lines.push(`• **Number:** \`${maskedDisplay}\``);
    }

    if (detectedMeta && session.hadInternationalPrefix) {
        lines.push(`• **Detected Country:** ${formatCountryLabel(detectedMeta)}`);
        lines.push("", "Confirm the detected country below or select the correct country:");
    } else {
        lines.push("• **Country:** Not detected — please select your country");
        lines.push("", "Select your country from the list below:");
    }

    lines.push(`_(Page ${paged.page + 1} of ${paged.totalPages})_`);

    const buttons: ReturnType<typeof Button.inline>[][] = [];
    for (let i = 0; i < paged.items.length; i += COUNTRY_MATRIX_COLS) {
        const row = paged.items.slice(i, i + COUNTRY_MATRIX_COLS).map((c) => {
            const isDetected = Boolean(session.detectedCountryIso && c.iso === session.detectedCountryIso);
            const label = isDetected ? `✅ ${formatCountryLabel(c)}` : formatCountryLabel(c);
            return Button.inline(label, Buffer.from(`auth_pick_country:${session.nonce}:${c.iso}`));
        });
        buttons.push(row);
    }

    const prevPage = paged.page > 0 ? paged.page - 1 : 0;
    const nextPage = paged.page + 1 < paged.totalPages ? paged.page + 1 : paged.page;

    buttons.push([
        Button.inline("Previous", Buffer.from(`auth_countries:${session.nonce}:${prevPage}`)),
        Button.inline("Next", Buffer.from(`auth_countries:${session.nonce}:${nextPage}`)),
        Button.inline("Cancel", Buffer.from(`auth_country_cancel:${session.nonce}`))
    ]);

    return { text: lines.join("\n"), buttons };
}

function buildCountryConflictScreen(params: {
    nonce: string;
    originalE164: string;
    originalIso?: CountryCode;
    selectedIso: CountryCode;
    alternateE164?: string;
}): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const origMeta = getCountryByIso(params.originalIso);
    const selMeta = getCountryByIso(params.selectedIso);
    const origLabel = origMeta ? formatCountryLabel(origMeta) : params.originalE164;
    const selLabel = selMeta ? formatCountryLabel(selMeta) : params.selectedIso;

    const lines = [
        "⚠️ **Country Code Mismatch**",
        "━━━━━━━━━━━━━━━━━━━━━━",
        `Your phone number \`${maskPhoneNumber(params.originalE164)}\` belongs to **${origLabel}**, but you selected **${selLabel}**.`,
        "",
        "Please confirm which number you want to verify:"
    ];

    const buttons: ReturnType<typeof Button.inline>[][] = [
        [
            Button.inline(
                `Use ${maskPhoneNumber(params.originalE164)} (${origMeta?.iso || "Detected"})`,
                Buffer.from(`auth_conflict_keep:${params.nonce}`)
            )
        ]
    ];

    if (params.alternateE164 && selMeta) {
        buttons.push([
            Button.inline(
                `Use ${maskPhoneNumber(params.alternateE164)} (${selMeta.iso})`,
                Buffer.from(`auth_conflict_use_sel:${params.nonce}:${selMeta.iso}`)
            )
        ]);
    }

    buttons.push([Button.inline("Cancel", Buffer.from(`auth_country_cancel:${params.nonce}`))]);

    return { text: lines.join("\n"), buttons };
}

async function finalizeAuthorizedAccount(
    session: ActiveLoginSession,
    botClient: TelegramClient,
    expectedUserId: string,
    replyPeer: any
): Promise<void> {
    const authenticatedClient = session.clientInstance!;
    try {
        const me: any = await authenticatedClient.getMe();
        const authenticatedId = String(me.id).trim();
        if (authenticatedId !== String(expectedUserId).trim()) {
            await terminateLoginSession(expectedUserId, "AUTHENTICATION_FAILED");
            await updateAuthPrompt(
                botClient,
                replyPeer,
                session,
                `🚨 **Account Mismatch:** Logged into \`${authenticatedId}\`, expected \`${expectedUserId}\`. Aborted.`,
                [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            );
            return;
        }

        const rawSessionString = String((authenticatedClient.session as unknown as { save(): string }).save() || "");
        if (!rawSessionString) {
            throw new Error("Generated session string was empty.");
        }

        const firstName = String(me.firstName || "User");
        const username = me.username ? String(me.username) : undefined;

        await saveAndActivateUserSession({
            userId: authenticatedId,
            firstName,
            username,
            rawSessionString,
            e164Phone: session.e164Phone
        });

        await terminateLoginSession(expectedUserId, "SUCCESS");

        const successText = [
            "✅ Successfully Connected!",
            "",
            "Your Telegram account is now connected to Samosa.",
            "",
            "You can now use your Userbot features.",
            "",
            "Try these commands:",
            "",
            "\".ping\"",
            "\".help\""
        ].join("\n");

        await updateAuthPrompt(
            botClient,
            replyPeer,
            session,
            successText,
            [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
        );
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await terminateLoginSession(expectedUserId, "AUTHENTICATION_FAILED");
        await updateAuthPrompt(
            botClient,
            replyPeer,
            session,
            `❌ **Connection Failed:** ${msg}`,
            [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
        );
    }
}

async function dispatchCodeRequestForValidatedPhone(
    botClient: TelegramClient,
    targetPeer: any,
    session: ActiveLoginSession
): Promise<void> {
    if (!session.e164Phone) {
        return;
    }

    const lockKey = `login_send:${session.userId}`;
    const locked = await acquireLoginMutex(lockKey, 15);
    if (!locked) {
        return;
    }

    const cancelButtons = [[Button.inline("Cancel", Buffer.from("auth_cancel"))]];

    try {
        const rl = await loginRateLimiter.checkAndConsumeCodeRequest(session.userId, session.e164Phone);
        if (!rl.allowed && rl.remainingSeconds) {
            await terminateLoginSession(session.userId, "RATE_LIMITED");
            await updateAuthPrompt(
                botClient,
                targetPeer,
                session,
                buildRateLimitCooldownMessage(rl.remainingSeconds),
                [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            );
            return;
        }

        session.isProcessing = true;
        session.state = "REQUESTING_CODE";
        const maskedPhone = session.maskedPhone || maskPhoneNumber(session.e164Phone);
        session.maskedPhone = maskedPhone;
        await persistLoginSession(session);

        await updateAuthPrompt(
            botClient,
            targetPeer,
            session,
            `Sending code to your Telegram account...\n\n• **Account:** \`${maskedPhone}\``,
            cancelButtons
        );

        if (session.clientInstance) {
            await session.clientInstance.disconnect().catch(() => {});
            session.clientInstance = undefined;
        }

        const tempClient = await createLoginClient();
        const otpRes = await requestTelegramOtp(tempClient, session.e164Phone);

        session.clientInstance = tempClient;
        session.pendingDigits = undefined;
        session.keypadBuffer = "";
        session.invalidCodeAttempts = 0;

        if (otpRes.alreadyAuthorized) {
            session.isProcessing = false;
            await finalizeAuthorizedAccount(session, botClient, session.userId, targetPeer);
            return;
        }

        session.phoneCodeHash = otpRes.phoneCodeHash;
        session.delivery = otpRes.delivery;
        session.resendAvailableAt =
            otpRes.delivery.canResend && otpRes.delivery.timeoutSeconds
                ? Date.now() + otpRes.delivery.timeoutSeconds * 1000
                : undefined;
        session.state = "AWAITING_CODE";
        session.isProcessing = false;
        await persistLoginSession(session);

        const screen = buildOtpVerificationScreen({
            maskedPhone,
            delivery: otpRes.delivery,
            keypadBuffer: "",
            nonce: session.nonce,
            resendAvailableAt: session.resendAvailableAt,
            resent: false
        });
        await updateAuthPrompt(botClient, targetPeer, session, screen.text, screen.buttons);
    } catch (err: unknown) {
        session.isProcessing = false;
        if (session.clientInstance) {
            await session.clientInstance.disconnect().catch(() => {});
            session.clientInstance = undefined;
        }

        const mapped = mapTelegramAuthError(err);
        logger.warn("login_flow", "send_code_failed", {
            userId: session.userId,
            maskedPhone: session.maskedPhone,
            category: mapped.category
        });

        if (mapped.notifyOwner) {
            await notifyOwnersOfApiCredentialIssue(botClient, mapped.readableReason);
        }

        if (mapped.isFlood) {
            const cooldownSec = await loginRateLimiter.applyExternalFloodCooldown(
                session.userId,
                session.e164Phone,
                mapped.waitSeconds
            );
            await terminateLoginSession(session.userId, "RATE_LIMITED");
            await updateAuthPrompt(
                botClient,
                targetPeer,
                session,
                buildRateLimitCooldownMessage(cooldownSec),
                [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            );
            return;
        }

        session.state = "PHONE_INPUT";
        session.e164Phone = undefined;
        session.maskedPhone = undefined;
        session.pendingDigits = undefined;
        await persistLoginSession(session);

        const retryView = buildConnectEntryScreen(session.nonce, mapped.readableReason);
        await updateAuthPrompt(botClient, targetPeer, session, retryView.text, retryView.buttons);
    } finally {
        await releaseLoginMutex(lockKey);
    }
}

async function submitVerificationCode(
    botClient: TelegramClient,
    targetPeer: any,
    session: ActiveLoginSession,
    rawOtpCode: string
): Promise<void> {
    const cancelButtons = [[Button.inline("Cancel", Buffer.from("auth_cancel"))]];
    const isNumeric = session.delivery?.isNumeric ?? true;
    const normalizedOtp = isNumeric ? rawOtpCode.replace(/\D/g, "") : rawOtpCode.trim();

    if (isNumeric) {
        const expectedLen = session.delivery?.codeLength;
        const validLen = expectedLen
            ? normalizedOtp.length === expectedLen
            : normalizedOtp.length >= 4 && normalizedOtp.length <= 8;

        if (!validLen) {
            const screen = buildOtpVerificationScreen({
                maskedPhone: session.maskedPhone || "••••",
                delivery: session.delivery!,
                keypadBuffer: session.keypadBuffer,
                nonce: session.nonce,
                resendAvailableAt: session.resendAvailableAt,
                statusBanner: expectedLen
                    ? `Please enter the ${expectedLen}-digit verification code.`
                    : "Please enter a valid verification code."
            });
            await updateAuthPrompt(botClient, targetPeer, session, screen.text, screen.buttons);
            return;
        }
    } else if (!normalizedOtp) {
        return;
    }

    if (!session.clientInstance || !session.phoneCodeHash || !session.e164Phone) {
        if (session.e164Phone) {
            await dispatchCodeRequestForValidatedPhone(botClient, targetPeer, session);
            return;
        }
        session.state = "PHONE_INPUT";
        await persistLoginSession(session);
        const inputView = buildConnectEntryScreen(
            session.nonce,
            "Verification session expired. Please send your phone number again."
        );
        await updateAuthPrompt(botClient, targetPeer, session, inputView.text, inputView.buttons);
        return;
    }

    session.isProcessing = true;
    try {
        await verifyTelegramOtp(
            session.clientInstance,
            session.e164Phone,
            session.phoneCodeHash,
            normalizedOtp
        );
        session.isProcessing = false;
        session.keypadBuffer = "";
        await finalizeAuthorizedAccount(session, botClient, session.userId, targetPeer);
    } catch (signInErr: unknown) {
        session.isProcessing = false;
        const mapped = mapTelegramAuthError(signInErr);

        if (mapped.category === "SESSION_PASSWORD_NEEDED") {
            session.state = "AWAITING_2FA";
            session.keypadBuffer = "";
            await persistLoginSession(session);
            const hint = await fetchTwoFaHint(session.clientInstance);
            const lines = [
                "🔐 Two-Step Verification",
                "",
                "Your Telegram account has an additional password.",
                "",
                "Please enter your Telegram password to continue."
            ];
            if (hint && hint !== "None") {
                lines.push("", `• **Password Hint:** \`${hint}\``);
            }
            await updateAuthPrompt(botClient, targetPeer, session, lines.join("\n"), cancelButtons);
            return;
        }

        if (mapped.category === "PHONE_CODE_INVALID") {
            session.keypadBuffer = "";
            session.invalidCodeAttempts = (session.invalidCodeAttempts || 0) + 1;
            if (session.invalidCodeAttempts >= MAX_INVALID_OTP_ATTEMPTS) {
                const cooldownSec = await loginRateLimiter.applyExternalFloodCooldown(
                    session.userId,
                    session.e164Phone,
                    300
                );
                await terminateLoginSession(session.userId, "RATE_LIMITED");
                await updateAuthPrompt(
                    botClient,
                    targetPeer,
                    session,
                    buildRateLimitCooldownMessage(cooldownSec),
                    [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
                );
                return;
            }

            await persistLoginSession(session);
            const screen = buildOtpVerificationScreen({
                maskedPhone: session.maskedPhone || "••••",
                delivery: session.delivery!,
                keypadBuffer: "",
                nonce: session.nonce,
                resendAvailableAt: session.resendAvailableAt,
                statusBanner: "Invalid verification code. Please check and enter it again."
            });
            await updateAuthPrompt(botClient, targetPeer, session, screen.text, screen.buttons);
            return;
        }

        if (mapped.category === "PHONE_CODE_EXPIRED" || mapped.category === "PHONE_CODE_HASH_EMPTY") {
            session.phoneCodeHash = undefined;
            session.keypadBuffer = "";
            await dispatchCodeRequestForValidatedPhone(botClient, targetPeer, session);
            return;
        }

        if (mapped.isFlood) {
            const cooldownSec = await loginRateLimiter.applyExternalFloodCooldown(
                session.userId,
                session.e164Phone,
                mapped.waitSeconds
            );
            await terminateLoginSession(session.userId, "RATE_LIMITED");
            await updateAuthPrompt(
                botClient,
                targetPeer,
                session,
                buildRateLimitCooldownMessage(cooldownSec),
                [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            );
            return;
        }

        await terminateLoginSession(session.userId, "AUTHENTICATION_FAILED");
        await updateAuthPrompt(
            botClient,
            targetPeer,
            session,
            `❌ **Authentication Failed:** ${mapped.readableReason}`,
            [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
        );
    }
}

export async function handleLoginInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) {
        return false;
    }

    const userId = ctx.senderId;
    const session = await loadLoginSession(userId);
    if (!session) {
        return false;
    }

    // Enforce chat and user binding
    const rawChat: any = (ctx as any).chatId ?? ctx.replyTarget ?? ctx.senderId;
    const incomingChatId = rawChat && typeof rawChat === "object" && rawChat.userId !== undefined
        ? String(rawChat.userId)
        : String(rawChat || "");
    if (session.chatId && incomingChatId && incomingChatId !== String(session.chatId)) {
        return false;
    }

    const rawInput = ctx.rawText;
    const targetPeer = ctx.replyTarget;
    const cancelButtons = [[Button.inline("Cancel", Buffer.from("auth_cancel"))]];

    if (rawInput.startsWith(".") || rawInput.startsWith("#")) {
        return false;
    }
    if (rawInput.startsWith("/")) {
        if (rawInput.toLowerCase() === "/cancel" || rawInput.toLowerCase().startsWith("/cancel@")) {
            await deleteSensitiveMessage(ctx.message, ctx.bot);
            await terminateLoginSession(userId, "CANCELLED");
            const { text, buttons } = buildMainDashboard({
                userId,
                firstName: ctx.senderFirstName,
                username: ctx.senderUsername
            });
            await ctx.bot
                .sendMessage(targetPeer, { message: `❌ **Connection cancelled.**\n\n${text}`, buttons })
                .catch(() => {});
            return true;
        }
        return false;
    }

    if (session.isProcessing) {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        return true;
    }

    // State: COUNTRY_SELECTION -> allow country search filter via text
    if (session.state === "COUNTRY_SELECTION") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        session.countrySearchQuery = rawInput.trim();
        session.countryPage = 0;
        await persistLoginSession(session);
        const selector = buildCountrySelectorScreen(session, 0, session.countrySearchQuery);
        await updateAuthPrompt(ctx.bot, targetPeer, session, selector.text, selector.buttons);
        return true;
    }

    // State: PHONE_INPUT -> validate phone number and open 5x2 Country Selector
    if (session.state === "PHONE_INPUT") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        const parsed = normalizeInternationalPhone(rawInput);

        if (parsed.status === "NEEDS_COUNTRY" && parsed.rawDigits) {
            session.state = "COUNTRY_SELECTION";
            session.pendingDigits = parsed.nationalDigits || parsed.rawDigits;
            session.hadInternationalPrefix = false;
            session.detectedCountryIso = undefined;
            session.countryIso = undefined;
            session.e164Phone = undefined;
            session.maskedPhone = parsed.masked;
            session.countrySearchQuery = "";
            session.countryPage = 0;
            await persistLoginSession(session);

            const selector = buildCountrySelectorScreen(session, 0, "");
            await updateAuthPrompt(ctx.bot, targetPeer, session, selector.text, selector.buttons);
            return true;
        }

        if (parsed.status !== "VALID" || !parsed.e164) {
            session.state = "PHONE_INPUT";
            await persistLoginSession(session);
            const errorView = buildConnectEntryScreen(
                session.nonce,
                parsed.error || "Invalid phone number. Please send a valid phone number."
            );
            await updateAuthPrompt(ctx.bot, targetPeer, session, errorView.text, errorView.buttons);
            return true;
        }

        // Valid international phone number (+ or 00) -> auto-detect country and display 5x2 selector
        session.state = "COUNTRY_SELECTION";
        session.e164Phone = parsed.e164;
        session.maskedPhone = parsed.masked || maskPhoneNumber(parsed.e164);
        session.pendingDigits = parsed.nationalDigits || parsed.rawDigits;
        session.hadInternationalPrefix = true;
        session.detectedCountryIso = parsed.countryIso;
        session.countryIso = parsed.countryIso;
        session.countrySearchQuery = "";
        const initialPage = findPageForCountry(parsed.countryIso);
        session.countryPage = initialPage;
        await persistLoginSession(session);

        const selector = buildCountrySelectorScreen(session, initialPage, "");
        await updateAuthPrompt(ctx.bot, targetPeer, session, selector.text, selector.buttons);
        return true;
    }

    // State: AWAITING_CODE -> manual text OTP entry
    if (session.state === "AWAITING_CODE") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        await submitVerificationCode(ctx.bot, targetPeer, session, rawInput);
        return true;
    }

    // State: AWAITING_2FA -> private two-step password entry
    if (session.state === "AWAITING_2FA") {
        const deleted = await deleteSensitiveMessage(ctx.message, ctx.bot);
        if (!session.clientInstance) {
            await terminateLoginSession(userId, "AUTHENTICATION_FAILED");
            return false;
        }

        session.isProcessing = true;
        const passwordBuffer = rawInput;
        try {
            await verifyTelegramTwoFa(session.clientInstance, passwordBuffer);
            session.isProcessing = false;
            await finalizeAuthorizedAccount(session, ctx.bot, userId, targetPeer);
        } catch (pwdErr: unknown) {
            session.isProcessing = false;
            const mapped = mapTelegramAuthError(pwdErr);

            if (mapped.category === "PASSWORD_HASH_INVALID") {
                await persistLoginSession(session);
                const lines = [
                    "🔐 Two-Step Verification",
                    "",
                    "❌ Incorrect password. Please enter your Telegram password to continue."
                ];
                if (deleted) {
                    lines.push("", "_Your password message was deleted._");
                }
                await updateAuthPrompt(ctx.bot, targetPeer, session, lines.join("\n"), cancelButtons);
                return true;
            }

            if (mapped.isFlood) {
                const cooldownSec = await loginRateLimiter.applyExternalFloodCooldown(
                    userId,
                    session.e164Phone,
                    mapped.waitSeconds
                );
                await terminateLoginSession(userId, "RATE_LIMITED");
                await updateAuthPrompt(
                    ctx.bot,
                    targetPeer,
                    session,
                    buildRateLimitCooldownMessage(cooldownSec),
                    [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
                );
                return true;
            }

            await terminateLoginSession(userId, "AUTHENTICATION_FAILED");
            await updateAuthPrompt(
                ctx.bot,
                targetPeer,
                session,
                `❌ **Two-Step Verification Failed:** ${mapped.readableReason}`,
                [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            );
        }
        return true;
    }

    return false;
}

export function registerLoginFlowHandlers(): void {
    initLoginFlowCoordinator();
    BotEvents.registerInterceptor(handleLoginInput);

    ButtonRouter.registerExact("menu_connect", async (ctx) => {
        const peerClass = String(ctx.event?.peerId?.className || ctx.event?.query?.peer?.className || "");
        const isNonPrivate =
            Boolean(ctx.event?.isGroup || ctx.event?.isChannel) ||
            peerClass === "PeerChannel" ||
            peerClass === "PeerChat";
        if (isNonPrivate) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({ message: "Account connection is only available in private DM.", alert: true })
                    .catch(() => {});
            }
            return;
        }

        // Part 9: Check if user already has an active connected account before starting a new connection
        if (UserAccounts.isUserConnected(ctx.userId)) {
            const already = buildAlreadyConnectedScreen(ctx.userId, ctx.firstName);
            await editMenuMessage(ctx.event, ctx.bot, already.text, already.buttons);
            return;
        }

        await terminateLoginSession(ctx.userId, "CANCELLED");
        const rawMsgId = ctx.event?.messageId ?? ctx.event?.query?.msgId;
        const chatId = String(ctx.event?.chatId || ctx.userId);
        const session = createFreshLoginSession(
            ctx.userId,
            "PHONE_INPUT",
            typeof rawMsgId === "number" ? rawMsgId : undefined,
            chatId
        );
        await persistLoginSession(session);

        const view = buildConnectEntryScreen(session.nonce);
        await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
    });

    ButtonRouter.registerPrefix("auth_countries:", async (ctx) => {
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const page = Math.max(0, Number(parts[2] || "0") || 0);

        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || session.state !== "COUNTRY_SELECTION") {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "This prompt has expired.", alert: true }).catch(() => {});
            }
            return;
        }

        session.countryPage = page;
        await persistLoginSession(session);

        const selector = buildCountrySelectorScreen(session, page, session.countrySearchQuery || "");
        await editMenuMessage(ctx.event, ctx.bot, selector.text, selector.buttons);
    });

    ButtonRouter.registerPrefix("auth_country_cancel:", async (ctx) => {
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce) {
            await terminateLoginSession(ctx.userId, "CANCELLED");
            const { text, buttons } = buildMainDashboard({
                userId: ctx.userId,
                firstName: ctx.firstName,
                username: ctx.username
            });
            await editMenuMessage(ctx.event, ctx.bot, text, buttons);
            return;
        }

        // Part 3: Cancel on country selection returns to the main Connect screen
        session.state = "PHONE_INPUT";
        session.e164Phone = undefined;
        session.maskedPhone = undefined;
        session.pendingDigits = undefined;
        session.detectedCountryIso = undefined;
        session.countryIso = undefined;
        session.hadInternationalPrefix = undefined;
        session.countrySearchQuery = undefined;
        session.countryPage = 0;
        await persistLoginSession(session);

        const view = buildConnectEntryScreen(session.nonce);
        await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
    });

    ButtonRouter.registerPrefix("auth_pick_country:", async (ctx) => {
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const isoRaw = (parts[2] || "").toUpperCase();

        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || !isSupportedCountry(isoRaw)) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "This country selection has expired.", alert: true }).catch(() => {});
            }
            return;
        }

        const pickedIso = isoRaw as CountryCode;
        const pickedCallingCode = getCountryCallingCode(pickedIso);
        const targetPeer = ctx.event?.peerId || ctx.userId;

        // Case 1: User originally provided an international prefix (+ or 00) AND selected a different calling code
        if (session.hadInternationalPrefix && session.e164Phone) {
            const origParsed = normalizeInternationalPhone(session.e164Phone);
            const origCc = origParsed.countryCode;

            if (origCc && origCc !== pickedCallingCode) {
                const altParsed = session.pendingDigits
                    ? normalizeInternationalPhone(session.pendingDigits, pickedIso)
                    : undefined;
                const conflictCard = buildCountryConflictScreen({
                    nonce: session.nonce,
                    originalE164: session.e164Phone,
                    originalIso: session.detectedCountryIso,
                    selectedIso: pickedIso,
                    alternateE164: altParsed?.status === "VALID" ? altParsed.e164 : undefined
                });
                await editMenuMessage(ctx.event, ctx.bot, conflictCard.text, conflictCard.buttons);
                return;
            }

            // Same calling code (e.g., +1 US vs CA or confirming detected country)
            session.countryIso = pickedIso;
            session.maskedPhone = maskPhoneNumber(session.e164Phone);
            await persistLoginSession(session);
            await dispatchCodeRequestForValidatedPhone(ctx.bot, targetPeer, session);
            return;
        }

        // Case 2: National number without country code -> apply selected country's calling code
        const rawNational = session.pendingDigits || "";
        const normalized = normalizeInternationalPhone(rawNational, pickedIso);
        if (normalized.status !== "VALID" || !normalized.e164) {
            session.state = "PHONE_INPUT";
            session.e164Phone = undefined;
            session.maskedPhone = undefined;
            session.pendingDigits = undefined;
            await persistLoginSession(session);

            const errorView = buildConnectEntryScreen(
                session.nonce,
                normalized.error || "Invalid phone number for the selected country."
            );
            await editMenuMessage(ctx.event, ctx.bot, errorView.text, errorView.buttons);
            return;
        }

        session.countryIso = pickedIso;
        session.e164Phone = normalized.e164;
        session.maskedPhone = normalized.masked || maskPhoneNumber(normalized.e164);
        await persistLoginSession(session);

        await dispatchCodeRequestForValidatedPhone(ctx.bot, targetPeer, session);
    });

    ButtonRouter.registerPrefix("auth_conflict_keep:", async (ctx) => {
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || !session.e164Phone) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "This prompt has expired.", alert: true }).catch(() => {});
            }
            return;
        }

        session.countryIso = session.detectedCountryIso;
        session.maskedPhone = maskPhoneNumber(session.e164Phone);
        await persistLoginSession(session);
        await dispatchCodeRequestForValidatedPhone(ctx.bot, ctx.event?.peerId || ctx.userId, session);
    });

    ButtonRouter.registerPrefix("auth_conflict_use_sel:", async (ctx) => {
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const isoRaw = (parts[2] || "").toUpperCase();
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || !isSupportedCountry(isoRaw) || !session.pendingDigits) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "This prompt has expired.", alert: true }).catch(() => {});
            }
            return;
        }

        const selIso = isoRaw as CountryCode;
        const alt = normalizeInternationalPhone(session.pendingDigits, selIso);
        if (alt.status !== "VALID" || !alt.e164) {
            session.state = "PHONE_INPUT";
            await persistLoginSession(session);
            const errorView = buildConnectEntryScreen(session.nonce, alt.error);
            await editMenuMessage(ctx.event, ctx.bot, errorView.text, errorView.buttons);
            return;
        }

        session.countryIso = selIso;
        session.e164Phone = alt.e164;
        session.maskedPhone = alt.masked || maskPhoneNumber(alt.e164);
        await persistLoginSession(session);
        await dispatchCodeRequestForValidatedPhone(ctx.bot, ctx.event?.peerId || ctx.userId, session);
    });

    ButtonRouter.registerPrefix("auth_kp:", async (ctx) => {
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const action = parts[2] || "";

        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || session.state !== "AWAITING_CODE" || !session.delivery) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "No active code entry session.", alert: true }).catch(() => {});
            }
            return;
        }

        const result = applyKeypadAction(session.keypadBuffer, action, session.delivery.codeLength);
        session.keypadBuffer = result.buffer;
        await persistLoginSession(session);

        if (result.submitted) {
            await submitVerificationCode(
                ctx.bot,
                ctx.event?.peerId || ctx.userId,
                session,
                session.keypadBuffer
            );
            return;
        }

        const screen = buildOtpVerificationScreen({
            maskedPhone: session.maskedPhone || "••••",
            delivery: session.delivery,
            keypadBuffer: session.keypadBuffer,
            nonce: session.nonce,
            resendAvailableAt: session.resendAvailableAt
        });
        await updateAuthPrompt(
            ctx.bot,
            ctx.event?.peerId || ctx.userId,
            session,
            screen.text,
            screen.buttons
        );
    });

    ButtonRouter.registerPrefix("auth_resend:", async (ctx) => {
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || session.state !== "AWAITING_CODE" || !session.clientInstance) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "No active code request.", alert: true }).catch(() => {});
            }
            return;
        }

        const lockKey = `login_resend:${ctx.userId}`;
        const locked = await acquireLoginMutex(lockKey, 10);
        if (!locked) {
            return;
        }

        try {
            const outcome = await attemptResendVerificationCode(session, session.clientInstance);
            if (outcome.status === "WAIT_TIMEOUT" || outcome.status === "NOT_PERMITTED") {
                if (typeof ctx.event?.answer === "function") {
                    await ctx.event.answer({ message: outcome.message, alert: true }).catch(() => {});
                }
                return;
            }

            if (outcome.status === "ALREADY_AUTHORIZED") {
                await finalizeAuthorizedAccount(
                    session,
                    ctx.bot,
                    ctx.userId,
                    ctx.event?.peerId || ctx.userId
                );
                return;
            }

            if (outcome.phoneCodeHash) {
                session.phoneCodeHash = outcome.phoneCodeHash;
            }
            if (outcome.delivery) {
                session.delivery = outcome.delivery;
                session.resendAvailableAt =
                    outcome.delivery.canResend && outcome.delivery.timeoutSeconds
                        ? Date.now() + outcome.delivery.timeoutSeconds * 1000
                        : undefined;
            }
            session.keypadBuffer = "";
            await persistLoginSession(session);

            const screen = buildOtpVerificationScreen({
                maskedPhone: session.maskedPhone || "••••",
                delivery: session.delivery!,
                keypadBuffer: "",
                nonce: session.nonce,
                resendAvailableAt: session.resendAvailableAt,
                resent: true
            });
            await updateAuthPrompt(
                ctx.bot,
                ctx.event?.peerId || ctx.userId,
                session,
                screen.text,
                screen.buttons
            );
        } catch (err: unknown) {
            const mapped = mapTelegramAuthError(err);
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({
                        message:
                            mapped.isFlood && mapped.waitSeconds
                                ? `⏳ Wait ${formatRemainingTime(mapped.waitSeconds)}`
                                : `Resend failed: ${mapped.readableReason}`,
                        alert: true
                    })
                    .catch(() => {});
            }
        } finally {
            await releaseLoginMutex(lockKey);
        }
    });

    ButtonRouter.registerPrefix("auth_qr:", async (ctx) => {
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "This prompt has expired.", alert: true }).catch(() => {});
            }
            return;
        }

        const peer = ctx.event?.peerId || ctx.userId;
        await editMenuMessage(
            ctx.event,
            ctx.bot,
            "⏳ Generating official Telegram QR login code...",
            [[Button.inline("Cancel", Buffer.from(`auth_qr_cancel:${session.nonce}`))]]
        );

        await startQrLoginSession(session, ctx.bot, peer, {
            onAuthorized: async (s) => {
                await finalizeAuthorizedAccount(s, ctx.bot, s.userId, peer);
            },
            onTwoFaRequired: async (s) => {
                await persistLoginSession(s);
                const hint = s.clientInstance ? await fetchTwoFaHint(s.clientInstance) : "None";
                const lines = [
                    "🔐 Two-Step Verification",
                    "",
                    "Your Telegram account has an additional password.",
                    "",
                    "Please enter your Telegram password to continue."
                ];
                if (hint && hint !== "None") {
                    lines.push("", `• **Password Hint:** \`${hint}\``);
                }
                await ctx.bot.sendMessage(peer, {
                    message: lines.join("\n"),
                    buttons: [[Button.inline("Cancel", Buffer.from("auth_cancel"))]]
                });
            },
            onFailed: async (_s, reason) => {
                await ctx.bot.sendMessage(peer, {
                    message: `❌ **QR Login Failed:** ${reason}`,
                    buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
                });
            }
        });
    });

    ButtonRouter.registerPrefix("auth_qr_cancel:", async (ctx) => {
        const peer = ctx.event?.peerId || ctx.userId;
        const existing = await loadLoginSession(ctx.userId);
        const qrMsgId = existing?.qrMessageId;
        const promptMsgId = existing?.promptMessageId;

        await terminateLoginSession(ctx.userId, "CANCELLED");

        if (qrMsgId && typeof ctx.bot?.deleteMessages === "function") {
            await ctx.bot.deleteMessages(peer, [qrMsgId], { revoke: true }).catch(() => {});
        }

        const fresh = createFreshLoginSession(
            ctx.userId,
            "PHONE_INPUT",
            typeof promptMsgId === "number" ? promptMsgId : undefined,
            String(ctx.event?.chatId || ctx.userId)
        );
        await persistLoginSession(fresh);

        const view = buildConnectEntryScreen(fresh.nonce);
        await updateAuthPrompt(ctx.bot, peer, fresh, view.text, view.buttons);
    });

    ButtonRouter.registerExact("auth_cancel", async (ctx) => {
        await terminateLoginSession(ctx.userId, "CANCELLED");
        const { text, buttons } = buildMainDashboard({
            userId: ctx.userId,
            firstName: ctx.firstName,
            username: ctx.username
        });
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });
}
