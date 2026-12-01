import { TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { logger } from "../../core/logger";
import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { usersPostgresRepo } from "../../data/postgres/repos/users.repo";
import { encryptField } from "../../security/encrypt";
import { BotEvents } from "../../telegram/bot/events";
import { ButtonRouter } from "../../telegram/router/buttons";
import { BotMessageContext } from "../../telegram/types";
import { UserAccounts } from "../../telegram/user/accounts";
import { buildMainDashboard, editMenuMessage } from "../menus/screens";
import { maskPhoneNumber, normalizeInternationalPhone } from "./phone";
import {
    createLoginClient, fetchTwoFaHint, formatRemainingTime,
    mapTelegramAuthError, requestTelegramOtp, resendTelegramOtp,
    verifyTelegramOtp, verifyTelegramTwoFa
} from "./telegram";

export type LoginStep = "AWAITING_PHONE" | "AWAITING_OTP" | "AWAITING_2FA";

export interface ActiveLoginState {
    userId: string;
    state: LoginStep;
    clientInstance?: TelegramClient;
    promptMessageId?: number;
    phoneNumber?: string;
    maskedPhone?: string;
    phoneCodeHash?: string;
    resendAvailableAt?: number;
    isProcessing?: boolean;
    lastActiveAt: Date;
}

const loginStates: Map<string, ActiveLoginState> = new Map();

export function clearLoginState(userId: string): void {
    const state = loginStates.get(userId);
    if (state?.clientInstance) state.clientInstance.disconnect().catch(() => {});
    loginStates.delete(userId);
}
async function deleteSensitiveMessage(message: any, botClient: TelegramClient): Promise<void> {
    try { await message.delete({ revoke: true }); return; } catch {}
    try {
        if (message?.id && message?.peerId) {
            await botClient.deleteMessages(message.peerId, [message.id], { revoke: true });
        }
    } catch {}
}

async function updateAuthPrompt(
    botClient: TelegramClient, targetPeer: any, userState: ActiveLoginState,
    text: string, buttons: ReturnType<typeof Button.inline>[][]
): Promise<void> {
    if (userState.promptMessageId && typeof userState.promptMessageId === "number") {
        try {
            await botClient.editMessage(targetPeer, { message: userState.promptMessageId, text, buttons });
            return;
        } catch {}
    }
    try {
        const sent: any = await botClient.sendMessage(targetPeer, { message: text, buttons });
        if (sent?.id && typeof sent.id === "number") userState.promptMessageId = sent.id;
    } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errMsg.includes("ENTITY_BOUNDS_INVALID")) {
            try {
                const plainText = text.replace(/\*\*|`/g, "");
                const sent: any = await botClient.sendMessage(targetPeer, { message: plainText, buttons });
                if (sent?.id && typeof sent.id === "number") userState.promptMessageId = sent.id;
                return;
            } catch (retryErr: unknown) {
                logger.error("login_flow", "prompt_send_failed", { message: retryErr instanceof Error ? retryErr.message : String(retryErr) });
                return;
            }
        }
        logger.error("login_flow", "prompt_send_failed", { message: errMsg });
    }
}

async function persistConnectedSession(params: {
    userId: string; firstName: string; username?: string;
    encryptedSession: string; encryptedPhone?: string; encrypted2FA?: string;
}): Promise<void> {
    const role = UserAccounts.resolveRole(params.userId);
    if (PostgresStore.isPrimaryReady()) {
        await usersPostgresRepo.upsertUser(params.userId, params.firstName, params.username, role).catch(() => {});
        await usersPostgresRepo.upsertSession(params.userId, params.encryptedSession, "CONNECTED", params.encryptedPhone).catch(() => {});
    }
    const doc: Record<string, unknown> = {
        userId: params.userId, sessionString: params.encryptedSession,
        firstName: params.firstName, username: params.username || "",
        role, status: "CONNECTED", lastConnectedAt: new Date(),
        lastStateChange: new Date(), lastError: null, reconnectAttempts: 0
    };
    if (params.encryptedPhone) doc.phoneNumber = params.encryptedPhone;
    if (params.encrypted2FA) doc.twoFaSecret = params.encrypted2FA;
    try {
        await MongoStore.collections.vault.db.collection("sessions").updateOne({ userId: params.userId }, { $set: doc }, { upsert: true });
    } catch {}
}
async function completeSuccessfulLogin(
    userState: ActiveLoginState, botClient: TelegramClient,
    expectedUserId: string, replyPeer: any, rawTwoFaPassword?: string
): Promise<void> {
    const authenticatedClient = userState.clientInstance!;
    try {
        const me: any = await authenticatedClient.getMe();
        const authenticatedId = String(me.id).trim();
        if (authenticatedId !== String(expectedUserId).trim()) {
            clearLoginState(expectedUserId);
            await updateAuthPrompt(botClient, replyPeer, userState,
                `🚨 **Account Mismatch:** Logged into \`${authenticatedId}\`, expected \`${expectedUserId}\`. Aborted.`,
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]);
            return;
        }
        const rawSessionString = String((authenticatedClient.session as unknown as { save(): string }).save() || "");
        if (!rawSessionString) throw new Error("Generated session string was empty.");

        const encryptedSession = encryptField(rawSessionString);
        const encryptedPhone = userState.phoneNumber ? encryptField(userState.phoneNumber) : undefined;
        const encrypted2FA = rawTwoFaPassword ? encryptField(rawTwoFaPassword) : undefined;
        const firstName = String(me.firstName || "User");
        const username = me.username ? String(me.username) : undefined;

        await persistConnectedSession({ userId: authenticatedId, firstName, username, encryptedSession, encryptedPhone, encrypted2FA });
        await authenticatedClient.disconnect().catch(() => {});
        loginStates.delete(expectedUserId);
        await UserAccounts.startSession({ userId: authenticatedId, sessionString: encryptedSession, firstName, username });

        const { text, buttons } = buildMainDashboard({ userId: authenticatedId, firstName, username });
        await updateAuthPrompt(botClient, replyPeer, userState,
            `✅ **Connected!** Credentials encrypted & deleted from chat.\n\n${text}`, buttons);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        clearLoginState(expectedUserId);
        await updateAuthPrompt(botClient, replyPeer, userState,
            `❌ **Session Activation Error:** ${msg}`,
            [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]);
    }
}
async function handleLoginInput(ctx: BotMessageContext): Promise<boolean> {
    const userId = ctx.senderId;
    const userState = loginStates.get(userId);
    if (!userState) return false;

    const rawInput = ctx.rawText;
    const targetPeer = ctx.replyTarget;
    const cancelButtons = [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]];

    if (rawInput.toLowerCase() === "/cancel") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        clearLoginState(userId);
        const { text, buttons } = buildMainDashboard({ userId, firstName: ctx.senderFirstName, username: ctx.senderUsername });
        await ctx.bot.sendMessage(targetPeer, { message: `❌ **Login cancelled.**\n\n${text}`, buttons }).catch(() => {});
        return true;
    }
    if (userState.isProcessing) { await deleteSensitiveMessage(ctx.message, ctx.bot); return true; }

    if (userState.state === "AWAITING_PHONE") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        const normalized = normalizeInternationalPhone(rawInput);
        if (!normalized.valid || !normalized.e164) {
            await updateAuthPrompt(ctx.bot, targetPeer, userState,
                `⚠️ **Invalid Phone Number**\n━━━━━━━━━━━━━━━━━━━━━━\n${normalized.error}\n\nSend your number again (e.g., \`+2376XXXXXXXX\`):`, cancelButtons);
            return true;
        }
        userState.isProcessing = true;
        const maskedPhone = normalized.masked || maskPhoneNumber(normalized.e164);
        await updateAuthPrompt(ctx.bot, targetPeer, userState, `⏳ **Requesting code for \`${maskedPhone}\`...**`, cancelButtons);

        let tempClient: TelegramClient | null = null;
        try {
            tempClient = await createLoginClient();
            const otpRes = await requestTelegramOtp(tempClient, normalized.e164);
            const viaChannel = otpRes.isCodeViaApp ? "Telegram App (check your active Telegram chat)" : "SMS / Phone Verification";
            userState.phoneNumber = normalized.e164;
            userState.maskedPhone = maskedPhone;
            userState.phoneCodeHash = otpRes.phoneCodeHash;
            userState.resendAvailableAt = Date.now() + 60_000;
            userState.clientInstance = tempClient;
            userState.state = "AWAITING_OTP";
            userState.isProcessing = false;
            userState.lastActiveAt = new Date();
            await updateAuthPrompt(ctx.bot, targetPeer, userState,
                `📩 **Verification Code Sent!**\n━━━━━━━━━━━━━━━━━━━━━━\nPhone: \`${maskedPhone}\`\nChannel: ${viaChannel}\n\n🎁 Send the code with spaces between them:\n• \`1 3 3 4 5\`\n• \`12 345\` or \`1-2-3-4-5\``,
                [[Button.inline("🔄 Resend Code", Buffer.from("auth_resend"))], [Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]]);
        } catch (err: unknown) {
            userState.isProcessing = false;
            await tempClient?.disconnect().catch(() => {});
            const mapped = mapTelegramAuthError(err);
            logger.warn("login_flow", "send_code_failed", { userId, maskedPhone, reason: mapped.readableReason });
            if (mapped.isFlood && mapped.waitSeconds) {
                clearLoginState(userId);
                await updateAuthPrompt(ctx.bot, targetPeer, userState,
                    `⏳ **Please Wait**\n━━━━━━━━━━━━━━━━━━━━━━\nTelegram limited code requests for this number.\nTry again in **${formatRemainingTime(mapped.waitSeconds)}**.`,
                    [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]);
                return true;
            }
            await updateAuthPrompt(ctx.bot, targetPeer, userState,
                `❌ **OTP Request Failed**\n━━━━━━━━━━━━━━━━━━━━━━\nReason: ${mapped.readableReason}\n\nCheck the number and send it again, or tap **Cancel**:`, cancelButtons);
        }
        return true;
    }
    if (userState.state === "AWAITING_OTP") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        const extractedOtp = rawInput.replace(/\D/g, "");
        if (extractedOtp.length < 4 || extractedOtp.length > 8 || !userState.clientInstance || !userState.phoneCodeHash || !userState.phoneNumber) {
            await updateAuthPrompt(ctx.bot, targetPeer, userState,
                `⚠️ **Invalid Code Format**\n━━━━━━━━━━━━━━━━━━━━━━\nSend the login code with spaces between digits:\n• \`1 3 3 4 5\` or \`12 345\``, cancelButtons);
            return true;
        }
        userState.isProcessing = true;
        try {
            await verifyTelegramOtp(userState.clientInstance, userState.phoneNumber, userState.phoneCodeHash, extractedOtp);
            userState.isProcessing = false;
            await completeSuccessfulLogin(userState, ctx.bot, userId, targetPeer);
        } catch (signInErr: unknown) {
            userState.isProcessing = false;
            const errObj = signInErr as { errorMessage?: string; message?: string };
            const errCode = String(errObj?.errorMessage || errObj?.message || "");
            if (errCode.includes("SESSION_PASSWORD_NEEDED")) {
                userState.state = "AWAITING_2FA";
                userState.lastActiveAt = new Date();
                const hint = await fetchTwoFaHint(userState.clientInstance);
                await updateAuthPrompt(ctx.bot, targetPeer, userState,
                    `🔐 **Two-Step Verification (2FA) Detected**\n━━━━━━━━━━━━━━━━━━━━━━\nHint = ${hint}\nPlease send your 2FA Password now.`, cancelButtons);
                return true;
            }
            if (errCode.includes("PHONE_CODE_INVALID")) {
                await updateAuthPrompt(ctx.bot, targetPeer, userState,
                    `❌ **Incorrect Code.**\nSend the code again with spaces (e.g. \`1 3 3 4 5\`):`, cancelButtons);
                return true;
            }
            if (errCode.includes("PHONE_CODE_EXPIRED")) {
                clearLoginState(userId);
                await updateAuthPrompt(ctx.bot, targetPeer, userState,
                    `⏰ **Code Expired.**\nReturn to the dashboard and tap **Connect** to request a new code.`,
                    [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]);
                return true;
            }
            const mapped = mapTelegramAuthError(signInErr);
            clearLoginState(userId);
            await updateAuthPrompt(ctx.bot, targetPeer, userState,
                `❌ **Sign-In Failed:** ${mapped.readableReason}`,
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]);
        }
        return true;
    }
    if (userState.state === "AWAITING_2FA") {
        await deleteSensitiveMessage(ctx.message, ctx.bot);
        if (!userState.clientInstance) { clearLoginState(userId); return false; }
        userState.isProcessing = true;
        try {
            await verifyTelegramTwoFa(userState.clientInstance, rawInput);
            userState.isProcessing = false;
            await completeSuccessfulLogin(userState, ctx.bot, userId, targetPeer, rawInput);
        } catch (pwdErr: unknown) {
            userState.isProcessing = false;
            const errObj = pwdErr as { errorMessage?: string; message?: string };
            const errCode = String(errObj?.errorMessage || errObj?.message || "");
            if (errCode.includes("PASSWORD_HASH_INVALID")) {
                await updateAuthPrompt(ctx.bot, targetPeer, userState,
                    `❌ **Incorrect 2FA Password.**\nPlease send your 2FA Password again:`, cancelButtons);
                return true;
            }
            const mapped = mapTelegramAuthError(pwdErr);
            clearLoginState(userId);
            await updateAuthPrompt(ctx.bot, targetPeer, userState,
                `❌ **2FA Verification Failed:** ${mapped.readableReason}`,
                [[Button.inline("🔙 Back to Dashboard", Buffer.from("menu_home"))]]);
        }
        return true;
    }
    return false;
}
export function registerLoginFlowHandlers(): void {
    BotEvents.registerInterceptor(handleLoginInput);

    ButtonRouter.registerExact("menu_connect", async (ctx) => {
        clearLoginState(ctx.userId);
        const rawMsgId = ctx.event?.messageId ?? ctx.event?.query?.msgId;
        loginStates.set(ctx.userId, {
            userId: ctx.userId, state: "AWAITING_PHONE",
            promptMessageId: typeof rawMsgId === "number" ? rawMsgId : undefined,
            lastActiveAt: new Date()
        });
        const prompt = `🔐 **Connect Telegram Account**\n━━━━━━━━━━━━━━━━━━━━━━\nSend your mobile number with country code:\n\n• \`+237 6XXXXXXXX\` (Cameroon)\n• \`+91 9876543210\` (India)\n• \`+1 4155552671\` (US)\n\n🔒 _Your message is auto-deleted for privacy._`;
        await editMenuMessage(ctx.event, ctx.bot, prompt, [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]]);
    });

    ButtonRouter.registerExact("auth_resend", async (ctx) => {
        const s = loginStates.get(ctx.userId);
        if (!s || s.state !== "AWAITING_OTP" || !s.clientInstance || !s.phoneNumber || !s.phoneCodeHash) {
            if (typeof ctx.event?.answer === "function") await ctx.event.answer({ message: "No active code request.", alert: true }).catch(() => {});
            return;
        }
        if (s.resendAvailableAt && Date.now() < s.resendAvailableAt) {
            const left = Math.ceil((s.resendAvailableAt - Date.now()) / 1000);
            if (typeof ctx.event?.answer === "function") await ctx.event.answer({ message: `⏳ Wait ${formatRemainingTime(left)} before resending.`, alert: true }).catch(() => {});
            return;
        }
        try {
            const resent = await resendTelegramOtp(s.clientInstance, s.phoneNumber, s.phoneCodeHash);
            if (resent.phoneCodeHash) s.phoneCodeHash = resent.phoneCodeHash;
            s.resendAvailableAt = resent.timeoutSeconds ? Date.now() + resent.timeoutSeconds * 1000 : undefined;
            await updateAuthPrompt(ctx.bot, ctx.event?.peerId || ctx.userId, s,
                `📩 **Verification Code Resent!**\n━━━━━━━━━━━━━━━━━━━━━━\nPhone: \`${s.maskedPhone}\`\n\n🎁 Send the code with spaces between them:\n• \`1 3 3 4 5\`\n• \`12 345\` or \`1-2-3-4-5\``,
                [[Button.inline("❌ Cancel", Buffer.from("auth_cancel"))]]);
        } catch (err: unknown) {
            const mapped = mapTelegramAuthError(err);
            if (typeof ctx.event?.answer === "function") {
                await ctx.event.answer({
                    message: mapped.isFlood && mapped.waitSeconds ? `⏳ Wait ${formatRemainingTime(mapped.waitSeconds)}` : `Resend failed: ${mapped.readableReason}`,
                    alert: true
                }).catch(() => {});
            }
        }
    });

    ButtonRouter.registerExact("auth_cancel", async (ctx) => {
        clearLoginState(ctx.userId);
        const { text, buttons } = buildMainDashboard({ userId: ctx.userId, firstName: ctx.firstName, username: ctx.username });
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });
}
