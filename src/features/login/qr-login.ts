import QRCode from "qrcode";
import { Api, TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { logger } from "../../core/logger";
import { mapTelegramAuthError } from "./errors";
import { getAuthProvider, validateApiCredentials } from "./provider";
import {
    ActiveLoginSession,
    isLoginSessionActive,
    persistLoginSession,
    terminateLoginSession,
    transitionLoginState
} from "./state";

export interface QrLoginCallbacks {
    onAuthorized: (session: ActiveLoginSession) => Promise<void>;
    onTwoFaRequired: (session: ActiveLoginSession) => Promise<void>;
    onFailed: (session: ActiveLoginSession, reason: string) => Promise<void>;
}

export function buildQrLoginDeepLink(token: Buffer): string {
    const encoded = token
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
    return `tg://login?token=${encoded}`;
}

export async function generateQrPngBuffer(deepLink: string): Promise<Buffer> {
    return QRCode.toBuffer(deepLink, {
        type: "png",
        width: 512,
        margin: 2,
        errorCorrectionLevel: "M"
    });
}

function sleepInterruptible(session: ActiveLoginSession, ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
        if (session.qrCancelled || session.cancelled || session.state !== "QR_LOGIN") {
            resolve();
            return;
        }
        const timer = setTimeout(() => {
            session.qrWakeup = undefined;
            resolve();
        }, ms);
        timer.unref?.();
        session.qrWakeup = () => {
            clearTimeout(timer);
            session.qrWakeup = undefined;
            resolve();
        };
    });
}

export async function startQrLoginSession(
    session: ActiveLoginSession,
    botClient: TelegramClient,
    targetPeer: any,
    callbacks: QrLoginCallbacks
): Promise<void> {
    const provider = getAuthProvider();
    const { apiId, apiHash } = validateApiCredentials();

    if (session.clientInstance) {
        const oldClient = session.clientInstance;
        session.clientInstance = undefined;
        await oldClient.disconnect().catch((err: unknown) => {
            logger.warn("login_qr", "previous_client_disconnect_error", {
                userId: session.userId,
                attemptId: session.attemptId,
                message: err instanceof Error ? err.message : String(err)
            });
        });
    }

    const userClient = await provider.createClient();
    if (!isLoginSessionActive(session)) {
        await userClient.disconnect().catch((err: unknown) => {
            logger.warn("login_qr", "aborted_client_disconnect_error", {
                userId: session.userId,
                message: err instanceof Error ? err.message : String(err)
            });
        });
        return;
    }

    session.clientInstance = userClient;
    transitionLoginState(session, "QR_LOGIN", "qr_login_started");
    session.qrCancelled = false;
    await persistLoginSession(session);

    let notifiedUpdate = false;
    userClient.addEventHandler((update: any) => {
        if (update instanceof Api.UpdateLoginToken || update?.className === "UpdateLoginToken") {
            notifiedUpdate = true;
            if (typeof session.qrWakeup === "function") {
                session.qrWakeup();
            }
        }
    });

    const runLoop = async () => {
        let refreshes = 0;
        const maxRefreshes = 4;

        try {
            while (
                !session.qrCancelled &&
                isLoginSessionActive(session) &&
                session.state === "QR_LOGIN" &&
                refreshes < maxRefreshes
            ) {
                refreshes += 1;
                const exported = await provider.exportLoginToken(userClient, apiId, apiHash);

                if (session.qrCancelled || !isLoginSessionActive(session) || session.state !== "QR_LOGIN") {
                    return;
                }

                if (exported.kind === "SUCCESS") {
                    await callbacks.onAuthorized(session);
                    return;
                }

                if (exported.kind === "MIGRATE" && exported.dcId && exported.token) {
                    await provider.switchDc(userClient, exported.dcId);
                    if (session.qrCancelled || !isLoginSessionActive(session)) return;
                    const imported = await provider.importLoginToken(userClient, exported.token);
                    if (session.qrCancelled || !isLoginSessionActive(session)) return;
                    if (imported.kind === "SUCCESS") {
                        await callbacks.onAuthorized(session);
                        return;
                    }
                    continue;
                }

                if (exported.kind === "TOKEN" && exported.token) {
                    const deepLink = buildQrLoginDeepLink(exported.token);
                    const qrPng = await generateQrPngBuffer(deepLink);
                    if (session.qrCancelled || !isLoginSessionActive(session)) return;

                    const nowSec = Math.floor(Date.now() / 1000);
                    const expiresIn = Math.max(15, Math.min(60, (exported.expires || nowSec + 30) - nowSec));
                    const refreshNote =
                        refreshes > 1
                            ? `🔄 _Refreshed QR token (${refreshes}/${maxRefreshes}) — expires in ~${expiresIn}s._`
                            : `⏳ QR token expires in approximately ${expiresIn} seconds and refreshes automatically.`;

                    const caption = [
                        "📱 Connect via QR Code",
                        "━━━━━━━━━━━━━━━━━━━━━━",
                        "",
                        "1. Open Telegram on your phone.",
                        "2. Go to Settings → Devices → Link Desktop Device.",
                        "3. Scan this QR code.",
                        "",
                        refreshNote
                    ].join("\n");

                    const cancelRow = [[Button.inline("Cancel", Buffer.from(`auth_qr_cancel:${session.nonce}`))]];

                    if (session.qrMessageId && typeof botClient.deleteMessages === "function") {
                        await botClient
                            .deleteMessages(targetPeer, [session.qrMessageId], { revoke: true })
                            .catch((delErr: unknown) => {
                                logger.debug("login_qr", "previous_qr_delete_skipped", {
                                    userId: session.userId,
                                    message: delErr instanceof Error ? delErr.message : String(delErr)
                                });
                            });
                        session.qrMessageId = undefined;
                    }

                    const fileObj: any = Object.assign(qrPng, { name: "samosa_telegram_qr.png" });
                    const sentMsg: any = await botClient.sendFile(targetPeer, {
                        file: fileObj,
                        caption,
                        buttons: cancelRow
                    });
                    if (typeof sentMsg?.id === "number") {
                        session.qrMessageId = sentMsg.id;
                        await persistLoginSession(session);
                    }

                    const deadline = Date.now() + expiresIn * 1000;
                    while (
                        Date.now() < deadline &&
                        !session.qrCancelled &&
                        isLoginSessionActive(session) &&
                        session.state === "QR_LOGIN"
                    ) {
                        if (notifiedUpdate) {
                            notifiedUpdate = false;
                            break;
                        }
                        const remaining = Math.min(1500, Math.max(50, deadline - Date.now()));
                        await sleepInterruptible(session, remaining);
                    }
                }
            }

            if (!session.qrCancelled && isLoginSessionActive(session) && session.state === "QR_LOGIN") {
                if (session.qrMessageId && typeof botClient.deleteMessages === "function") {
                    await botClient
                        .deleteMessages(targetPeer, [session.qrMessageId], { revoke: true })
                        .catch((delErr: unknown) => {
                            logger.debug("login_qr", "expired_qr_delete_skipped", {
                                userId: session.userId,
                                message: delErr instanceof Error ? delErr.message : String(delErr)
                            });
                        });
                }
                await terminateLoginSession(session.userId, "EXPIRED");
                await callbacks.onFailed(
                    session,
                    "QR login token expired before approval. Tap Connect to try again."
                );
            }
        } catch (err: unknown) {
            if (session.qrCancelled || !isLoginSessionActive(session) || session.state !== "QR_LOGIN") return;
            const mapped = mapTelegramAuthError(err);
            if (mapped.category === "SESSION_PASSWORD_NEEDED") {
                transitionLoginState(session, "WAITING_FOR_2FA", "qr_requires_2fa");
                await callbacks.onTwoFaRequired(session);
                return;
            }
            logger.warn("login_qr", "qr_login_failed", {
                userId: session.userId,
                attemptId: session.attemptId,
                category: mapped.category
            });
            await terminateLoginSession(session.userId, "AUTHENTICATION_FAILED");
            await callbacks.onFailed(session, mapped.readableReason);
        }
    };

    void runLoop();
}
