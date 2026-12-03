import { CountryCode, getCountryCallingCode, isSupportedCountry } from "libphonenumber-js/max";
import { TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { ENV } from "../../config/env";
import { logger } from "../../core/logger";
import { BotEvents } from "../../telegram/bot/events";
import { ButtonRouter } from "../../telegram/router/buttons";
import { BotMessageContext } from "../../telegram/types";
import { buildMainDashboard, editMenuMessage } from "../menus/screens";
import { applyKeypadAction, buildOtpVerificationScreen } from "./code-input";
import { createLoginClient, requestTelegramOtp, verifyTelegramOtp } from "./code-request";
import { attemptResendVerificationCode } from "./code-resend";
import {
    formatCountryLabel,
    getCountryByIso,
    paginateCountries
} from "./country";
import { formatRemainingTime, mapTelegramAuthError } from "./errors";
import { maskPhoneNumber, normalizeInternationalPhone } from "./phone-parser";
import { buildPhoneReviewCard } from "./phone-review";
import { startQrLoginSession } from "./qr-login";
import { buildRateLimitCooldownMessage, loginRateLimiter } from "./rate-limit";
import { saveAndActivateUserSession } from "./session-save";
import {
    acquireLoginMutex,
    ActiveLoginSession,
    createFreshLoginSession,
    getActiveLoginStateForTest,
    loadLoginSession,
    persistLoginSession,
    releaseLoginMutex,
    terminateLoginSession
} from "./state";
import { fetchTwoFaHint, verifyTelegramTwoFa } from "./two-step";

export { clearLoginState } from "./state-compat";
export { getActiveLoginStateForTest };

async function deleteSensitiveMessage(message: any, botClient: TelegramClient): Promise<void> {
    try {
        await message.delete({ revoke: true });
        return;
    } catch {}
    try {
        if (message?.id && message?.peerId) {
            await botClient.deleteMessages(message.peerId, [message.id], { revoke: true });
        }
    } catch {}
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

function buildPhoneInputScreen(session: ActiveLoginSession, errorNotice?: string): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const selectedMeta = getCountryByIso(session.countryIso);
    const lines = ["🔐 **Connect Telegram Account**", "━━━━━━━━━━━━━━━━━━━━━━"];

    if (selectedMeta) {
        lines.push(`• **Selected Country:** ${formatCountryLabel(selectedMeta)}`);
    } else {
        lines.push("• **Country:** Auto-detect from international code (`+` / `00`) or select below");
    }

    if (errorNotice) {
        lines.push("", `⚠️ ${errorNotice}`);
    }

    lines.push(
        "",
        selectedMeta
            ? `Send your mobile number for **${selectedMeta.name}** (national or \`+${selectedMeta.callingCode}\` format):`
            : "Send your mobile number with international calling code (e.g., `+91 98765 43210`, `+1 650 253 0000`, `+44 7911 123456`), or choose your country:",
        "",
        "🔒 _Connecting authorizes Samosa to operate your Telegram account under its user session permissions. Your messages are auto-deleted._"
    );

    const buttons: ReturnType<typeof Button.inline>[][] = [
        [Button.inline("🌍 Select / Search Country", Buffer.from(`auth_countries:${session.nonce}:0`))],
        [Button.inline("📱 Connect with QR", Buffer.from(`auth_qr:${session.nonce}`))],
        [Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]
    ];

    return { text: lines.join("\n"), buttons };
}

function buildCountrySelectorScreen(
    session: ActiveLoginSession,
    page = 0,
    query = ""
): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const paged = paginateCountries(query, page, 8);
    const lines = [
        "🌍 **Select Your Country / Region**",
        "━━━━━━━━━━━━━━━━━━━━━━",
        paged.query
            ? `• **Search Filter:** \`${paged.query}\` (${paged.totalItems} match${paged.totalItems === 1 ? "" : "es"})`
            : `• **Showing:** Page ${paged.page + 1} of ${paged.totalPages} (${paged.totalItems} countries)`,
        "",
        "Tap a country below, or **type a country name, ISO code (e.g., `IN`, `DE`), or calling code (e.g., `+237`)** in chat:"
    ];

    const buttons: ReturnType<typeof Button.inline>[][] = [];
    for (let i = 0; i < paged.items.length; i += 2) {
        const row = paged.items.slice(i, i + 2).map((c) =>
            Button.inline(formatCountryLabel(c), Buffer.from(`auth_pick_country:${session.nonce}:${c.iso}`))
        );
        buttons.push(row);
    }

    const navRow: ReturnType<typeof Button.inline>[] = [];
    if (paged.page > 0) {
        navRow.push(Button.inline("⬅️ Prev", Buffer.from(`auth_countries:${session.nonce}:${paged.page - 1}`)));
    }
    if (paged.page + 1 < paged.totalPages) {
        navRow.push(Button.inline("Next ➡️", Buffer.from(`auth_countries:${session.nonce}:${paged.page + 1}`)));
    }
    if (navRow.length > 0) {
        buttons.push(navRow);
    }

    if (paged.query) {
        buttons.push([Button.inline("🔄 Clear Search Filter", Buffer.from(`auth_countries:${session.nonce}:0`))]);
    }

    buttons.push([
        Button.inline("⌨️ Enter Number Directly", Buffer.from(`auth_change_num:${session.nonce}`)),
        Button.inline("❌ Cancel", Buffer.from("auth_cancel"))
    ]);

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
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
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

        const { text, buttons } = buildMainDashboard({
            userId: authenticatedId,
            firstName,
            username
        });

        await updateAuthPrompt(
            botClient,
            replyPeer,
            session,
            `✅ **Connected!** Session encrypted (AES-256-GCM) & verified.\n\n${text}`,
            buttons
        );
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await terminateLoginSession(expectedUserId, "AUTHENTICATION_FAILED");
        await updateAuthPrompt(
            botClient,
            replyPeer,
            session,
            `❌ **Session Activation Error:** ${msg}`,
            [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
        );
    }
}

async function dispatchCodeRequestForReviewedPhone(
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

    const cancelButtons = [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]];

    try {
        const rl = await loginRateLimiter.checkAndConsumeCodeRequest(session.userId, session.e164Phone);
        if (!rl.allowed && rl.remainingSeconds) {
            session.state = "RATE_LIMITED";
            await persistLoginSession(session);
            await updateAuthPrompt(
                botClient,
                targetPeer,
                session,
                buildRateLimitCooldownMessage(rl.remainingSeconds),
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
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
            `⏳ **Connecting to Telegram & requesting verification code for \`${maskedPhone}\`...**`,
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
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
            );
            return;
        }

        session.state = "PHONE_INPUT";
        await persistLoginSession(session);
        const retryView = buildPhoneInputScreen(session, mapped.readableReason);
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
    const cancelButtons = [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]];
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
                    ? `Please enter the exact ${expectedLen}-digit verification code.`
                    : "Please enter a valid 4–8 digit verification code."
            });
            await updateAuthPrompt(botClient, targetPeer, session, screen.text, screen.buttons);
            return;
        }
    } else if (!normalizedOtp) {
        return;
    }

    if (!session.clientInstance || !session.phoneCodeHash || !session.e164Phone) {
        if (session.e164Phone) {
            await dispatchCodeRequestForReviewedPhone(botClient, targetPeer, session);
            return;
        }
        session.state = "PHONE_INPUT";
        await persistLoginSession(session);
        const inputView = buildPhoneInputScreen(session, "Verification session expired. Please enter your number again.");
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
            await updateAuthPrompt(
                botClient,
                targetPeer,
                session,
                [
                    "🔐 **Two-Step Verification (2FA) Required**",
                    "━━━━━━━━━━━━━━━━━━━━━━",
                    `• **Password Hint:** \`${hint}\``,
                    "",
                    "Please enter your Telegram **two-step verification password** in this private chat.",
                    "🔒 _Your password message is deleted immediately, never logged, and never stored._"
                ].join("\n"),
                cancelButtons
            );
            return;
        }

        if (mapped.category === "PHONE_CODE_INVALID") {
            session.keypadBuffer = "";
            await persistLoginSession(session);
            const screen = buildOtpVerificationScreen({
                maskedPhone: session.maskedPhone || "••••",
                delivery: session.delivery!,
                keypadBuffer: "",
                nonce: session.nonce,
                resendAvailableAt: session.resendAvailableAt,
                statusBanner: "Incorrect verification code. Please check and enter it again."
            });
            await updateAuthPrompt(botClient, targetPeer, session, screen.text, screen.buttons);
            return;
        }

        if (mapped.category === "PHONE_CODE_EXPIRED" || mapped.category === "PHONE_CODE_HASH_EMPTY") {
            session.phoneCodeHash = undefined;
            session.keypadBuffer = "";
            await dispatchCodeRequestForReviewedPhone(botClient, targetPeer, session);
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
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
            );
            return;
        }

        await terminateLoginSession(session.userId, "AUTHENTICATION_FAILED");
        await updateAuthPrompt(
            botClient,
            targetPeer,
            session,
            `❌ **Authentication Failed:** ${mapped.readableReason}`,
            [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
        );
    }
}

async function handleLoginInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) {
        return false;
    }

    const userId = ctx.senderId;
    const session = await loadLoginSession(userId);
    if (!session) {
        return false;
    }

    const rawInput = ctx.rawText;
    const targetPeer = ctx.replyTarget;
    const cancelButtons = [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]];

    // Never treat userbot dot/hash commands (.ping, #ping) or slash commands (/help, /start) as phone input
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
                .sendMessage(targetPeer, { message: `❌ **Login cancelled.**\n\n${text}`, buttons })
                .catch(() => {});
            return true;
        }
        return false;
    }

    if (session.isProcessing) {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        return true;
    }

    // State: COUNTRY_SELECTION -> treat text input as country search query
    if (session.state === "COUNTRY_SELECTION") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        session.countrySearchQuery = rawInput.trim();
        session.countryPage = 0;
        await persistLoginSession(session);
        const selector = buildCountrySelectorScreen(session, 0, session.countrySearchQuery);
        await updateAuthPrompt(ctx.bot, targetPeer, session, selector.text, selector.buttons);
        return true;
    }

    // State: PHONE_INPUT or PHONE_REVIEW -> parse and show confirmation screen
    if (session.state === "PHONE_INPUT" || session.state === "PHONE_REVIEW") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        const parsed = normalizeInternationalPhone(rawInput, session.countryIso);

        if (parsed.status === "NEEDS_COUNTRY" && parsed.rawDigits) {
            session.state = "COUNTRY_SELECTION";
            session.pendingDigits = parsed.rawDigits;
            session.maskedPhone = parsed.masked;
            session.countrySearchQuery = "";
            session.countryPage = 0;
            await persistLoginSession(session);

            const selector = buildCountrySelectorScreen(session, 0, "");
            await updateAuthPrompt(ctx.bot, targetPeer, session, selector.text, selector.buttons);
            return true;
        }

        if (parsed.status !== "VALID" || !parsed.e164) {
            // Invalid formatting does NOT consume a rate-limit attempt
            session.state = "PHONE_INPUT";
            await persistLoginSession(session);
            const errorView = buildPhoneInputScreen(session, parsed.error);
            await updateAuthPrompt(ctx.bot, targetPeer, session, errorView.text, errorView.buttons);
            return true;
        }

        session.e164Phone = parsed.e164;
        session.maskedPhone = parsed.masked || maskPhoneNumber(parsed.e164);
        if (parsed.countryIso) {
            session.countryIso = parsed.countryIso;
        }
        session.pendingDigits = undefined;
        session.state = "PHONE_REVIEW";
        await persistLoginSession(session);

        const review = buildPhoneReviewCard(parsed, session.nonce);
        await updateAuthPrompt(ctx.bot, targetPeer, session, review.text, review.buttons);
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
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        if (!session.clientInstance) {
            await terminateLoginSession(userId, "AUTHENTICATION_FAILED");
            return false;
        }

        session.isProcessing = true;
        try {
            await verifyTelegramTwoFa(session.clientInstance, rawInput);
            session.isProcessing = false;
            await finalizeAuthorizedAccount(session, ctx.bot, userId, targetPeer);
        } catch (pwdErr: unknown) {
            session.isProcessing = false;
            const mapped = mapTelegramAuthError(pwdErr);

            if (mapped.category === "PASSWORD_HASH_INVALID") {
                await persistLoginSession(session);
                await updateAuthPrompt(
                    ctx.bot,
                    targetPeer,
                    session,
                    [
                        "❌ **Incorrect Two-Step Verification Password**",
                        "━━━━━━━━━━━━━━━━━━━━━━",
                        "That password did not match. Please send your 2FA password again, or tap **Cancel**:"
                    ].join("\n"),
                    cancelButtons
                );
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
                    [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
                );
                return true;
            }

            await terminateLoginSession(userId, "AUTHENTICATION_FAILED");
            await updateAuthPrompt(
                ctx.bot,
                targetPeer,
                session,
                `❌ **Two-Step Verification Failed:** ${mapped.readableReason}`,
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
            );
        }
        return true;
    }

    return false;
}

export function registerLoginFlowHandlers(): void {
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

        await terminateLoginSession(ctx.userId, "CANCELLED");
        const rawMsgId = ctx.event?.messageId ?? ctx.event?.query?.msgId;
        const session = createFreshLoginSession(
            ctx.userId,
            "PHONE_INPUT",
            typeof rawMsgId === "number" ? rawMsgId : undefined
        );
        await persistLoginSession(session);

        const view = buildPhoneInputScreen(session);
        await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
    });

    ButtonRouter.registerPrefix("auth_countries:", async (ctx) => {
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const page = Number(parts[2] || "0") || 0;

        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "This prompt has expired.", alert: true }).catch(() => {});
            }
            return;
        }

        if (page === 0 && parts[2] === "0") {
            session.countrySearchQuery = "";
        }
        session.state = "COUNTRY_SELECTION";
        session.countryPage = page;
        await persistLoginSession(session);

        const selector = buildCountrySelectorScreen(session, page, session.countrySearchQuery || "");
        await editMenuMessage(ctx.event, ctx.bot, selector.text, selector.buttons);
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

        const iso = isoRaw as CountryCode;
        session.countryIso = iso;
        session.countrySearchQuery = undefined;

        // If the user had already entered national digits before picking a country, parse and review immediately!
        if (session.pendingDigits) {
            const parsed = normalizeInternationalPhone(session.pendingDigits, iso);
            session.pendingDigits = undefined;
            if (parsed.status === "VALID" && parsed.e164) {
                session.e164Phone = parsed.e164;
                session.maskedPhone = parsed.masked || maskPhoneNumber(parsed.e164);
                session.state = "PHONE_REVIEW";
                await persistLoginSession(session);

                const review = buildPhoneReviewCard(parsed, session.nonce);
                await editMenuMessage(ctx.event, ctx.bot, review.text, review.buttons);
                return;
            }
        }

        // If user tapped "Change Country" from PHONE_REVIEW and had an existing number, re-evaluate or ask for number
        if (session.e164Phone) {
            const newCc = getCountryCallingCode(iso);
            const meta = getCountryByIso(iso);
            const currentDigits = session.e164Phone.replace(/^\+/, "");
            if (currentDigits.startsWith(newCc)) {
                const reParsed = normalizeInternationalPhone(`+${currentDigits}`, iso);
                if (reParsed.status === "VALID" && reParsed.e164) {
                    session.state = "PHONE_REVIEW";
                    await persistLoginSession(session);
                    const review = buildPhoneReviewCard(reParsed, session.nonce);
                    await editMenuMessage(ctx.event, ctx.bot, review.text, review.buttons);
                    return;
                }
            }
            session.e164Phone = undefined;
            session.maskedPhone = undefined;
            session.state = "PHONE_INPUT";
            await persistLoginSession(session);
            const view = buildPhoneInputScreen(
                session,
                meta ? `Country updated to ${formatCountryLabel(meta)}. Enter your phone number for this country.` : undefined
            );
            await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
            return;
        }

        session.state = "PHONE_INPUT";
        await persistLoginSession(session);
        const view = buildPhoneInputScreen(session);
        await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
    });

    ButtonRouter.registerPrefix("auth_confirm:", async (ctx) => {
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || !session.e164Phone) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "This confirmation prompt has expired.", alert: true }).catch(() => {});
            }
            return;
        }

        await dispatchCodeRequestForReviewedPhone(
            ctx.bot,
            ctx.event?.peerId || ctx.userId,
            session
        );
    });

    ButtonRouter.registerPrefix("auth_change_num:", async (ctx) => {
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "This prompt has expired.", alert: true }).catch(() => {});
            }
            return;
        }

        session.e164Phone = undefined;
        session.maskedPhone = undefined;
        session.pendingDigits = undefined;
        session.state = "PHONE_INPUT";
        await persistLoginSession(session);

        const view = buildPhoneInputScreen(session);
        await editMenuMessage(ctx.event, ctx.bot, view.text, view.buttons);
    });

    ButtonRouter.registerPrefix("auth_change_country:", async (ctx) => {
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "This prompt has expired.", alert: true }).catch(() => {});
            }
            return;
        }

        session.state = "COUNTRY_SELECTION";
        session.countrySearchQuery = "";
        session.countryPage = 0;
        await persistLoginSession(session);

        const selector = buildCountrySelectorScreen(session, 0, "");
        await editMenuMessage(ctx.event, ctx.bot, selector.text, selector.buttons);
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
            "⏳ **Generating official Telegram QR login code...**",
            [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]]
        );

        await startQrLoginSession(session, ctx.bot, peer, {
            onAuthorized: async (s) => {
                await finalizeAuthorizedAccount(s, ctx.bot, s.userId, peer);
            },
            onTwoFaRequired: async (s) => {
                await persistLoginSession(s);
                const hint = s.clientInstance ? await fetchTwoFaHint(s.clientInstance) : "None";
                await ctx.bot.sendMessage(peer, {
                    message: [
                        "🔐 **Two-Step Verification (2FA) Required**",
                        "━━━━━━━━━━━━━━━━━━━━━━",
                        `• **Password Hint:** \`${hint}\``,
                        "",
                        "Please enter your Telegram **two-step verification password** in this private chat."
                    ].join("\n"),
                    buttons: [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]]
                });
            },
            onFailed: async (_s, reason) => {
                await ctx.bot.sendMessage(peer, {
                    message: `❌ **QR Login Failed:** ${reason}`,
                    buttons: [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
                });
            }
        });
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
