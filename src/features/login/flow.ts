import crypto from "crypto";
import { CountryCode, isSupportedCountry } from "libphonenumber-js";
import { TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { ENV } from "../../config/env";
import { logger } from "../../core/logger";
import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { usersPostgresRepo } from "../../data/postgres/repos/users.repo";
import { RedisPool } from "../../data/redis/clients";
import { redisFlow } from "../../data/redis/flow";
import { redisLocks } from "../../data/redis/locks";
import { encryptField } from "../../security/encrypt";
import { BotEvents } from "../../telegram/bot/events";
import { ButtonRouter } from "../../telegram/router/buttons";
import { BotMessageContext } from "../../telegram/types";
import { UserAccounts } from "../../telegram/user/accounts";
import { buildMainDashboard, editMenuMessage } from "../menus/screens";
import {
    COMMON_COUNTRY_OPTIONS,
    maskPhoneNumber,
    normalizeInternationalPhone
} from "./phone";
import {
    createLoginClient,
    fetchTwoFaHint,
    formatRemainingTime,
    mapTelegramAuthError,
    OtpDeliveryDetails,
    requestTelegramOtp,
    resendTelegramOtp,
    verifyTelegramOtp,
    verifyTelegramTwoFa
} from "./telegram";

export type LoginStep =
    | "AWAITING_PHONE"
    | "AWAITING_COUNTRY_CONFIRMATION"
    | "AWAITING_OTP"
    | "AWAITING_2FA";

export interface ActiveLoginState {
    userId: string;
    nonce: string;
    state: LoginStep;
    clientInstance?: TelegramClient;
    promptMessageId?: number;
    pendingDigits?: string;
    phoneNumber?: string;
    maskedPhone?: string;
    countryIso?: CountryCode;
    phoneCodeHash?: string;
    delivery?: OtpDeliveryDetails;
    resendAvailableAt?: number;
    isProcessing?: boolean;
    lastActiveAt: Date;
}

interface PersistedRedisLoginMeta {
    userId: string;
    nonce: string;
    state: LoginStep;
    promptMessageId?: number;
    pendingDigits?: string;
    phoneNumber?: string;
    maskedPhone?: string;
    countryIso?: CountryCode;
    resendAvailableAt?: number;
    canResend?: boolean;
    updatedAt: number;
}

const LOGIN_FLOW_TTL_SECONDS = 600;
const loginStates: Map<string, ActiveLoginState> = new Map();
const localStepLocks: Set<string> = new Set();

async function acquireStepLock(lockKey: string, ttlSeconds: number): Promise<boolean> {
    if (localStepLocks.has(lockKey)) {
        return false;
    }
    localStepLocks.add(lockKey);
    if (RedisPool.getClient("limit")) {
        const ok = await acquireStepLock(lockKey, ttlSeconds);
        if (!ok) {
            localStepLocks.delete(lockKey);
            return false;
        }
    }
    return true;
}

async function releaseStepLock(lockKey: string): Promise<void> {
    localStepLocks.delete(lockKey);
    if (RedisPool.getClient("limit")) {
        await releaseStepLock(lockKey);
    }
}

function redisLoginKey(userId: string): string {
    return `login:${userId}`;
}

async function syncLoginMetaToRedis(state: ActiveLoginState): Promise<void> {
    const meta: PersistedRedisLoginMeta = {
        userId: state.userId,
        nonce: state.nonce,
        state: state.state,
        promptMessageId: state.promptMessageId,
        pendingDigits: state.pendingDigits,
        phoneNumber: state.phoneNumber,
        maskedPhone: state.maskedPhone,
        countryIso: state.countryIso,
        resendAvailableAt: state.resendAvailableAt,
        canResend: state.delivery?.canResend,
        updatedAt: Date.now()
    };
    await redisFlow.setFlowState(redisLoginKey(state.userId), meta, LOGIN_FLOW_TTL_SECONDS);
}

async function getLoginStateWithRecovery(userId: string): Promise<ActiveLoginState | undefined> {
    const existing = loginStates.get(userId);
    if (existing) {
        if (Date.now() - existing.lastActiveAt.getTime() > LOGIN_FLOW_TTL_SECONDS * 1000) {
            await clearLoginState(userId);
            return undefined;
        }
        return existing;
    }

    const redisMeta = await redisFlow.getFlowState<PersistedRedisLoginMeta>(redisLoginKey(userId));
    if (!redisMeta) {
        return undefined;
    }

    // Recovered after restart/worker handoff: live MTProto client is gone, so safely reset to AWAITING_PHONE
    const recovered: ActiveLoginState = {
        userId,
        nonce: redisMeta.nonce || crypto.randomBytes(6).toString("hex"),
        state:
            redisMeta.state === "AWAITING_COUNTRY_CONFIRMATION"
                ? "AWAITING_COUNTRY_CONFIRMATION"
                : "AWAITING_PHONE",
        promptMessageId: redisMeta.promptMessageId,
        pendingDigits: redisMeta.pendingDigits,
        maskedPhone: redisMeta.maskedPhone,
        countryIso: redisMeta.countryIso,
        lastActiveAt: new Date(redisMeta.updatedAt || Date.now())
    };
    loginStates.set(userId, recovered);
    return recovered;
}

export function getActiveLoginStateForTest(userId: string): ActiveLoginState | undefined {
    return loginStates.get(userId);
}

export async function clearLoginState(userId: string): Promise<void> {
    const state = loginStates.get(userId);
    if (state?.clientInstance) {
        await state.clientInstance.disconnect().catch(() => {});
    }
    loginStates.delete(userId);
    await redisFlow.clearFlowState(redisLoginKey(userId));
}

// Reap abandoned login sessions periodically to prevent leaked sockets
setInterval(() => {
    const now = Date.now();
    for (const [uid, st] of loginStates.entries()) {
        if (now - st.lastActiveAt.getTime() > LOGIN_FLOW_TTL_SECONDS * 1000) {
            void clearLoginState(uid);
        }
    }
}, 60_000).unref();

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
    userState: ActiveLoginState,
    text: string,
    buttons: ReturnType<typeof Button.inline>[][]
): Promise<void> {
    if (userState.promptMessageId && typeof userState.promptMessageId === "number") {
        try {
            await botClient.editMessage(targetPeer, {
                message: userState.promptMessageId,
                text,
                buttons
            });
            return;
        } catch {}
    }
    try {
        const sent: any = await botClient.sendMessage(targetPeer, { message: text, buttons });
        if (sent?.id && typeof sent.id === "number") {
            userState.promptMessageId = sent.id;
        }
    } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errMsg.includes("ENTITY_BOUNDS_INVALID")) {
            try {
                const plainText = text.replace(/\*\*|`/g, "");
                const sent: any = await botClient.sendMessage(targetPeer, { message: plainText, buttons });
                if (sent?.id && typeof sent.id === "number") {
                    userState.promptMessageId = sent.id;
                }
                return;
            } catch (retryErr: unknown) {
                logger.error("login_flow", "prompt_send_failed", {
                    message: retryErr instanceof Error ? retryErr.message : String(retryErr)
                });
                return;
            }
        }
        logger.error("login_flow", "prompt_send_failed", { message: errMsg });
    }
}

function buildOtpPromptMessage(
    maskedPhone: string,
    delivery: OtpDeliveryDetails,
    resent = false
): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const header = resent ? "📩 **Verification Code Resent!**" : "📩 **Verification Code Requested!**";
    const lines = [
        header,
        "━━━━━━━━━━━━━━━━━━━━━━",
        `• **Phone:** \`${maskedPhone}\``,
        `• **Delivery Method:** ${delivery.label}`,
        "",
        delivery.instructions
    ];

    if (delivery.canResend && delivery.nextChannelLabel) {
        const waitNote = delivery.timeoutSeconds
            ? ` (available in ${formatRemainingTime(delivery.timeoutSeconds)})`
            : "";
        lines.push("", `ℹ️ **Next Delivery Option:** ${delivery.nextChannelLabel}${waitNote}`);
    }

    lines.push(
        "",
        "🎁 Send the code with spaces between digits:",
        "• `1 3 3 4 5` or `12 345` or `1-2-3-4-5`"
    );

    const buttons: ReturnType<typeof Button.inline>[][] = [];
    if (delivery.canResend) {
        buttons.push([Button.inline("🔄 Resend Code", Buffer.from("auth_resend"))]);
    }
    buttons.push([Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]);

    return {
        text: lines.join("\n"),
        buttons
    };
}

function buildCountryClarificationPrompt(
    maskedDigits: string,
    nonce: string
): {
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
} {
    const text = [
        "📱 **Please confirm your phone number**",
        "",
        "I couldn't confidently identify the country code.",
        `Detected number: \`${maskedDigits}\``,
        "",
        "Please send your complete number with the country code (e.g., `+91 98765 43210`), or select your country below:"
    ].join("\n");

    const rows: ReturnType<typeof Button.inline>[][] = [];
    for (let i = 0; i < COMMON_COUNTRY_OPTIONS.length; i += 2) {
        const pair = COMMON_COUNTRY_OPTIONS.slice(i, i + 2).map((opt) =>
            Button.inline(opt.label, Buffer.from(`auth_country:${nonce}:${opt.iso}`))
        );
        rows.push(pair);
    }
    rows.push([Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]);

    return { text, buttons: rows };
}

async function persistConnectedSession(params: {
    userId: string;
    firstName: string;
    username?: string;
    encryptedSession: string;
    encryptedPhone?: string;
}): Promise<void> {
    const role = UserAccounts.resolveRole(params.userId);
    if (PostgresStore.isPrimaryReady()) {
        await usersPostgresRepo.upsertUser(params.userId, params.firstName, params.username, role).catch(() => {});
        await usersPostgresRepo
            .upsertSession(params.userId, params.encryptedSession, "CONNECTED", params.encryptedPhone)
            .catch(() => {});
    }
    const doc: Record<string, unknown> = {
        userId: params.userId,
        sessionString: params.encryptedSession,
        firstName: params.firstName,
        username: params.username || "",
        role,
        status: "CONNECTED",
        lastConnectedAt: new Date(),
        lastStateChange: new Date(),
        lastError: null,
        reconnectAttempts: 0
    };
    if (params.encryptedPhone) {
        doc.phoneNumber = params.encryptedPhone;
    }
    try {
        await MongoStore.collections.vault.db
            .collection("sessions")
            .updateOne({ userId: params.userId }, { $set: doc }, { upsert: true });
    } catch {}
}

async function completeSuccessfulLogin(
    userState: ActiveLoginState,
    botClient: TelegramClient,
    expectedUserId: string,
    replyPeer: any
): Promise<void> {
    const authenticatedClient = userState.clientInstance!;
    try {
        const me: any = await authenticatedClient.getMe();
        const authenticatedId = String(me.id).trim();
        if (authenticatedId !== String(expectedUserId).trim()) {
            await clearLoginState(expectedUserId);
            await updateAuthPrompt(
                botClient,
                replyPeer,
                userState,
                `🚨 **Account Mismatch:** Logged into \`${authenticatedId}\`, expected \`${expectedUserId}\`. Aborted.`,
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
            );
            return;
        }
        const rawSessionString = String((authenticatedClient.session as unknown as { save(): string }).save() || "");
        if (!rawSessionString) {
            throw new Error("Generated session string was empty.");
        }

        const encryptedSession = encryptField(rawSessionString);
        const encryptedPhone = userState.phoneNumber ? encryptField(userState.phoneNumber) : undefined;
        const firstName = String(me.firstName || "User");
        const username = me.username ? String(me.username) : undefined;

        await persistConnectedSession({
            userId: authenticatedId,
            firstName,
            username,
            encryptedSession,
            encryptedPhone
        });
        await authenticatedClient.disconnect().catch(() => {});
        loginStates.delete(expectedUserId);
        await redisFlow.clearFlowState(redisLoginKey(expectedUserId));

        await UserAccounts.startSession({
            userId: authenticatedId,
            sessionString: encryptedSession,
            firstName,
            username
        });

        const { text, buttons } = buildMainDashboard({
            userId: authenticatedId,
            firstName,
            username
        });
        await updateAuthPrompt(
            botClient,
            replyPeer,
            userState,
            `✅ **Connected!** Session encrypted & credentials deleted from chat.\n\n${text}`,
            buttons
        );
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await clearLoginState(expectedUserId);
        await updateAuthPrompt(
            botClient,
            replyPeer,
            userState,
            `❌ **Session Activation Error:** ${msg}`,
            [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
        );
    }
}

async function initiateOtpRequestForValidatedNumber(
    botClient: TelegramClient,
    targetPeer: any,
    userState: ActiveLoginState,
    e164Phone: string,
    maskedPhone: string,
    countryIso?: CountryCode
): Promise<void> {
    const cancelButtons = [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]];

    // Prevent concurrent duplicate OTP requests for the same user
    const lockKey = `login_send:${userState.userId}`;
    const locked = await acquireStepLock(lockKey, 15);
    if (!locked) {
        return;
    }

    userState.isProcessing = true;
    await updateAuthPrompt(
        botClient,
        targetPeer,
        userState,
        `⏳ **Connecting to Telegram & requesting code for \`${maskedPhone}\`...**`,
        cancelButtons
    );

    let tempClient: TelegramClient | null = null;
    try {
        if (userState.clientInstance) {
            await userState.clientInstance.disconnect().catch(() => {});
            userState.clientInstance = undefined;
        }

        tempClient = await createLoginClient();
        const otpRes = await requestTelegramOtp(tempClient, e164Phone);

        userState.phoneNumber = e164Phone;
        userState.maskedPhone = maskedPhone;
        userState.countryIso = countryIso;
        userState.pendingDigits = undefined;
        userState.clientInstance = tempClient;
        userState.lastActiveAt = new Date();

        if (otpRes.alreadyAuthorized) {
            userState.isProcessing = false;
            await completeSuccessfulLogin(userState, botClient, userState.userId, targetPeer);
            return;
        }

        userState.phoneCodeHash = otpRes.phoneCodeHash;
        userState.delivery = otpRes.delivery;
        userState.resendAvailableAt =
            otpRes.delivery.canResend && otpRes.delivery.timeoutSeconds
                ? Date.now() + otpRes.delivery.timeoutSeconds * 1000
                : undefined;
        userState.state = "AWAITING_OTP";
        userState.isProcessing = false;
        await syncLoginMetaToRedis(userState);

        const promptView = buildOtpPromptMessage(maskedPhone, otpRes.delivery, false);
        await updateAuthPrompt(botClient, targetPeer, userState, promptView.text, promptView.buttons);
    } catch (err: unknown) {
        userState.isProcessing = false;
        await tempClient?.disconnect().catch(() => {});
        const mapped = mapTelegramAuthError(err);
        logger.warn("login_flow", "send_code_failed", {
            userId: userState.userId,
            maskedPhone,
            category: mapped.category
        });

        if (mapped.notifyOwner) {
            await notifyOwnersOfApiCredentialIssue(botClient, mapped.readableReason);
        }

        if (mapped.isFlood) {
            await clearLoginState(userState.userId);
            const waitLine = mapped.waitSeconds
                ? `\nTry again in **${formatRemainingTime(mapped.waitSeconds)}**.`
                : "";
            await updateAuthPrompt(
                botClient,
                targetPeer,
                userState,
                `⏳ **Please Wait**\n━━━━━━━━━━━━━━━━━━━━━━\n${mapped.readableReason}${waitLine}`,
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
            );
            return;
        }

        userState.state = "AWAITING_PHONE";
        await syncLoginMetaToRedis(userState);
        await updateAuthPrompt(
            botClient,
            targetPeer,
            userState,
            `❌ **Verification Code Request Failed**\n━━━━━━━━━━━━━━━━━━━━━━\n${mapped.readableReason}\n\nSend your phone number with country code to try again, or tap **Cancel**:`,
            cancelButtons
        );
    } finally {
        await releaseStepLock(lockKey);
    }
}

async function handleLoginInput(ctx: BotMessageContext): Promise<boolean> {
    if (!ctx.isPrivateChat) {
        return false;
    }

    const userId = ctx.senderId;
    const userState = await getLoginStateWithRecovery(userId);
    if (!userState) {
        return false;
    }

    const rawInput = ctx.rawText;
    const targetPeer = ctx.replyTarget;
    const cancelButtons = [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]];

    if (rawInput.toLowerCase() === "/cancel" || rawInput.toLowerCase().startsWith("/cancel@")) {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        await clearLoginState(userId);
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

    if (userState.isProcessing) {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        return true;
    }

    if (userState.state === "AWAITING_PHONE" || userState.state === "AWAITING_COUNTRY_CONFIRMATION") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        const parsed = normalizeInternationalPhone(rawInput, userState.countryIso);

        if (parsed.status === "NEEDS_COUNTRY" && parsed.rawDigits && parsed.masked) {
            userState.state = "AWAITING_COUNTRY_CONFIRMATION";
            userState.pendingDigits = parsed.rawDigits;
            userState.maskedPhone = parsed.masked;
            userState.lastActiveAt = new Date();
            await syncLoginMetaToRedis(userState);

            const clarification = buildCountryClarificationPrompt(parsed.masked, userState.nonce);
            await updateAuthPrompt(botClientOrCtx(ctx), targetPeer, userState, clarification.text, clarification.buttons);
            return true;
        }

        if (parsed.status !== "VALID" || !parsed.e164) {
            userState.state = "AWAITING_PHONE";
            userState.lastActiveAt = new Date();
            await syncLoginMetaToRedis(userState);
            await updateAuthPrompt(
                ctx.bot,
                targetPeer,
                userState,
                `⚠️ **Invalid Phone Number**\n━━━━━━━━━━━━━━━━━━━━━━\n${parsed.error}\n\nSend your complete number with country code (e.g., \`+91 98765 43210\` or \`+44 7700 900123\`):`,
                cancelButtons
            );
            return true;
        }

        const maskedPhone = parsed.masked || maskPhoneNumber(parsed.e164);
        await initiateOtpRequestForValidatedNumber(
            ctx.bot,
            targetPeer,
            userState,
            parsed.e164,
            maskedPhone,
            parsed.countryIso
        );
        return true;
    }

    if (userState.state === "AWAITING_OTP") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        const extractedOtp = rawInput.replace(/\D/g, "");
        if (extractedOtp.length < 4 || extractedOtp.length > 8) {
            await updateAuthPrompt(
                ctx.bot,
                targetPeer,
                userState,
                `⚠️ **Invalid Code Format**\n━━━━━━━━━━━━━━━━━━━━━━\nSend the login code with spaces between digits:\n• \`1 3 3 4 5\` or \`12 345\``,
                cancelButtons
            );
            return true;
        }

        if (!userState.clientInstance || !userState.phoneCodeHash || !userState.phoneNumber) {
            // Rebuilt pending state after restart/loss
            const savedPhone = userState.phoneNumber;
            const savedMasked = userState.maskedPhone;
            if (savedPhone && savedMasked) {
                await initiateOtpRequestForValidatedNumber(
                    ctx.bot,
                    targetPeer,
                    userState,
                    savedPhone,
                    savedMasked,
                    userState.countryIso
                );
                return true;
            }
            userState.state = "AWAITING_PHONE";
            await syncLoginMetaToRedis(userState);
            await updateAuthPrompt(
                ctx.bot,
                targetPeer,
                userState,
                `⚠️ **Verification session expired.** Please send your phone number again:`,
                cancelButtons
            );
            return true;
        }

        userState.isProcessing = true;
        try {
            await verifyTelegramOtp(
                userState.clientInstance,
                userState.phoneNumber,
                userState.phoneCodeHash,
                extractedOtp
            );
            userState.isProcessing = false;
            await completeSuccessfulLogin(userState, ctx.bot, userId, targetPeer);
        } catch (signInErr: unknown) {
            userState.isProcessing = false;
            const mapped = mapTelegramAuthError(signInErr);

            if (mapped.category === "SESSION_PASSWORD_NEEDED") {
                userState.state = "AWAITING_2FA";
                userState.lastActiveAt = new Date();
                await syncLoginMetaToRedis(userState);
                const hint = await fetchTwoFaHint(userState.clientInstance);
                await updateAuthPrompt(
                    ctx.bot,
                    targetPeer,
                    userState,
                    `🔐 **Two-Step Verification (2FA) Required**\n━━━━━━━━━━━━━━━━━━━━━━\nHint: \`${hint}\`\n\nPlease send your 2FA password privately now.\n🔒 _Your message will be deleted immediately and never stored._`,
                    cancelButtons
                );
                return true;
            }

            if (mapped.category === "PHONE_CODE_INVALID") {
                await updateAuthPrompt(
                    ctx.bot,
                    targetPeer,
                    userState,
                    `❌ **Incorrect Verification Code.**\nPlease check the digits and send the code again (e.g., \`1 3 3 4 5\`):`,
                    cancelButtons
                );
                return true;
            }

            if (mapped.category === "PHONE_CODE_EXPIRED" || mapped.category === "PHONE_CODE_HASH_EMPTY") {
                // Restart code request flow cleanly once for the same verified phone number
                const phone = userState.phoneNumber;
                const masked = userState.maskedPhone || maskPhoneNumber(phone);
                userState.phoneCodeHash = undefined;
                await initiateOtpRequestForValidatedNumber(
                    ctx.bot,
                    targetPeer,
                    userState,
                    phone,
                    masked,
                    userState.countryIso
                );
                return true;
            }

            await clearLoginState(userId);
            await updateAuthPrompt(
                ctx.bot,
                targetPeer,
                userState,
                `❌ **Sign-In Failed:** ${mapped.readableReason}`,
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
            );
        }
        return true;
    }

    if (userState.state === "AWAITING_2FA") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        if (!userState.clientInstance) {
            await clearLoginState(userId);
            return false;
        }

        userState.isProcessing = true;
        try {
            await verifyTelegramTwoFa(userState.clientInstance, rawInput);
            userState.isProcessing = false;
            await completeSuccessfulLogin(userState, ctx.bot, userId, targetPeer);
        } catch (pwdErr: unknown) {
            userState.isProcessing = false;
            const mapped = mapTelegramAuthError(pwdErr);

            if (mapped.category === "PASSWORD_HASH_INVALID") {
                // Keep valid pending authentication state intact so user can retry password
                userState.lastActiveAt = new Date();
                await updateAuthPrompt(
                    ctx.bot,
                    targetPeer,
                    userState,
                    `❌ **Incorrect Two-Step Verification Password.**\nPlease send your 2FA password again, or tap **Cancel**:`,
                    cancelButtons
                );
                return true;
            }

            await clearLoginState(userId);
            await updateAuthPrompt(
                ctx.bot,
                targetPeer,
                userState,
                `❌ **Two-Step Verification Failed:** ${mapped.readableReason}`,
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]
            );
        }
        return true;
    }

    return false;
}

function botClientOrCtx(ctx: BotMessageContext): TelegramClient {
    return ctx.bot;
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

        await clearLoginState(ctx.userId);
        const rawMsgId = ctx.event?.messageId ?? ctx.event?.query?.msgId;
        const freshState: ActiveLoginState = {
            userId: ctx.userId,
            nonce: crypto.randomBytes(6).toString("hex"),
            state: "AWAITING_PHONE",
            promptMessageId: typeof rawMsgId === "number" ? rawMsgId : undefined,
            lastActiveAt: new Date()
        };
        loginStates.set(ctx.userId, freshState);
        await syncLoginMetaToRedis(freshState);

        const prompt = [
            "🔐 **Connect Telegram Account**",
            "━━━━━━━━━━━━━━━━━━━━━━",
            "Send your mobile number with country code:",
            "",
            "• `+91 98765 43210` (India)",
            "• `+1 415 555 2671` (United States)",
            "• `+44 7700 900123` (United Kingdom)",
            "• `+237 6XX XXX XXX` (Cameroon)",
            "",
            "🔒 _Your message is auto-deleted for privacy._"
        ].join("\n");

        await editMenuMessage(ctx.event, ctx.bot, prompt, [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]]);
    });

    ButtonRouter.registerPrefix("auth_country:", async (ctx) => {
        const parts = ctx.data.split(":");
        const nonce = parts[1] || "";
        const isoRaw = (parts[2] || "").toUpperCase();

        const userState = await getLoginStateWithRecovery(ctx.userId);
        if (!userState || userState.nonce !== nonce || !userState.pendingDigits) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({ message: "This country prompt has expired. Please send your number again.", alert: true })
                    .catch(() => {});
            }
            return;
        }

        if (!isSupportedCountry(isoRaw)) {
            return;
        }

        const parsed = normalizeInternationalPhone(userState.pendingDigits, isoRaw as CountryCode);
        if (parsed.status !== "VALID" || !parsed.e164) {
            userState.state = "AWAITING_PHONE";
            userState.pendingDigits = undefined;
            await syncLoginMetaToRedis(userState);
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `⚠️ **Invalid Phone Number for ${isoRaw}**\n━━━━━━━━━━━━━━━━━━━━━━\n${parsed.error}\n\nPlease send your complete phone number with country code:`,
                [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]]
            );
            return;
        }

        const maskedPhone = parsed.masked || maskPhoneNumber(parsed.e164);
        await initiateOtpRequestForValidatedNumber(
            ctx.bot,
            ctx.event?.peerId || ctx.userId,
            userState,
            parsed.e164,
            maskedPhone,
            isoRaw as CountryCode
        );
    });

    ButtonRouter.registerExact("auth_resend", async (ctx) => {
        const s = await getLoginStateWithRecovery(ctx.userId);
        if (!s || s.state !== "AWAITING_OTP" || !s.clientInstance || !s.phoneNumber || !s.phoneCodeHash) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({ message: "No active code request.", alert: true }).catch(() => {});
            }
            return;
        }

        if (!s.delivery?.canResend) {
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({
                        message: "Telegram does not allow resending a code for this delivery method right now.",
                        alert: true
                    })
                    .catch(() => {});
            }
            return;
        }

        if (s.resendAvailableAt && Date.now() < s.resendAvailableAt) {
            const left = Math.ceil((s.resendAvailableAt - Date.now()) / 1000);
            if (typeof ctx.event?.answer === "function") {
                await ctx.event
                    .answer({ message: `⏳ Wait ${formatRemainingTime(left)} before resending.`, alert: true })
                    .catch(() => {});
            }
            return;
        }

        const lockKey = `login_resend:${ctx.userId}`;
        const locked = await acquireStepLock(lockKey, 10);
        if (!locked) {
            return;
        }

        try {
            const resent = await resendTelegramOtp(s.clientInstance, s.phoneNumber, s.phoneCodeHash);
            if (resent.alreadyAuthorized) {
                await completeSuccessfulLogin(s, ctx.bot, ctx.userId, ctx.event?.peerId || ctx.userId);
                return;
            }
            if (resent.phoneCodeHash) {
                s.phoneCodeHash = resent.phoneCodeHash;
            }
            if (resent.delivery) {
                s.delivery = resent.delivery;
                s.resendAvailableAt =
                    resent.delivery.canResend && resent.delivery.timeoutSeconds
                        ? Date.now() + resent.delivery.timeoutSeconds * 1000
                        : undefined;
            } else {
                s.delivery = { ...s.delivery, canResend: false };
                s.resendAvailableAt = undefined;
            }
            s.lastActiveAt = new Date();
            await syncLoginMetaToRedis(s);

            const promptView = buildOtpPromptMessage(s.maskedPhone || "", s.delivery, true);
            await updateAuthPrompt(ctx.bot, ctx.event?.peerId || ctx.userId, s, promptView.text, promptView.buttons);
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
            await releaseStepLock(lockKey);
        }
    });

    ButtonRouter.registerExact("auth_cancel", async (ctx) => {
        await clearLoginState(ctx.userId);
        const { text, buttons } = buildMainDashboard({
            userId: ctx.userId,
            firstName: ctx.firstName,
            username: ctx.username
        });
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });
}
