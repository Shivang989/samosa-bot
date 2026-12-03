import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { Api, TelegramClient } from "telegram";
import { decryptField } from "../../src/security/encrypt";
import {
    getAllCountries,
    paginateCountries,
    searchCountries
} from "../../src/features/login/country";
import { normalizeInternationalPhone } from "../../src/features/login/phone-parser";
import { inspectSentCodeDelivery } from "../../src/features/login/code-delivery";
import { applyKeypadAction, buildOtpVerificationScreen } from "../../src/features/login/code-input";
import { mapTelegramAuthError } from "../../src/features/login/errors";
import { requestTelegramOtp } from "../../src/features/login/code-request";
import {
    LoginRateLimiter,
    resetLocalRateLimitsForTest
} from "../../src/features/login/rate-limit";
import { buildQrLoginDeepLink, generateQrPngBuffer } from "../../src/features/login/qr-login";
import {
    dropInMemoryLoginStateForTest,
    getActiveLoginStateForTest,
    loadLoginSession,
    persistLoginSession,
    terminateLoginSession
} from "../../src/features/login/state";
import { registerAllFeatures } from "../../src/features/register";
import { BotEvents } from "../../src/telegram/bot/events";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { UserAccounts } from "../../src/telegram/user/accounts";
import { MongoStore } from "../../src/data/mongo/client";
import { RedisPool } from "../../src/data/redis/clients";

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

describe("Samosa Complete Phone Login Overhaul — Comprehensive Test Suite", () => {
    beforeEach(async () => {
        resetLocalRateLimitsForTest();
        await terminateLoginSession("3001", "CANCELLED");
        await terminateLoginSession("3002", "CANCELLED");
        await terminateLoginSession("3003", "CANCELLED");
    });

    it("1. Global Country Catalog & Search (All 240+ countries, flags, calling codes, ISO search, pagination)", () => {
        const all = getAllCountries();
        assert.ok(all.length >= 240, `Expected full global country catalog, got ${all.length}`);

        const byIso = searchCountries("DE");
        assert.equal(byIso[0]?.iso, "DE");
        assert.equal(byIso[0]?.callingCode, "49");
        assert.equal(byIso[0]?.flag, "🇩🇪");

        const byCode = searchCountries("+237");
        assert.equal(byCode[0]?.iso, "CM");
        assert.equal(byCode[0]?.name, "Cameroon");

        const byName = searchCountries("United Arab");
        assert.equal(byName[0]?.iso, "AE");
        assert.equal(byName[0]?.callingCode, "971");

        // Shared +1 calling code returns multiple regions (US, CA, etc.) rather than assuming one
        const plusOne = searchCountries("+1");
        assert.ok(plusOne.length > 5);
        assert.equal(plusOne[0]?.sharedCallingCode, true);

        const page0 = paginateCountries("", 0, 8);
        const page1 = paginateCountries("", 1, 8);
        assert.equal(page0.items.length, 8);
        assert.equal(page1.items.length, 8);
        assert.notEqual(page0.items[0].iso, page1.items[0].iso);
    });

    it("2. Number Parsing Fixtures (IN, US/CA +1, GB, CM, AE, RU, BR, ID, DE, Unicode, trunk zeros, conflicts & ambiguity)", () => {
        // India (+ & 00 & national & Unicode)
        assert.equal(normalizeInternationalPhone("+91 98765 43210").e164, "+919876543210");
        assert.equal(normalizeInternationalPhone("0091 98765 43210").e164, "+919876543210");
        assert.equal(normalizeInternationalPhone("98765 43210", "IN").e164, "+919876543210");
        assert.equal(normalizeInternationalPhone("+९१ ९८७६५-४३२१०").e164, "+919876543210");

        // US & shared +1 regions (Canada)
        const us = normalizeInternationalPhone("+1 (650) 253-0000");
        assert.equal(us.valid, true);
        assert.equal(us.e164, "+16502530000");
        assert.ok((us.sharedRegionOptions?.length || 0) > 1);

        const ca = normalizeInternationalPhone("416-555-0199", "CA");
        assert.equal(ca.valid, true);
        assert.equal(ca.e164, "+14165550199");
        assert.equal(ca.countryIso, "CA");

        // United Kingdom (national leading 0 trunk prefix preserved properly)
        const gb = normalizeInternationalPhone("07911 123456", "GB");
        assert.equal(gb.valid, true);
        assert.equal(gb.e164, "+447911123456");

        // Cameroon (+237)
        assert.equal(normalizeInternationalPhone("+237 671 23 45 67").e164, "+237671234567");
        assert.equal(normalizeInternationalPhone("671234567", "CM").e164, "+237671234567");

        // UAE (+971)
        assert.equal(normalizeInternationalPhone("+971 50 123 4567").e164, "+971501234567");
        assert.equal(normalizeInternationalPhone("050 123 4567", "AE").e164, "+971501234567");

        // Russia (+7)
        assert.equal(normalizeInternationalPhone("+7 916 123-45-67").e164, "+79161234567");

        // Brazil (+55)
        assert.equal(normalizeInternationalPhone("+55 11 98765-4321").e164, "+5511987654321");

        // Indonesia (+62)
        assert.equal(normalizeInternationalPhone("+62 812-3456-7890").e164, "+6281234567890");
        assert.equal(normalizeInternationalPhone("0812-3456-7890", "ID").e164, "+6281234567890");

        // Germany (+49)
        assert.equal(normalizeInternationalPhone("+49 151 23456789").e164, "+4915123456789");
        assert.equal(normalizeInternationalPhone("0151 23456789", "DE").e164, "+4915123456789");

        // Conflicting selected country (IN) vs explicit international prefix (+49)
        const conflict = normalizeInternationalPhone("+49 151 23456789", "IN");
        assert.equal(conflict.valid, true);
        assert.equal(conflict.e164, "+4915123456789");
        assert.equal(conflict.countryIso, "DE");
        assert.equal(conflict.countryConflict, true);

        // Missing country code on national number -> NEEDS_COUNTRY (never guesses)
        const missingCc = normalizeInternationalPhone("9876543210");
        assert.equal(missingCc.status, "NEEDS_COUNTRY");
        assert.equal(missingCc.valid, false);

        // Invalid length
        const tooShort = normalizeInternationalPhone("+91 12345");
        assert.equal(tooShort.status, "INVALID");
        assert.equal(tooShort.valid, false);
    });

    it("3. Telegram SentCode Delivery Detection & Dynamic Keypad / Word-Phrase Entry", () => {
        // App notification with length 5 and nextType SMS
        const app = inspectSentCodeDelivery({
            type: new Api.auth.SentCodeTypeApp({ length: 5 }),
            nextType: new Api.auth.CodeTypeSms(),
            timeout: 60
        });
        assert.equal(app.channel, "APP");
        assert.equal(app.isNumeric, true);
        assert.equal(app.codeLength, 5);
        assert.equal(app.canResend, true);
        assert.equal(app.nextChannelLabel, "SMS");
        assert.equal(app.timeoutSeconds, 60);

        // SMS delivery with length 6
        const sms = inspectSentCodeDelivery({
            type: new Api.auth.SentCodeTypeSms({ length: 6 })
        });
        assert.equal(sms.channel, "SMS");
        assert.equal(sms.isNumeric, true);
        assert.equal(sms.codeLength, 6);
        assert.equal(sms.canResend, false);

        // Email verification
        const email = inspectSentCodeDelivery({
            type: new Api.auth.SentCodeTypeEmailCode({
                emailPattern: "s***@example.com",
                length: 6
            })
        });
        assert.equal(email.channel, "EMAIL");
        assert.ok(email.instructions.includes("s***@example.com"));

        // Secret word delivery -> switches to text-only prompt (no numeric keypad)
        const smsWord = inspectSentCodeDelivery({
            type: new Api.auth.SentCodeTypeSmsWord({ beginning: "sam" })
        });
        assert.equal(smsWord.channel, "SMS_WORD");
        assert.equal(smsWord.isNumeric, false);
        const wordScreen = buildOtpVerificationScreen({
            maskedPhone: "+919•••••3210",
            delivery: smsWord,
            keypadBuffer: "",
            nonce: "abc123"
        });
        assert.ok(wordScreen.text.includes("verification word or phrase"));
        assert.equal(wordScreen.buttons.length, 2); // Cancel + Didn't get the code?

        // Numeric keypad actions: digit entry, maxLength enforcement, backspace, clear, submit
        let buf = "";
        for (const d of ["1", "2", "3", "4", "5", "9"]) {
            buf = applyKeypadAction(buf, d, 5).buffer;
        }
        assert.equal(buf, "12345"); // 6th digit blocked by codeLength=5
        buf = applyKeypadAction(buf, "back", 5).buffer;
        assert.equal(buf, "1234");
        const submitted = applyKeypadAction(buf, "submit", 5);
        assert.equal(submitted.submitted, true);
        assert.equal(submitted.buffer, "1234");
        buf = applyKeypadAction(buf, "clear", 5).buffer;
        assert.equal(buf, "");
    });

    it("4. Distributed Rate Limiter, Cooldowns, Flood Override & QR Login Deep Link", async () => {
        const limiter = new LoginRateLimiter({
            minRequestIntervalSeconds: 60,
            maxRequestsPerWindow: 3,
            windowSeconds: 900,
            cooldownSeconds: 900
        });

        const t0 = 1_700_000_000_000;
        const r1 = await limiter.checkAndConsumeCodeRequest("u1", "+919876543210", t0);
        assert.equal(r1.allowed, true);

        // Immediate duplicate within 60s blocked
        const rFast = await limiter.checkAndConsumeCodeRequest("u1", "+919876543210", t0 + 10_000);
        assert.equal(rFast.allowed, false);
        assert.equal(rFast.reason, "INTERVAL");

        // 2nd and 3rd valid requests spaced >= 60s
        const r2 = await limiter.checkAndConsumeCodeRequest("u1", "+919876543211", t0 + 65_000);
        assert.equal(r2.allowed, true);
        const r3 = await limiter.checkAndConsumeCodeRequest("u1", "+919876543212", t0 + 130_000);
        assert.equal(r3.allowed, true);

        // 4th request within 15m triggers 15m cooldown even when changing phone number
        const r4 = await limiter.checkAndConsumeCodeRequest("u1", "+919876543213", t0 + 195_000);
        assert.equal(r4.allowed, false);
        assert.equal(r4.remainingSeconds, 900);

        // Telegram flood wait longer than local cooldown overrides local cooldown
        const effective = await limiter.applyExternalFloodCooldown("u2", "+447911123456", 1800, t0);
        assert.equal(effective, 1800);

        // Official QR login deep link & PNG buffer generation
        const link = buildQrLoginDeepLink(Buffer.from("test_login_token_bytes"));
        assert.ok(link.startsWith("tg://login?token="));
        const png = await generateQrPngBuffer(link);
        assert.ok(png.length > 200);
        assert.equal(png.subarray(1, 4).toString("ascii"), "PNG");
    });

    it("5. Full End-to-End State Machine (Country Search -> Review -> Keypad/Manual OTP -> Resend -> 2FA -> DC Migration -> Restart Recovery -> Encrypted Persistence)", async () => {
        // Verify all required error mappings
        assert.equal(mapTelegramAuthError({ errorMessage: "PHONE_NUMBER_INVALID" }).category, "PHONE_NUMBER_INVALID");
        assert.equal(mapTelegramAuthError({ errorMessage: "PHONE_NUMBER_FLOOD" }).category, "PHONE_NUMBER_FLOOD");
        assert.equal(mapTelegramAuthError({ errorMessage: "PHONE_PASSWORD_FLOOD_90" }).waitSeconds, 90);
        assert.equal(mapTelegramAuthError({ errorMessage: "API_ID_INVALID" }).notifyOwner, true);
        assert.equal(mapTelegramAuthError({ errorMessage: "API_ID_PUBLISHED_FLOOD" }).notifyOwner, true);
        assert.equal(mapTelegramAuthError({ errorMessage: "UPDATE_APP_TO_LOGIN" }).category, "UPDATE_APP_TO_LOGIN");

        // Verify DC migration during SendCode
        let switchedDc = 0;
        let attempts = 0;
        const dcClient: any = {
            connected: true,
            _switchDC: async (dc: number) => {
                switchedDc = dc;
            },
            invoke: async (req: any) => {
                if (req instanceof Api.auth.SendCode) {
                    attempts += 1;
                    if (attempts === 1) {
                        const err: any = new Error("PHONE_MIGRATE_5");
                        err.errorMessage = "PHONE_MIGRATE_5";
                        err.newDc = 5;
                        throw err;
                    }
                    return {
                        phoneCodeHash: "hash_dc5_verified",
                        type: new Api.auth.SentCodeTypeApp({ length: 5 }),
                        nextType: new Api.auth.CodeTypeSms(),
                        timeout: 60
                    };
                }
                throw new Error("Unexpected RPC");
            }
        };
        const dcRes = await requestTelegramOtp(dcClient, "+919876543210");
        assert.equal(switchedDc, 5);
        assert.equal(dcRes.phoneCodeHash, "hash_dc5_verified");

        // Mock persistence + TelegramClient network calls for multi-user end-to-end flow
        const savedDocs: any[] = [];
        const origMongoDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(MongoStore), "collections");
        Object.defineProperty(MongoStore, "collections", {
            configurable: true,
            get: () => ({
                vault: {
                    db: {
                        collection: () => ({
                            updateOne: async (_f: any, u: any) => {
                                savedDocs.push(u.$set);
                                return {};
                            }
                        })
                    }
                }
            })
        });

        const origStartSession = UserAccounts.startSession.bind(UserAccounts);
        (UserAccounts as any).startSession = async () => true;

        const baseProto = Object.getPrototypeOf(TelegramClient.prototype);
        const origConnectedDesc = Object.getOwnPropertyDescriptor(baseProto, "connected");
        const origConnect = TelegramClient.prototype.connect;
        const origInvoke = TelegramClient.prototype.invoke;
        const origGetMe = TelegramClient.prototype.getMe;

        let signInCount = 0;
        let pwdCount = 0;

        TelegramClient.prototype.connect = async function () {
            (this as any)._connected = true;
            return true;
        };
        Object.defineProperty(baseProto, "connected", {
            configurable: true,
            get: () => true
        });
        TelegramClient.prototype.getMe = async function () {
            return { id: "3001", firstName: "Aarav", username: "aarav_in" } as any;
        };
        TelegramClient.prototype.invoke = async function (req: any) {
            if (req instanceof Api.auth.SendCode) {
                return {
                    phoneCodeHash: `hash_${req.phoneNumber}`,
                    type: new Api.auth.SentCodeTypeApp({ length: 5 }),
                    nextType: new Api.auth.CodeTypeSms(),
                    timeout: 30
                };
            }
            if (req instanceof Api.auth.ResendCode) {
                return {
                    phoneCodeHash: `resent_${req.phoneNumber}`,
                    type: new Api.auth.SentCodeTypeSms({ length: 5 })
                };
            }
            if (req instanceof Api.auth.SignIn) {
                signInCount += 1;
                if (req.phoneCode === "11111") {
                    const bad: any = new Error("PHONE_CODE_INVALID");
                    bad.errorMessage = "PHONE_CODE_INVALID";
                    throw bad;
                }
                const needPwd: any = new Error("SESSION_PASSWORD_NEEDED");
                needPwd.errorMessage = "SESSION_PASSWORD_NEEDED";
                throw needPwd;
            }
            if (req instanceof Api.account.GetPassword) {
                return { currentAlgo: new Api.PasswordKdfAlgoUnknown(), hint: "childhood_city" } as any;
            }
            if (req instanceof Api.auth.CheckPassword) {
                pwdCount += 1;
                if (pwdCount === 1) {
                    const badPwd: any = new Error("PASSWORD_HASH_INVALID");
                    badPwd.errorMessage = "PASSWORD_HASH_INVALID";
                    throw badPwd;
                }
                return { user: { id: "3001" } };
            }
            return {};
        };

        const pwdMod = await import("telegram/Password");
        const origComputeCheck = pwdMod.computeCheck;
        (pwdMod as any).computeCheck = async () => new Api.InputCheckPasswordEmpty();

        try {
            const rec1 = makeBotRecorder();
            const rec2 = makeBotRecorder();

            // User 3001 & User 3002 start login concurrently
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

            // Unrelated commands (.ping / #ping) are NOT intercepted as phone numbers
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        id: 11,
                        text: ".ping",
                        isPrivate: true,
                        peerId: { className: "PeerUser", userId: "3001" },
                        senderId: "3001"
                    }
                },
                rec1.bot
            );
            assert.equal(getActiveLoginStateForTest("3001")?.state, "PHONE_INPUT");

            // User 3001 sends ambiguous national number -> transitions once to COUNTRY_SELECTION
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        id: 12,
                        text: "9876543210",
                        isPrivate: true,
                        peerId: { className: "PeerUser", userId: "3001" },
                        senderId: "3001",
                        delete: async () => {}
                    }
                },
                rec1.bot
            );
            const s1Country = getActiveLoginStateForTest("3001")!;
            assert.equal(s1Country.state, "COUNTRY_SELECTION");

            // User 3001 searches "India" in COUNTRY_SELECTION and picks IN -> transitions to PHONE_REVIEW
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        id: 13,
                        text: "India",
                        isPrivate: true,
                        peerId: { className: "PeerUser", userId: "3001" },
                        senderId: "3001",
                        delete: async () => {}
                    }
                },
                rec1.bot
            );
            assert.equal(getActiveLoginStateForTest("3001")?.countrySearchQuery, "India");

            await ButtonRouter.route(
                {
                    data: Buffer.from(`auth_pick_country:${s1Country.nonce}:IN`),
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
            assert.equal(getActiveLoginStateForTest("3001")?.state, "PHONE_REVIEW");
            assert.equal(getActiveLoginStateForTest("3001")?.e164Phone, "+919876543210");

            // User 3002 simultaneously enters +44 7911 123456 -> enters PHONE_REVIEW independently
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
            assert.equal(getActiveLoginStateForTest("3002")?.state, "PHONE_REVIEW");
            assert.equal(getActiveLoginStateForTest("3002")?.e164Phone, "+447911123456");

            // User 3001 taps Continue on PHONE_REVIEW -> requests OTP -> AWAITING_CODE
            await ButtonRouter.route(
                {
                    data: Buffer.from(`auth_confirm:${s1Country.nonce}`),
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
            const s1Otp = getActiveLoginStateForTest("3001")!;
            assert.equal(s1Otp.state, "AWAITING_CODE");
            assert.equal(s1Otp.phoneCodeHash, "hash_+919876543210");

            // Simulate Redis state persistence & in-memory loss (restart recovery check)
            const flowKv = new Map<string, string>();
            const origFlowGet = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(RedisPool), "getClient");
            Object.defineProperty(RedisPool, "getClient", {
                configurable: true,
                get: () => (role: string) =>
                    role === "flow"
                        ? {
                              get: async (k: string) => flowKv.get(k) || null,
                              set: async (k: string, v: string) => {
                                  flowKv.set(k, v);
                                  return "OK";
                              },
                              del: async (k: string) => {
                                  flowKv.delete(k);
                                  return 1;
                              }
                          }
                        : null
            });

            try {
                await persistLoginSession(s1Otp);
                dropInMemoryLoginStateForTest("3001");
                assert.equal(getActiveLoginStateForTest("3001"), undefined);
                const restored = await loadLoginSession("3001");
                assert.equal(restored?.e164Phone, "+919876543210");
                assert.equal(restored?.phoneCodeHash, "hash_+919876543210");
                assert.equal(restored?.state, "AWAITING_CODE");
                restored!.clientInstance = s1Otp.clientInstance;
            } finally {
                if (origFlowGet) {
                    Object.defineProperty(RedisPool, "getClient", origFlowGet);
                }
            }

            // Resend after permitted timeout updates phoneCodeHash & delivery method
            const s1Active = getActiveLoginStateForTest("3001")!;
            s1Active.resendAvailableAt = Date.now() - 100;
            await ButtonRouter.route(
                {
                    data: Buffer.from(`auth_resend:${s1Active.nonce}`),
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
            assert.equal(s1Active.phoneCodeHash, "resent_+919876543210");
            assert.equal(s1Active.delivery?.channel, "SMS");

            // Enter wrong OTP via inline keypad -> stays in AWAITING_CODE
            for (const d of ["1", "1", "1", "1", "1", "submit"]) {
                await ButtonRouter.route(
                    {
                        data: Buffer.from(`auth_kp:${s1Active.nonce}:${d}`),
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
            }
            assert.equal(signInCount, 1);
            assert.equal(getActiveLoginStateForTest("3001")?.state, "AWAITING_CODE");

            // Enter valid OTP -> transitions to AWAITING_2FA
            for (const d of ["1", "2", "3", "4", "5", "submit"]) {
                await ButtonRouter.route(
                    {
                        data: Buffer.from(`auth_kp:${s1Active.nonce}:${d}`),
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
            }
            assert.equal(getActiveLoginStateForTest("3001")?.state, "AWAITING_2FA");

            // Wrong 2FA password preserves AWAITING_2FA state; correct 2FA password completes & encrypts session
            (s1Active.clientInstance as any).session = { save: () => "1BVtsOHoBu_valid_session_string_test" };
            await BotEvents.handleMessageEvent(
                {
                    message: {
                        id: 14,
                        text: "wrong_2fa",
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
                        text: "correct_2fa",
                        isPrivate: true,
                        peerId: { className: "PeerUser", userId: "3001" },
                        senderId: "3001",
                        delete: async () => {}
                    }
                },
                rec1.bot
            );

            // Verify User 3001 succeeded with AES-256-GCM encrypted session, and User 3002 remained completely isolated
            assert.equal(getActiveLoginStateForTest("3001"), undefined);
            assert.equal(getActiveLoginStateForTest("3002")?.e164Phone, "+447911123456");
            assert.equal(savedDocs.length, 1);
            assert.ok(String(savedDocs[0].sessionString).startsWith("enc:v1:"));
            const decrypted = decryptField(savedDocs[0].sessionString);
            assert.equal(decrypted.success, true);
            assert.equal(decrypted.data, "1BVtsOHoBu_valid_session_string_test");
        } finally {
            (pwdMod as any).computeCheck = origComputeCheck;
            if (origConnectedDesc) {
                Object.defineProperty(baseProto, "connected", origConnectedDesc);
            }
            TelegramClient.prototype.connect = origConnect;
            TelegramClient.prototype.invoke = origInvoke;
            TelegramClient.prototype.getMe = origGetMe;
            (UserAccounts as any).startSession = origStartSession;
            if (origMongoDesc) {
                Object.defineProperty(MongoStore, "collections", origMongoDesc);
            }
        }
    });
});
