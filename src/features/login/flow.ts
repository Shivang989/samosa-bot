import { CountryCode, getCountryCallingCode, isSupportedCountry } from "libphonenumber-js/max";
import { TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { ENV } from "../../config/env";
import { logger } from "../../core/logger";
import { BotEvents } from "../../telegram/bot/events";
import { ButtonRouter } from "../../telegram/router/buttons";
import { BotMessageContext } from "../../telegram/types";
import { UserAccounts } from "../../telegram/user/accounts";
import { buildMainDashboard } from "../menus/screens";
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
    isLoginSessionActive,
    loadLoginSession,
    persistLoginSession,
    releaseLoginMutex,
    terminateLoginSession,
    transitionLoginState
} from "./state";
import { fetchTwoFaHint, verifyTelegramTwoFa } from "./two-step";

export { clearLoginState } from "./state-compat";
export { getActiveLoginStateForTest };

const MAX_INVALID_OTP_ATTEMPTS = 5;
const resolvedPeers = new Map<string, any>();

function normalizePeerForClient(rawPeer: any, fallbackUserId: string): any {
    if (!rawPeer) {
        return /^\d+$/.test(fallbackUserId) ? Number(fallbackUserId) : fallbackUserId;
    }
    if (typeof rawPeer === "string") {
        return /^\d+$/.test(rawPeer) ? Number(rawPeer) : rawPeer;
    }
    if (typeof rawPeer === "number" || typeof rawPeer === "bigint") {
        return rawPeer;
    }
    if (rawPeer?.className === "PeerUser" && rawPeer.userId !== undefined) {
        const uid = String(rawPeer.userId);
        return /^\d+$/.test(uid) ? Number(uid) : uid;
    }
    return rawPeer;
}

async function resolveCallbackPeer(ctx: any): Promise<any> {
    if (typeof ctx.event?.getInputChat === "function") {
        try {
            const inputChat = await ctx.event.getInputChat();
            if (inputChat) {
                resolvedPeers.set(ctx.userId, inputChat);
                return inputChat;
            }
        } catch (err: unknown) {
            logger.debug("login_flow", "callback_get_input_chat_fallback", {
                userId: ctx.userId,
                message: err instanceof Error ? err.message : String(err)
            });
        }
    }
    if (resolvedPeers.has(ctx.userId)) {
        return resolvedPeers.get(ctx.userId);
    }
    const peer = normalizePeerForClient(
        ctx.event?.chatId ?? ctx.event?.peerId ?? ctx.userId,
        ctx.userId
    );
    resolvedPeers.set(ctx.userId, peer);
    return peer;
}

async function ackCallbackSafely(event: any, message?: string, alert = false): Promise<void> {
    if (typeof event?.answer !== "function") return;
    try {
        await event.answer(message ? { message, alert } : undefined);
    } catch (err: unknown) {
        logger.debug("login_flow", "callback_answer_skipped", {
            message: err instanceof Error ? err.message : String(err)
        });
    }
}

async function deleteSensitiveMessage(message: any, botClient: TelegramClient): Promise<boolean> {
    if (typeof message?.delete === "function") {
        try {
            await message.delete({ revoke: true });
            return true;
        } catch (err: unknown) {
            logger.debug("login_flow", "message_delete_direct_failed", {
                message: err instanceof Error ? err.message : String(err)
            });
        }
    }
    try {
        if (message?.id && message?.peerId && typeof botClient?.deleteMessages === "function") {
            await botClient.deleteMessages(message.peerId, [message.id], { revoke: true });
            return true;
        }
    } catch (err: unknown) {
        logger.debug("login_flow", "message_delete_by_id_failed", {
            message: err instanceof Error ? err.message : String(err)
        });
    }
    return false;
}

async function notifyOwnersOfApiCredentialIssue(botClient: TelegramClient, reason: string): Promise<void> {
    for (const ownerId of ENV.OWNER_IDS) {
        await botClient
            .sendMessage(ownerId, {
                message: `🚨 **Samosa Auth Configuration Alert**\n━━━━━━━━━━━━━━━━━━━━━━\n${reason}`
            })
            .catch((err: unknown) => {
                logger.warn("login_flow", "owner_alert_send_failed", {
                    ownerId,
                    message: err instanceof Error ? err.message : String(err)
                });
            });
    }
}

async function renderPromptScreen(params: {
    botClient: TelegramClient;
    targetPeer: any;
    session?: ActiveLoginSession;
    event?: any;
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}): Promise<void> {
    const { botClient, targetPeer, session, event, text, buttons } = params;

    // 1. If triggered from a callback query, edit directly via event.edit() first
    if (typeof event?.edit === "function") {
        try {
            await event.edit({ text, message: text, buttons });
            const msgId = event?.messageId ?? event?.query?.msgId;
            if (session && typeof msgId === "number") {
                session.promptMessageId = msgId;
            }
            return;
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.includes("MESSAGE_NOT_MODIFIED")) {
                return;
            }
            logger.warn("login_flow", "event_edit_fallback_to_client", {
                userId: session?.userId,
                attemptId: session?.attemptId,
                message: msg
            });
        }
    }

    const peer = normalizePeerForClient(targetPeer, session?.userId || "");

    // 2. Edit tracked prompt message via botClient.editMessage()
    if (session?.promptMessageId && typeof session.promptMessageId === "number" && typeof botClient.editMessage === "function") {
        try {
            await botClient.editMessage(peer, {
                message: session.promptMessageId,
                text,
                buttons
            });
            return;
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.includes("MESSAGE_NOT_MODIFIED")) {
                return;
            }
            logger.warn("login_flow", "client_edit_fallback_to_send", {
                userId: session.userId,
                attemptId: session.attemptId,
                message: msg
            });
        }
    }

    // 3. Fallback to sending a new message and updating promptMessageId
    try {
        const sent: any = await botClient.sendMessage(peer, { message: text, buttons });
        if (session && typeof sent?.id === "number") {
            session.promptMessageId = sent.id;
            if (isLoginSessionActive(session)) {
                await persistLoginSession(session);
            }
        }
    } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        logger.error("login_flow", "send_prompt_message_failed", {
            userId: session?.userId,
            attemptId: session?.attemptId,
            message: errMsg
        });
        if (errMsg.includes("ENTITY_BOUNDS_INVALID")) {
            try {
                const plainText = text.replace(/\*\*|`/g, "");
                const sent: any = await botClient.sendMessage(peer, { message: plainText, buttons });
                if (session && typeof sent?.id === "number") {
                    session.promptMessageId = sent.id;
                    if (isLoginSessionActive(session)) {
                        await persistLoginSession(session);
                    }
                }
            } catch (plainErr: unknown) {
                logger.error("login_flow", "send_plain_prompt_failed", {
                    userId: session?.userId,
                    message: plainErr instanceof Error ? plainErr.message : String(plainErr)
                });
            }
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

async function restartExpiredConnectFlow(
    ctx: any,
    notice = "Your previous connection session expired. Please send your phone number again."
): Promise<void> {
    const peer = await resolveCallbackPeer(ctx);
    const rawMsgId = ctx.event?.messageId ?? ctx.event?.query?.msgId;
    const chatId = String(ctx.event?.chatId || ctx.userId);
    await terminateLoginSession(ctx.userId, "EXPIRED");
    const fresh = createFreshLoginSession(
        ctx.userId,
        "WAITING_FOR_PHONE",
        typeof rawMsgId === "number" ? rawMsgId : undefined,
        chatId
    );
    await persistLoginSession(fresh);
    const view = buildConnectEntryScreen(fresh.nonce, notice);
    await renderPromptScreen({
        botClient: ctx.bot,
        targetPeer: peer,
        session: fresh,
        event: ctx.event,
        text: view.text,
        buttons: view.buttons
    });
}

async function finalizeAuthorizedAccount(
    session: ActiveLoginSession,
    botClient: TelegramClient,
    expectedUserId: string,
    replyPeer: any
): Promise<void> {
    if (!isLoginSessionActive(session)) {
        return;
    }

    const authenticatedClient = session.clientInstance!;
    try {
        const me: any = await authenticatedClient.getMe();
        if (!isLoginSessionActive(session)) {
            return;
        }

        const authenticatedId = String(me.id).trim();
        if (authenticatedId !== String(expectedUserId).trim()) {
            await terminateLoginSession(expectedUserId, "AUTHENTICATION_FAILED");
            resolvedPeers.delete(expectedUserId);
            await renderPromptScreen({
                botClient,
                targetPeer: replyPeer,
                session,
                text: `🚨 **Account Mismatch:** Logged into \`${authenticatedId}\`, expected \`${expectedUserId}\`. Aborted.`,
                buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            });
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

        transitionLoginState(session, "CONNECTED", "session_activated");
        await terminateLoginSession(expectedUserId, "CONNECTED");
        resolvedPeers.delete(expectedUserId);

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

        await renderPromptScreen({
            botClient,
            targetPeer: replyPeer,
            session,
            text: successText,
            buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
        });
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error("login_flow", "finalize_account_failed", {
            userId: expectedUserId,
            attemptId: session.attemptId,
            message: msg
        });
        await terminateLoginSession(expectedUserId, "AUTHENTICATION_FAILED");
        resolvedPeers.delete(expectedUserId);
        await renderPromptScreen({
            botClient,
            targetPeer: replyPeer,
            session,
            text: `❌ **Connection Failed:** ${msg}`,
            buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
        });
    }
}

async function dispatchCodeRequestForValidatedPhone(
    botClient: TelegramClient,
    targetPeer: any,
    session: ActiveLoginSession,
    sourceEvent?: any
): Promise<void> {
    if (!session.e164Phone || !isLoginSessionActive(session)) {
        return;
    }

    if (session.isProcessing || session.state === "SENDING_CODE") {
        logger.info("login_flow", "duplicate_send_code_ignored", {
            userId: session.userId,
            attemptId: session.attemptId
        });
        return;
    }

    const lockKey = `login_send:${session.userId}`;
    const locked = await acquireLoginMutex(lockKey, 15);
    if (!locked) {
        logger.info("login_flow", "send_code_mutex_busy", {
            userId: session.userId,
            attemptId: session.attemptId
        });
        return;
    }

    const cancelButtons = [[Button.inline("Cancel", Buffer.from("auth_cancel"))]];

    try {
        const rl = await loginRateLimiter.checkAndConsumeCodeRequest(session.userId, session.e164Phone);
        if (!isLoginSessionActive(session)) return;

        if (!rl.allowed && rl.remainingSeconds) {
            await terminateLoginSession(session.userId, "RATE_LIMITED");
            resolvedPeers.delete(session.userId);
            await renderPromptScreen({
                botClient,
                targetPeer,
                session,
                event: sourceEvent,
                text: buildRateLimitCooldownMessage(rl.remainingSeconds),
                buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            });
            return;
        }

        session.isProcessing = true;
        transitionLoginState(session, "SENDING_CODE", "dispatching_send_code");
        const maskedPhone = session.maskedPhone || maskPhoneNumber(session.e164Phone);
        session.maskedPhone = maskedPhone;
        await persistLoginSession(session);

        await renderPromptScreen({
            botClient,
            targetPeer,
            session,
            event: sourceEvent,
            text: `⏳ Sending login code to your Telegram account...\n\n• **Account:** \`${maskedPhone}\``,
            buttons: cancelButtons
        });

        if (session.clientInstance) {
            const oldClient = session.clientInstance;
            session.clientInstance = undefined;
            await oldClient.disconnect().catch((discErr: unknown) => {
                logger.warn("login_flow", "old_client_disconnect_error", {
                    userId: session.userId,
                    message: discErr instanceof Error ? discErr.message : String(discErr)
                });
            });
        }

        const tempClient = await createLoginClient();
        if (!isLoginSessionActive(session)) {
            await tempClient.disconnect().catch((discErr: unknown) => {
                logger.warn("login_flow", "cancelled_client_disconnect_error", {
                    userId: session.userId,
                    message: discErr instanceof Error ? discErr.message : String(discErr)
                });
            });
            return;
        }

        const otpRes = await requestTelegramOtp(tempClient, session.e164Phone);
        if (!isLoginSessionActive(session)) {
            await tempClient.disconnect().catch((discErr: unknown) => {
                logger.warn("login_flow", "post_send_cancelled_disconnect_error", {
                    userId: session.userId,
                    message: discErr instanceof Error ? discErr.message : String(discErr)
                });
            });
            return;
        }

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
        transitionLoginState(session, "WAITING_FOR_CODE", "send_code_confirmed");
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
        await renderPromptScreen({
            botClient,
            targetPeer,
            session,
            text: screen.text,
            buttons: screen.buttons
        });
    } catch (err: unknown) {
        session.isProcessing = false;
        if (session.clientInstance) {
            const failedClient = session.clientInstance;
            session.clientInstance = undefined;
            await failedClient.disconnect().catch((discErr: unknown) => {
                logger.warn("login_flow", "failed_client_disconnect_error", {
                    userId: session.userId,
                    message: discErr instanceof Error ? discErr.message : String(discErr)
                });
            });
        }

        if (!isLoginSessionActive(session)) {
            return;
        }

        const mapped = mapTelegramAuthError(err);
        logger.warn("login_flow", "send_code_failed", {
            userId: session.userId,
            attemptId: session.attemptId,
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
            resolvedPeers.delete(session.userId);
            await renderPromptScreen({
                botClient,
                targetPeer,
                session,
                text: buildRateLimitCooldownMessage(cooldownSec),
                buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            });
            return;
        }

        // Network/API error -> keep validated phone so user can tap Retry immediately or Cancel
        if (mapped.category === "NETWORK_TIMEOUT" || mapped.category === "SERVER_ERROR") {
            transitionLoginState(session, "COUNTRY_SELECTION", "send_code_transient_failure");
            await persistLoginSession(session);
            await renderPromptScreen({
                botClient,
                targetPeer,
                session,
                text: [
                    "⚠️ **Unable to Reach Telegram**",
                    "━━━━━━━━━━━━━━━━━━━━━━",
                    mapped.readableReason,
                    "",
                    `• **Account:** \`${session.maskedPhone || "••••"}\``
                ].join("\n"),
                buttons: [
                    [Button.inline("🔄 Retry", Buffer.from(`auth_retry_send:${session.nonce}`))],
                    [Button.inline("Cancel", Buffer.from("auth_cancel"))]
                ]
            });
            return;
        }

        // Invalid phone number or Telegram rejection -> return to WAITING_FOR_PHONE with clear explanation
        transitionLoginState(session, "WAITING_FOR_PHONE", "send_code_rejected_phone");
        session.e164Phone = undefined;
        session.maskedPhone = undefined;
        session.pendingDigits = undefined;
        await persistLoginSession(session);

        const retryView = buildConnectEntryScreen(session.nonce, mapped.readableReason);
        await renderPromptScreen({
            botClient,
            targetPeer,
            session,
            text: retryView.text,
            buttons: retryView.buttons
        });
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
    if (!isLoginSessionActive(session)) {
        return;
    }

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
            await renderPromptScreen({
                botClient,
                targetPeer,
                session,
                text: screen.text,
                buttons: screen.buttons
            });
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
        transitionLoginState(session, "WAITING_FOR_PHONE", "missing_code_session");
        await persistLoginSession(session);
        const inputView = buildConnectEntryScreen(
            session.nonce,
            "Verification session expired. Please send your phone number again."
        );
        await renderPromptScreen({
            botClient,
            targetPeer,
            session,
            text: inputView.text,
            buttons: inputView.buttons
        });
        return;
    }

    session.isProcessing = true;
    transitionLoginState(session, "VERIFYING_CODE", "submitting_otp");
    try {
        await verifyTelegramOtp(
            session.clientInstance,
            session.e164Phone,
            session.phoneCodeHash,
            normalizedOtp
        );
        if (!isLoginSessionActive(session)) return;
        session.isProcessing = false;
        session.keypadBuffer = "";
        await finalizeAuthorizedAccount(session, botClient, session.userId, targetPeer);
    } catch (signInErr: unknown) {
        session.isProcessing = false;
        if (!isLoginSessionActive(session)) return;

        const mapped = mapTelegramAuthError(signInErr);

        if (mapped.category === "SESSION_PASSWORD_NEEDED") {
            transitionLoginState(session, "WAITING_FOR_2FA", "requires_2fa");
            session.keypadBuffer = "";
            await persistLoginSession(session);
            const hint = await fetchTwoFaHint(session.clientInstance);
            if (!isLoginSessionActive(session)) return;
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
            await renderPromptScreen({
                botClient,
                targetPeer,
                session,
                text: lines.join("\n"),
                buttons: cancelButtons
            });
            return;
        }

        if (mapped.category === "PHONE_CODE_INVALID") {
            transitionLoginState(session, "WAITING_FOR_CODE", "invalid_otp_retry");
            session.keypadBuffer = "";
            session.invalidCodeAttempts = (session.invalidCodeAttempts || 0) + 1;
            if (session.invalidCodeAttempts >= MAX_INVALID_OTP_ATTEMPTS) {
                const cooldownSec = await loginRateLimiter.applyExternalFloodCooldown(
                    session.userId,
                    session.e164Phone,
                    300
                );
                await terminateLoginSession(session.userId, "RATE_LIMITED");
                resolvedPeers.delete(session.userId);
                await renderPromptScreen({
                    botClient,
                    targetPeer,
                    session,
                    text: buildRateLimitCooldownMessage(cooldownSec),
                    buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
                });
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
            await renderPromptScreen({
                botClient,
                targetPeer,
                session,
                text: screen.text,
                buttons: screen.buttons
            });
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
            resolvedPeers.delete(session.userId);
            await renderPromptScreen({
                botClient,
                targetPeer,
                session,
                text: buildRateLimitCooldownMessage(cooldownSec),
                buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            });
            return;
        }

        await terminateLoginSession(session.userId, "AUTHENTICATION_FAILED");
        resolvedPeers.delete(session.userId);
        await renderPromptScreen({
            botClient,
            targetPeer,
            session,
            text: `❌ **Authentication Failed:** ${mapped.readableReason}`,
            buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
        });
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

    const rawChat: any = (ctx as any).chatId ?? ctx.replyTarget ?? ctx.senderId;
    const incomingChatId =
        rawChat && typeof rawChat === "object" && rawChat.userId !== undefined
            ? String(rawChat.userId)
            : String(rawChat || "");
    if (session.chatId && incomingChatId && incomingChatId !== String(session.chatId)) {
        return false;
    }

    resolvedPeers.set(userId, ctx.replyTarget);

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
            resolvedPeers.delete(userId);
            const { text, buttons } = buildMainDashboard({
                userId,
                firstName: ctx.senderFirstName,
                username: ctx.senderUsername
            });
            await ctx.bot
                .sendMessage(targetPeer, { message: `❌ **Connection cancelled.**\n\n${text}`, buttons })
                .catch((err: unknown) => {
                    logger.warn("login_flow", "slash_cancel_send_failed", {
                        userId,
                        message: err instanceof Error ? err.message : String(err)
                    });
                });
            return true;
        }
        return false;
    }

    if (session.isProcessing) {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        return true;
    }

    // State: COUNTRY_SELECTION -> allow typing country name, ISO code, or calling code to filter
    if (session.state === "COUNTRY_SELECTION") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        session.countrySearchQuery = rawInput.trim();
        session.countryPage = 0;
        await persistLoginSession(session);
        const selector = buildCountrySelectorScreen(session, 0, session.countrySearchQuery);
        await renderPromptScreen({
            botClient: ctx.bot,
            targetPeer,
            session,
            text: selector.text,
            buttons: selector.buttons
        });
        return true;
    }

    // State: WAITING_FOR_PHONE -> validate phone number and open 5x2 Country Selector
    if (session.state === "WAITING_FOR_PHONE") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        const parsed = normalizeInternationalPhone(rawInput);

        if (parsed.status === "NEEDS_COUNTRY" && parsed.rawDigits) {
            transitionLoginState(session, "COUNTRY_SELECTION", "phone_needs_country");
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
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer,
                session,
                text: selector.text,
                buttons: selector.buttons
            });
            return true;
        }

        if (parsed.status !== "VALID" || !parsed.e164) {
            transitionLoginState(session, "WAITING_FOR_PHONE", "phone_invalid");
            await persistLoginSession(session);
            const errorView = buildConnectEntryScreen(
                session.nonce,
                parsed.error || "Invalid phone number. Please send a valid phone number."
            );
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer,
                session,
                text: errorView.text,
                buttons: errorView.buttons
            });
            return true;
        }

        transitionLoginState(session, "COUNTRY_SELECTION", "phone_country_detected");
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
        await renderPromptScreen({
            botClient: ctx.bot,
            targetPeer,
            session,
            text: selector.text,
            buttons: selector.buttons
        });
        return true;
    }

    // State: WAITING_FOR_CODE -> manual text OTP entry
    if (session.state === "WAITING_FOR_CODE") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        await submitVerificationCode(ctx.bot, targetPeer, session, rawInput);
        return true;
    }

    // State: WAITING_FOR_2FA -> private two-step password entry
    if (session.state === "WAITING_FOR_2FA") {
        const deleted = await deleteSensitiveMessage(ctx.message, ctx.bot);
        if (!session.clientInstance) {
            await terminateLoginSession(userId, "AUTHENTICATION_FAILED");
            resolvedPeers.delete(userId);
            return false;
        }

        session.isProcessing = true;
        const passwordInput = rawInput;
        try {
            await verifyTelegramTwoFa(session.clientInstance, passwordInput);
            if (!isLoginSessionActive(session)) return true;
            session.isProcessing = false;
            await finalizeAuthorizedAccount(session, ctx.bot, userId, targetPeer);
        } catch (pwdErr: unknown) {
            session.isProcessing = false;
            if (!isLoginSessionActive(session)) return true;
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
                await renderPromptScreen({
                    botClient: ctx.bot,
                    targetPeer,
                    session,
                    text: lines.join("\n"),
                    buttons: cancelButtons
                });
                return true;
            }

            if (mapped.isFlood) {
                const cooldownSec = await loginRateLimiter.applyExternalFloodCooldown(
                    userId,
                    session.e164Phone,
                    mapped.waitSeconds
                );
                await terminateLoginSession(userId, "RATE_LIMITED");
                resolvedPeers.delete(userId);
                await renderPromptScreen({
                    botClient: ctx.bot,
                    targetPeer,
                    session,
                    text: buildRateLimitCooldownMessage(cooldownSec),
                    buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
                });
                return true;
            }

            await terminateLoginSession(userId, "AUTHENTICATION_FAILED");
            resolvedPeers.delete(userId);
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer,
                session,
                text: `❌ **Two-Step Verification Failed:** ${mapped.readableReason}`,
                buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
            });
        }
        return true;
    }

    return false;
}

export function registerLoginFlowHandlers(): void {
    initLoginFlowCoordinator();
    BotEvents.registerInterceptor(handleLoginInput);

    ButtonRouter.registerExact("menu_connect", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const peerClass = String(ctx.event?.peerId?.className || ctx.event?.query?.peer?.className || "");
        const isNonPrivate =
            Boolean(ctx.event?.isGroup || ctx.event?.isChannel) ||
            peerClass === "PeerChannel" ||
            peerClass === "PeerChat";
        if (isNonPrivate) {
            await ackCallbackSafely(ctx.event, "Account connection is only available in private DM.", true);
            return;
        }

        const peer = await resolveCallbackPeer(ctx);

        if (UserAccounts.isUserConnected(ctx.userId)) {
            const already = buildAlreadyConnectedScreen(ctx.userId, ctx.firstName);
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer: peer,
                event: ctx.event,
                text: already.text,
                buttons: already.buttons
            });
            return;
        }

        await terminateLoginSession(ctx.userId, "CANCELLED");
        const rawMsgId = ctx.event?.messageId ?? ctx.event?.query?.msgId;
        const chatId = String(ctx.event?.chatId || ctx.userId);
        const session = createFreshLoginSession(
            ctx.userId,
            "WAITING_FOR_PHONE",
            typeof rawMsgId === "number" ? rawMsgId : undefined,
            chatId
        );
        await persistLoginSession(session);

        const view = buildConnectEntryScreen(session.nonce);
        await renderPromptScreen({
            botClient: ctx.bot,
            targetPeer: peer,
            session,
            event: ctx.event,
            text: view.text,
            buttons: view.buttons
        });
    });

    ButtonRouter.registerPrefix("auth_countries:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const page = Math.max(0, Number(parts[2] || "0") || 0);

        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || session.state !== "COUNTRY_SELECTION") {
            await restartExpiredConnectFlow(ctx);
            return;
        }

        const peer = await resolveCallbackPeer(ctx);
        session.countryPage = page;
        await persistLoginSession(session);

        const selector = buildCountrySelectorScreen(session, page, session.countrySearchQuery || "");
        await renderPromptScreen({
            botClient: ctx.bot,
            targetPeer: peer,
            session,
            event: ctx.event,
            text: selector.text,
            buttons: selector.buttons
        });
    });

    ButtonRouter.registerPrefix("auth_country_cancel:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const peer = await resolveCallbackPeer(ctx);
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce) {
            await terminateLoginSession(ctx.userId, "CANCELLED");
            resolvedPeers.delete(ctx.userId);
            const { text, buttons } = buildMainDashboard({
                userId: ctx.userId,
                firstName: ctx.firstName,
                username: ctx.username
            });
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer: peer,
                event: ctx.event,
                text,
                buttons
            });
            return;
        }

        transitionLoginState(session, "WAITING_FOR_PHONE", "country_selection_cancelled");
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
        await renderPromptScreen({
            botClient: ctx.bot,
            targetPeer: peer,
            session,
            event: ctx.event,
            text: view.text,
            buttons: view.buttons
        });
    });

    ButtonRouter.registerPrefix("auth_pick_country:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const isoRaw = (parts[2] || "").toUpperCase();

        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce) {
            logger.warn("login_flow", "pick_country_expired_or_invalid_session", {
                userId: ctx.userId,
                hasSession: Boolean(session)
            });
            await restartExpiredConnectFlow(ctx);
            return;
        }

        if (session.isProcessing || session.state === "SENDING_CODE") {
            logger.info("login_flow", "pick_country_ignored_while_processing", {
                userId: ctx.userId,
                attemptId: session.attemptId
            });
            return;
        }

        const peer = await resolveCallbackPeer(ctx);

        if (!isSupportedCountry(isoRaw)) {
            const selector = buildCountrySelectorScreen(session, session.countryPage || 0, "");
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer: peer,
                session,
                event: ctx.event,
                text: `${selector.text}\n\n⚠️ Unsupported country selection. Please select a valid country.`,
                buttons: selector.buttons
            });
            return;
        }

        const pickedIso = isoRaw as CountryCode;
        const pickedCallingCode = getCountryCallingCode(pickedIso);

        // Case 1: User submitted an international number (+ or 00)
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
                await renderPromptScreen({
                    botClient: ctx.bot,
                    targetPeer: peer,
                    session,
                    event: ctx.event,
                    text: conflictCard.text,
                    buttons: conflictCard.buttons
                });
                return;
            }

            session.countryIso = pickedIso;
            session.maskedPhone = maskPhoneNumber(session.e164Phone);
            await persistLoginSession(session);
            await dispatchCodeRequestForValidatedPhone(ctx.bot, peer, session, ctx.event);
            return;
        }

        // Case 2: User submitted national digits without a country code
        const rawNational = session.pendingDigits || "";
        if (!rawNational) {
            transitionLoginState(session, "WAITING_FOR_PHONE", "missing_pending_digits");
            await persistLoginSession(session);
            const errorView = buildConnectEntryScreen(
                session.nonce,
                "Please enter your phone number first."
            );
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer: peer,
                session,
                event: ctx.event,
                text: errorView.text,
                buttons: errorView.buttons
            });
            return;
        }

        const normalized = normalizeInternationalPhone(rawNational, pickedIso);
        if (normalized.status !== "VALID" || !normalized.e164) {
            transitionLoginState(session, "WAITING_FOR_PHONE", "country_phone_validation_failed");
            session.e164Phone = undefined;
            session.maskedPhone = undefined;
            session.pendingDigits = undefined;
            await persistLoginSession(session);

            const errorView = buildConnectEntryScreen(
                session.nonce,
                normalized.error || "Invalid phone number for the selected country. Please check and send again."
            );
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer: peer,
                session,
                event: ctx.event,
                text: errorView.text,
                buttons: errorView.buttons
            });
            return;
        }

        session.countryIso = pickedIso;
        session.e164Phone = normalized.e164;
        session.maskedPhone = normalized.masked || maskPhoneNumber(normalized.e164);
        await persistLoginSession(session);

        await dispatchCodeRequestForValidatedPhone(ctx.bot, peer, session, ctx.event);
    });

    ButtonRouter.registerPrefix("auth_retry_send:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || !session.e164Phone) {
            await restartExpiredConnectFlow(ctx);
            return;
        }
        const peer = await resolveCallbackPeer(ctx);
        await dispatchCodeRequestForValidatedPhone(ctx.bot, peer, session, ctx.event);
    });

    ButtonRouter.registerPrefix("auth_conflict_keep:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || !session.e164Phone) {
            await restartExpiredConnectFlow(ctx);
            return;
        }

        const peer = await resolveCallbackPeer(ctx);
        session.countryIso = session.detectedCountryIso;
        session.maskedPhone = maskPhoneNumber(session.e164Phone);
        await persistLoginSession(session);
        await dispatchCodeRequestForValidatedPhone(ctx.bot, peer, session, ctx.event);
    });

    ButtonRouter.registerPrefix("auth_conflict_use_sel:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const isoRaw = (parts[2] || "").toUpperCase();
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || !isSupportedCountry(isoRaw) || !session.pendingDigits) {
            await restartExpiredConnectFlow(ctx);
            return;
        }

        const peer = await resolveCallbackPeer(ctx);
        const selIso = isoRaw as CountryCode;
        const alt = normalizeInternationalPhone(session.pendingDigits, selIso);
        if (alt.status !== "VALID" || !alt.e164) {
            transitionLoginState(session, "WAITING_FOR_PHONE", "conflict_selected_invalid");
            await persistLoginSession(session);
            const errorView = buildConnectEntryScreen(session.nonce, alt.error);
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer: peer,
                session,
                event: ctx.event,
                text: errorView.text,
                buttons: errorView.buttons
            });
            return;
        }

        session.countryIso = selIso;
        session.e164Phone = alt.e164;
        session.maskedPhone = alt.masked || maskPhoneNumber(alt.e164);
        await persistLoginSession(session);
        await dispatchCodeRequestForValidatedPhone(ctx.bot, peer, session, ctx.event);
    });

    ButtonRouter.registerPrefix("auth_kp:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const action = parts[2] || "";

        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || session.state !== "WAITING_FOR_CODE" || !session.delivery) {
            await restartExpiredConnectFlow(ctx);
            return;
        }

        const peer = await resolveCallbackPeer(ctx);
        const result = applyKeypadAction(session.keypadBuffer, action, session.delivery.codeLength);
        session.keypadBuffer = result.buffer;
        await persistLoginSession(session);

        if (result.submitted) {
            await submitVerificationCode(ctx.bot, peer, session, session.keypadBuffer);
            return;
        }

        const screen = buildOtpVerificationScreen({
            maskedPhone: session.maskedPhone || "••••",
            delivery: session.delivery,
            keypadBuffer: session.keypadBuffer,
            nonce: session.nonce,
            resendAvailableAt: session.resendAvailableAt
        });
        await renderPromptScreen({
            botClient: ctx.bot,
            targetPeer: peer,
            session,
            event: ctx.event,
            text: screen.text,
            buttons: screen.buttons
        });
    });

    ButtonRouter.registerPrefix("auth_resend:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce || session.state !== "WAITING_FOR_CODE" || !session.clientInstance) {
            await restartExpiredConnectFlow(ctx);
            return;
        }

        const lockKey = `login_resend:${ctx.userId}`;
        const locked = await acquireLoginMutex(lockKey, 10);
        if (!locked) {
            return;
        }

        const peer = await resolveCallbackPeer(ctx);
        try {
            const outcome = await attemptResendVerificationCode(session, session.clientInstance);
            if (!isLoginSessionActive(session)) return;

            if (outcome.status === "WAIT_TIMEOUT" || outcome.status === "NOT_PERMITTED") {
                const screen = buildOtpVerificationScreen({
                    maskedPhone: session.maskedPhone || "••••",
                    delivery: session.delivery!,
                    keypadBuffer: session.keypadBuffer,
                    nonce: session.nonce,
                    resendAvailableAt: session.resendAvailableAt,
                    statusBanner: outcome.message
                });
                await renderPromptScreen({
                    botClient: ctx.bot,
                    targetPeer: peer,
                    session,
                    event: ctx.event,
                    text: screen.text,
                    buttons: screen.buttons
                });
                return;
            }

            if (outcome.status === "ALREADY_AUTHORIZED") {
                await finalizeAuthorizedAccount(session, ctx.bot, ctx.userId, peer);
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
            await renderPromptScreen({
                botClient: ctx.bot,
                targetPeer: peer,
                session,
                event: ctx.event,
                text: screen.text,
                buttons: screen.buttons
            });
        } catch (err: unknown) {
            const mapped = mapTelegramAuthError(err);
            logger.warn("login_flow", "resend_code_failed", {
                userId: ctx.userId,
                attemptId: session.attemptId,
                category: mapped.category
            });
            if (session.delivery) {
                const screen = buildOtpVerificationScreen({
                    maskedPhone: session.maskedPhone || "••••",
                    delivery: session.delivery,
                    keypadBuffer: session.keypadBuffer,
                    nonce: session.nonce,
                    resendAvailableAt: session.resendAvailableAt,
                    statusBanner:
                        mapped.isFlood && mapped.waitSeconds
                            ? `⏳ Please wait ${formatRemainingTime(mapped.waitSeconds)} before resending.`
                            : `Resend failed: ${mapped.readableReason}`
                });
                await renderPromptScreen({
                    botClient: ctx.bot,
                    targetPeer: peer,
                    session,
                    event: ctx.event,
                    text: screen.text,
                    buttons: screen.buttons
                });
            }
        } finally {
            await releaseLoginMutex(lockKey);
        }
    });

    ButtonRouter.registerPrefix("auth_qr:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const nonce = ctx.data.split(":")[1] || "";
        const session = await loadLoginSession(ctx.userId);
        if (!session || session.nonce !== nonce) {
            await restartExpiredConnectFlow(ctx);
            return;
        }

        const peer = await resolveCallbackPeer(ctx);
        await renderPromptScreen({
            botClient: ctx.bot,
            targetPeer: peer,
            session,
            event: ctx.event,
            text: "⏳ Generating official Telegram QR login code...",
            buttons: [[Button.inline("Cancel", Buffer.from(`auth_qr_cancel:${session.nonce}`))]]
        });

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
                await renderPromptScreen({
                    botClient: ctx.bot,
                    targetPeer: peer,
                    session: s,
                    text: lines.join("\n"),
                    buttons: [[Button.inline("Cancel", Buffer.from("auth_cancel"))]]
                });
            },
            onFailed: async (_s, reason) => {
                await renderPromptScreen({
                    botClient: ctx.bot,
                    targetPeer: peer,
                    text: `❌ **QR Login Failed:** ${reason}`,
                    buttons: [[Button.inline("Back to Main Menu", Buffer.from("menu_home"))]]
                });
            }
        });
    });

    ButtonRouter.registerPrefix("auth_qr_cancel:", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const peer = await resolveCallbackPeer(ctx);
        const existing = await loadLoginSession(ctx.userId);
        const qrMsgId = existing?.qrMessageId;
        const promptMsgId = existing?.promptMessageId;

        await terminateLoginSession(ctx.userId, "CANCELLED");

        if (qrMsgId && typeof ctx.bot?.deleteMessages === "function") {
            await ctx.bot.deleteMessages(peer, [qrMsgId], { revoke: true }).catch((err: unknown) => {
                logger.debug("login_flow", "qr_cancel_delete_skipped", {
                    userId: ctx.userId,
                    message: err instanceof Error ? err.message : String(err)
                });
            });
        }

        const fresh = createFreshLoginSession(
            ctx.userId,
            "WAITING_FOR_PHONE",
            typeof promptMsgId === "number" ? promptMsgId : undefined,
            String(ctx.event?.chatId || ctx.userId)
        );
        await persistLoginSession(fresh);

        const view = buildConnectEntryScreen(fresh.nonce);
        await renderPromptScreen({
            botClient: ctx.bot,
            targetPeer: peer,
            session: fresh,
            text: view.text,
            buttons: view.buttons
        });
    });

    ButtonRouter.registerExact("auth_cancel", async (ctx) => {
        await ackCallbackSafely(ctx.event);
        const peer = await resolveCallbackPeer(ctx);
        await terminateLoginSession(ctx.userId, "CANCELLED");
        resolvedPeers.delete(ctx.userId);
        const { text, buttons } = buildMainDashboard({
            userId: ctx.userId,
            firstName: ctx.firstName,
            username: ctx.username
        });
        await renderPromptScreen({
            botClient: ctx.bot,
            targetPeer: peer,
            event: ctx.event,
            text,
            buttons
        });
    });
}
