import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { Api } from "telegram";
import { computeCheck } from "telegram/Password";
import { decryptField } from "../../src/security/encrypt";
import { normalizeInternationalPhone } from "../../src/features/login/phone";
import {
    inspectSentCodeDelivery,
    mapTelegramAuthError,
    requestTelegramOtp
} from "../../src/features/login/telegram";
import { clearLoginState, getActiveLoginStateForTest } from "../../src/features/login/flow";
import { registerAllFeatures } from "../../src/features/register";
import { BotEvents } from "../../src/telegram/bot/events";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { UserAccounts } from "../../src/telegram/user/accounts";
import { MongoStore } from "../../src/data/mongo/client";

registerAllFeatures();

function makeBotRecorder() {
    const sentMessages: Array<{ target: any; opts: any }> = [];
    const editedMessages: Array<{ target: any; opts: any }> = [];

    const bot: any = {
        sendMessage: async (target: any, opts: any) => {
            sentMessages.push({ target, opts });
            return { id: 100 + sentMessages.length };
        },
        editMessage: async (target: any, opts: any) => {
            editedMessages.push({ target, opts });
        },
        deleteMessages: async () => {}
    };

    return { bot, sentMessages, editedMessages };
}

describe("Samosa Critical Auth & Phone Detection Suite (15 End-to-End Cases)", () => {
    beforeEach(async () => {
        await clearLoginState("3001");
        await clearLoginState("3002");
    });

    it("1-6: parses +, 00, known-country national, formatted, Unicode, invalid, and ambiguous numbers", () => {
        // 1. International number with "+" prefix
        const plusIn = normalizeInternationalPhone("+91 98765 43210");
        assert.equal(plusIn.status, "VALID");
        assert.equal(plusIn.e164, "+919876543210");
        assert.equal(plusIn.countryIso, "IN");

        // 2. International number with "00" prefix
        const doubleZeroIn = normalizeInternationalPhone("0091 98765 43210");
        assert.equal(doubleZeroIn.status, "VALID");
        assert.equal(doubleZeroIn.e164, "+919876543210");

        // 3. National-format number with a known country
        const nationalUk = normalizeInternationalPhone("07911 123456", "GB");
        assert.equal(nationalUk.status, "VALID");
        assert.equal(nationalUk.e164, "+447911123456");

        const nationalIn = normalizeInternationalPhone("9876543210", "IN");
        assert.equal(nationalIn.status, "VALID");
        assert.equal(nationalIn.e164, "+919876543210");

        // 4. Number containing spaces, hyphens, parentheses, and Unicode digits
        const formattedUs = normalizeInternationalPhone("+1 (415) 890-2671");
        assert.equal(formattedUs.status, "VALID");
        assert.equal(formattedUs.e164, "+14158902671");

        const unicodeIn = normalizeInternationalPhone("+९१ ९८७६५-४३२१०");
        assert.equal(unicodeIn.status, "VALID");
        assert.equal(unicodeIn.e164, "+919876543210");

        // 5. Invalid or incomplete phone number
        const incomplete = normalizeInternationalPhone("+91 12345");
        assert.equal(incomplete.status, "INVALID");
        assert.equal(incomplete.valid, false);

        // 6. Ambiguous country code requiring clarification (must NOT guess India or Iran)
        const ambiguous = normalizeInternationalPhone("9876543210");
        assert.equal(ambiguous.status, "NEEDS_COUNTRY");
        assert.equal(ambiguous.valid, false);
        assert.equal(ambiguous.e164, undefined);
    });

    it("7-9: detects Telegram SentCode delivery methods accurately (App, SMS, Email, Fragment)", () => {
        // 7 & 8. In-app Telegram delivery with nextType SMS & 60s timeout
        const appDelivery = inspectSentCodeDelivery({
            type: new Api.auth.SentCodeTypeApp({ length: 5 }),
            nextType: new Api.auth.CodeTypeSms(),
            timeout: 60
        });
        assert.equal(appDelivery.channel, "APP");
        assert.equal(appDelivery.canResend, true);
        assert.equal(appDelivery.nextChannelLabel, "SMS");
        assert.equal(appDelivery.timeoutSeconds, 60);
        assert.ok(appDelivery.instructions.includes("Telegram"));

        // 9a. Direct SMS delivery without nextType (resend disabled)
        const smsDelivery = inspectSentCodeDelivery({
            type: new Api.auth.SentCodeTypeSms({ length: 5 })
        });
        assert.equal(smsDelivery.channel, "SMS");
        assert.equal(smsDelivery.canResend, false);
        assert.ok(smsDelivery.instructions.includes("SMS inbox"));

        // 9b. Email code delivery
        const emailDelivery = inspectSentCodeDelivery({
            type: new Api.auth.SentCodeTypeEmailCode({
                emailPattern: "u***@gmail.com",
                length: 6
            })
        });
        assert.equal(emailDelivery.channel, "EMAIL");
        assert.ok(emailDelivery.label.includes("u***@gmail.com"));

        // 9c. Fragment SMS delivery
        const fragmentDelivery = inspectSentCodeDelivery({
            type: new Api.auth.SentCodeTypeFragmentSms({
                url: "https://fragment.com",
                length: 5
            })
        });
        assert.equal(fragmentDelivery.channel, "FRAGMENT_SMS");
        assert.ok(fragmentDelivery.instructions.includes("fragment.com"));
    });

    it("10-15: executes full OTP, resend, invalid/expired code, 2FA, DC migration, flood, concurrent users & encrypted persistence", async () => {
        // 13a. Verify all required Telegram auth error mappings
        assert.equal(mapTelegramAuthError({ errorMessage: "PHONE_NUMBER_INVALID" }).category, "PHONE_NUMBER_INVALID");
        assert.equal(mapTelegramAuthError({ errorMessage: "PHONE_NUMBER_FLOOD" }).category, "PHONE_NUMBER_FLOOD");
        assert.equal(mapTelegramAuthError({ errorMessage: "PHONE_PASSWORD_FLOOD_120" }).waitSeconds, 120);
        assert.equal(mapTelegramAuthError({ errorMessage: "API_ID_INVALID" }).notifyOwner, true);
        assert.equal(mapTelegramAuthError({ errorMessage: "API_ID_PUBLISHED_FLOOD" }).notifyOwner, true);
        assert.equal(mapTelegramAuthError({ errorMessage: "PHONE_CODE_INVALID" }).category, "PHONE_CODE_INVALID");
        assert.equal(mapTelegramAuthError({ errorMessage: "PHONE_CODE_EXPIRED" }).category, "PHONE_CODE_EXPIRED");
        assert.equal(mapTelegramAuthError({ errorMessage: "PHONE_CODE_HASH_EMPTY" }).category, "PHONE_CODE_HASH_EMPTY");
        assert.equal(mapTelegramAuthError({ errorMessage: "SESSION_PASSWORD_NEEDED" }).category, "SESSION_PASSWORD_NEEDED");
        assert.equal(mapTelegramAuthError({ errorMessage: "AUTH_RESTART" }).category, "AUTH_RESTART");
        assert.equal(mapTelegramAuthError({ errorMessage: "UPDATE_APP_TO_LOGIN" }).category, "UPDATE_APP_TO_LOGIN");

        // 13b. Data-center migration during SendCode switches DC and retries safely
        let switchedDc = 0;
        let sendAttempts = 0;
        const fakeDcClient: any = {
            connected: true,
            _switchDC: async (dc: number) => {
                switchedDc = dc;
            },
            invoke: async (req: any) => {
                if (req instanceof Api.auth.SendCode) {
                    sendAttempts += 1;
                    if (sendAttempts === 1) {
                        const err: any = new Error("PHONE_MIGRATE_5");
                        err.errorMessage = "PHONE_MIGRATE_5";
                        err.newDc = 5;
                        throw err;
                    }
                    return {
                        phoneCodeHash: "hash_dc5_ok",
                        type: new Api.auth.SentCodeTypeApp({ length: 5 }),
                        nextType: new Api.auth.CodeTypeSms(),
                        timeout: 1
                    };
                }
                throw new Error("Unexpected RPC");
            }
        };

        const migratedOtp = await requestTelegramOtp(fakeDcClient, "+919876543210");
        assert.equal(switchedDc, 5);
        assert.equal(sendAttempts, 2);
        assert.equal(migratedOtp.phoneCodeHash, "hash_dc5_ok");
        assert.equal(migratedOtp.delivery.channel, "APP");

        // 10, 11, 12, 14, 15: End-to-end interactive flow with two simultaneous users (3001 & 3002),
        // country clarification, resend after timeout, wrong code, 2FA, and encrypted session storage
        const savedSessionDocs: any[] = [];
        const startedSessions: any[] = [];

        const origDescriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(MongoStore), "collections");
        Object.defineProperty(MongoStore, "collections", {
            configurable: true,
            get: () => ({
                vault: {
                    db: {
                        collection: () => ({
                            updateOne: async (_filter: any, update: any) => {
                                savedSessionDocs.push(update.$set);
                                return {};
                            }
                        })
                    }
                }
            })
        });

        const origStartSession = UserAccounts.startSession.bind(UserAccounts);
        (UserAccounts as any).startSession = async (rec: any) => {
            startedSessions.push(rec);
            return true;
        };

        try {
            const rec1 = makeBotRecorder();
            const rec2 = makeBotRecorder();

            // User 3001 & User 3002 start login simultaneously
            await ButtonRouter.route(
                {
                    data: Buffer.from("menu_connect"),
                    senderId: "3001",
                    messageId: 10,
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "3001" },
                    answer: async () => {},
                    edit: async (o: any) => rec1.editedMessages.push({ target: "3001", opts: o })
                },
                rec1.bot,
                "SamosaBot"
            );

            await ButtonRouter.route(
                {
                    data: Buffer.from("menu_connect"),
                    senderId: "3002",
                    messageId: 20,
                    isPrivate: true,
                    peerId: { className: "PeerUser", userId: "3002" },
                    answer: async () => {},
                    edit: async (o: any) => rec2.editedMessages.push({ target: "3002", opts: o })
                },
                rec2.bot,
                "SamosaBot"
            );

            // User 3001 sends ambiguous national number -> triggers country clarification prompt
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        id: 11,
                        text: "9876543210",
                        isPrivate: true,
                        peerId: { className: "PeerUser", userId: "3001" },
                        senderId: "3001",
                        delete: async () => {}
                    }
                },
                rec1.bot
            );
            const st1AfterAmbiguous = getActiveLoginStateForTest("3001")!;
            assert.equal(st1AfterAmbiguous.state, "AWAITING_COUNTRY_CONFIRMATION");
            assert.ok(rec1.editedMessages.at(-1)?.opts.text.includes("Please confirm your phone number"));

            // Inject mock client factory behavior via active state test hook after country selection
            // Simulate User 3001 tapping India (+91) button
            const origConnect = (await import("telegram")).TelegramClient.prototype.connect;
            const origInvoke = (await import("telegram")).TelegramClient.prototype.invoke;
            const origGetMe = (await import("telegram")).TelegramClient.prototype.getMe;

            let signInAttemptsUser1 = 0;
            let passwordAttemptsUser1 = 0;

            const baseProto = Object.getPrototypeOf((await import("telegram")).TelegramClient.prototype);
            const origConnectedDesc = Object.getOwnPropertyDescriptor(baseProto, "connected");
            (await import("telegram")).TelegramClient.prototype.connect = async function () {
                (this as any)._connected = true;
                return true;
            };
            Object.defineProperty(baseProto, "connected", {
                configurable: true,
                get: () => true
            });
            (await import("telegram")).TelegramClient.prototype.getMe = async function () {
                return { id: "3001", firstName: "Rahul", username: "rahul_in" } as any;
            };
            (await import("telegram")).TelegramClient.prototype.invoke = async function (req: any) {
                if (req instanceof Api.auth.SendCode) {
                    return {
                        phoneCodeHash: `hash_${req.phoneNumber}`,
                        type: new Api.auth.SentCodeTypeApp({ length: 5 }),
                        nextType: new Api.auth.CodeTypeSms(),
                        timeout: 1
                    };
                }
                if (req instanceof Api.auth.ResendCode) {
                    return {
                        phoneCodeHash: `resent_${req.phoneNumber}`,
                        type: new Api.auth.SentCodeTypeSms({ length: 5 })
                    };
                }
                if (req instanceof Api.auth.SignIn) {
                    signInAttemptsUser1 += 1;
                    if (req.phoneCode === "00000") {
                        const err: any = new Error("PHONE_CODE_INVALID");
                        err.errorMessage = "PHONE_CODE_INVALID";
                        throw err;
                    }
                    const twoFaErr: any = new Error("SESSION_PASSWORD_NEEDED");
                    twoFaErr.errorMessage = "SESSION_PASSWORD_NEEDED";
                    throw twoFaErr;
                }
                if (req instanceof Api.account.GetPassword) {
                    return {
                        currentAlgo: new Api.PasswordKdfAlgoUnknown(),
                        hint: "my_pet"
                    } as any;
                }
                if (req instanceof Api.auth.CheckPassword) {
                    passwordAttemptsUser1 += 1;
                    if (passwordAttemptsUser1 === 1) {
                        const badPwd: any = new Error("PASSWORD_HASH_INVALID");
                        badPwd.errorMessage = "PASSWORD_HASH_INVALID";
                        throw badPwd;
                    }
                    return { user: { id: "3001" } };
                }
                return {};
            };

            try {
                // User 3001 selects IN -> requests code for +919876543210
                await ButtonRouter.route(
                    {
                        data: Buffer.from(`auth_country:${st1AfterAmbiguous.nonce}:IN`),
                        senderId: "3001",
                        messageId: 10,
                        isPrivate: true,
                        peerId: { className: "PeerUser", userId: "3001" },
                        answer: async () => {},
                        edit: async (o: any) => rec1.editedMessages.push({ target: "3001", opts: o })
                    },
                    rec1.bot,
                    "SamosaBot"
                );

                // Simultaneously, User 3002 submits +44 7911 123456 -> independent state
                await BotEvents.handleMessageEvent(
                    {
                        message: {
                            id: 21,
                            text: "+44 7911 123456",
                            isPrivate: true,
                            peerId: { className: "PeerUser", userId: "3002" },
                            senderId: "3002",
                            delete: async () => {}
                        }
                    },
                    rec2.bot
                );

                const st1 = getActiveLoginStateForTest("3001")!;
                const st2 = getActiveLoginStateForTest("3002")!;
                assert.equal(st1.phoneNumber, "+919876543210");
                assert.equal(st2.phoneNumber, "+447911123456");
                assert.equal(st1.state, "AWAITING_OTP");
                assert.equal(st2.state, "AWAITING_OTP");

                // 10. Wait for permitted timeout and resend code for User 3001
                st1.resendAvailableAt = Date.now() - 100;
                await ButtonRouter.route(
                    {
                        data: Buffer.from("auth_resend"),
                        senderId: "3001",
                        messageId: 10,
                        isPrivate: true,
                        peerId: { className: "PeerUser", userId: "3001" },
                        answer: async () => {},
                        edit: async (o: any) => rec1.editedMessages.push({ target: "3001", opts: o })
                    },
                    rec1.bot,
                    "SamosaBot"
                );
                assert.equal(st1.phoneCodeHash, "resent_+919876543210");
                assert.equal(st1.delivery?.channel, "SMS");

                // 11. Wrong code keeps state in AWAITING_OTP
                await BotEvents.handleMessageEvent(
                    {
                        message: {
                            id: 12,
                            text: "0 0 0 0 0",
                            isPrivate: true,
                            peerId: { className: "PeerUser", userId: "3001" },
                            senderId: "3001",
                            delete: async () => {}
                        }
                    },
                    rec1.bot
                );
                assert.equal(signInAttemptsUser1, 1);
                assert.equal(getActiveLoginStateForTest("3001")?.state, "AWAITING_OTP");

                // Valid code transitions to AWAITING_2FA
                await BotEvents.handleMessageEvent(
                    {
                        message: {
                            id: 13,
                            text: "1 2 3 4 5",
                            isPrivate: true,
                            peerId: { className: "PeerUser", userId: "3001" },
                            senderId: "3001",
                            delete: async () => {}
                        }
                    },
                    rec1.bot
                );
                assert.equal(getActiveLoginStateForTest("3001")?.state, "AWAITING_2FA");

                // 12. Wrong 2FA password keeps valid pending auth state intact; second 2FA password succeeds
                (st1.clientInstance as any).session = { save: () => "1BVtsOHoBu_valid_session_string_test" };
                // Stub computeCheck behavior by temporarily catching unknown algo inside verifyTelegramTwoFa test
                const pwdMod = await import("telegram/Password");
                const origComputeCheck = pwdMod.computeCheck;
                (pwdMod as any).computeCheck = async () => new Api.InputCheckPasswordEmpty();

                try {
                    await BotEvents.handleMessageEvent(
                        {
                            message: {
                                id: 14,
                                text: "wrong_2fa_pass",
                                isPrivate: true,
                                peerId: { className: "PeerUser", userId: "3001" },
                                senderId: "3001",
                                delete: async () => {}
                            }
                        },
                        rec1.bot
                    );
                    assert.equal(getActiveLoginStateForTest("3001")?.state, "AWAITING_2FA");

                    await BotEvents.handleMessageEvent(
                        {
                            message: {
                                id: 15,
                                text: "correct_2fa_pass",
                                isPrivate: true,
                                peerId: { className: "PeerUser", userId: "3001" },
                                senderId: "3001",
                                delete: async () => {}
                            }
                        },
                        rec1.bot
                    );
                } finally {
                    (pwdMod as any).computeCheck = origComputeCheck;
                }

                // 15. Verify session was AES-256-GCM encrypted, 2FA password was NEVER stored, and User 3002 was unaffected
                assert.equal(getActiveLoginStateForTest("3001"), undefined);
                assert.equal(getActiveLoginStateForTest("3002")?.phoneNumber, "+447911123456");
                assert.equal(savedSessionDocs.length, 1);
                assert.ok(String(savedSessionDocs[0].sessionString).startsWith("enc:v1:"));
                assert.equal(savedSessionDocs[0].twoFaSecret, undefined);
                const decrypted = decryptField(savedSessionDocs[0].sessionString);
                assert.equal(decrypted.success, true);
                assert.equal(decrypted.data, "1BVtsOHoBu_valid_session_string_test");
                assert.equal(startedSessions.length, 1);
            } finally {
                if (origConnectedDesc) {
                    Object.defineProperty(baseProto, "connected", origConnectedDesc);
                }
                (await import("telegram")).TelegramClient.prototype.connect = origConnect;
                (await import("telegram")).TelegramClient.prototype.invoke = origInvoke;
                (await import("telegram")).TelegramClient.prototype.getMe = origGetMe;
            }
        } finally {
            (UserAccounts as any).startSession = origStartSession;
            if (origDescriptor) {
                Object.defineProperty(MongoStore, "collections", origDescriptor);
            } else {
                delete (MongoStore as any).collections;
            }
        }
    });
});
