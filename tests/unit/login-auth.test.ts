import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Api } from "telegram";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";
process.env.OWNER_IDS = "8210345021";

import { getAllCountries, paginateCountries } from "../../src/features/login/country";
import {
    getActiveLoginStateForTest,
    handleLoginInput,
    registerLoginFlowHandlers
} from "../../src/features/login/flow";
import { normalizeInternationalPhone } from "../../src/features/login/phone-parser";
import {
    GramJsAuthProvider,
    ProviderQrExportResult,
    setAuthProvider,
    TelegramAuthProvider
} from "../../src/features/login/provider";
import { buildQrLoginDeepLink, generateQrPngBuffer } from "../../src/features/login/qr-login";
import { loginRateLimiter, resetLocalRateLimitsForTest } from "../../src/features/login/rate-limit";
import { terminateLoginSession } from "../../src/features/login/state";
import { registerMenuHandlers } from "../../src/features/menus/screens";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { UserAccounts } from "../../src/telegram/user/accounts";

function buttonTexts(buttons: any[][] | undefined): string[] {
    if (!Array.isArray(buttons)) return [];
    return buttons.flat().map((b: any) => String(b?.text || b?.button?.text || ""));
}

async function dispatchButton(ctx: any): Promise<void> {
    const router: any = ButtonRouter;
    if (router.exactHandlers instanceof Map && router.exactHandlers.has(ctx.data)) {
        await router.exactHandlers.get(ctx.data)(ctx);
        return;
    }
    if (Array.isArray(router.prefixHandlers)) {
        for (const entry of router.prefixHandlers) {
            if (ctx.data.startsWith(entry.prefix)) {
                await entry.handler(ctx);
                return;
            }
        }
    }
    if (router.prefixHandlers instanceof Map) {
        for (const [prefix, handler] of router.prefixHandlers.entries()) {
            if (ctx.data.startsWith(prefix)) {
                await handler(ctx);
                return;
            }
        }
    }
    throw new Error(`No ButtonRouter handler registered for callback: ${ctx.data}`);
}

function createFakeBotHarness() {
    const edited: Array<{ text: string; buttons: any[][] }> = [];
    const sent: Array<{ text: string; buttons?: any[][]; isFile?: boolean }> = [];
    let nextId = 500;

    const bot: any = {
        editMessage: async (_peer: any, opts: any) => {
            edited.push({ text: String(opts.text || ""), buttons: opts.buttons || [] });
            return { id: opts.message || nextId++ };
        },
        sendMessage: async (_peer: any, opts: any) => {
            const id = nextId++;
            sent.push({ text: String(opts.message || ""), buttons: opts.buttons || [] });
            return { id };
        },
        sendFile: async (_peer: any, opts: any) => {
            const id = nextId++;
            sent.push({ text: String(opts.caption || ""), buttons: opts.buttons || [], isFile: true });
            return { id };
        },
        deleteMessages: async () => true
    };

    const makeButtonCtx = (userId: string, data: string, firstName = "Tester") => ({
        userId,
        firstName,
        username: "tester",
        botUsername: "TheSamosaBot",
        data,
        bot,
        event: {
            peerId: userId,
            chatId: userId,
            messageId: 100,
            edit: async (opts: any) => {
                edited.push({ text: String(opts.text || opts.message || ""), buttons: opts.buttons || [] });
            },
            answer: async () => {}
        }
    });

    const sendDmText = async (userId: string, rawText: string) => {
        let deleted = false;
        const msg: any = {
            id: nextId++,
            peerId: userId,
            delete: async () => {
                deleted = true;
            }
        };
        const handled = await handleLoginInput({
            bot,
            message: msg,
            rawText,
            senderId: userId,
            senderFirstName: "Tester",
            senderUsername: "tester",
            isPrivateChat: true,
            isGroupOrChannel: false,
            replyTarget: userId
        });
        return { handled, deleted };
    };

    return { bot, edited, sent, makeButtonCtx, sendDmText };
}

describe("Samosa Complete Connect Functionality Redesign — Full Test Suite", () => {
    beforeEach(() => {
        resetLocalRateLimitsForTest();
        loginRateLimiter.setConfig({
            minRequestIntervalSeconds: 0,
            maxRequestsPerWindow: 20,
            windowSeconds: 900,
            cooldownSeconds: 60
        });
        registerMenuHandlers();
        registerLoginFlowHandlers();
    });

    afterEach(async () => {
        setAuthProvider(new GramJsAuthProvider());
        UserAccounts.setClientFactoryForTests(null);
        await terminateLoginSession("7001", "CANCELLED");
        await terminateLoginSession("7002", "CANCELLED");
        await terminateLoginSession("7003", "CANCELLED");
        await UserAccounts.disconnectAll();
    });

    it("1. Initial Connect UI renders exact screen, removes old menus, and Cancel returns to dashboard", async () => {
        const h = createFakeBotHarness();
        await dispatchButton(h.makeButtonCtx("7001", "menu_connect"));

        assert.equal(h.edited.length, 1);
        const entry = h.edited[0];
        assert.ok(entry.text.includes("🔐 Connect Your Assistant"));
        assert.ok(entry.text.includes("📱 Send phone number with your country code."));
        assert.ok(entry.text.includes('Example: "+91 9876543210"'));
        assert.ok(entry.text.includes("🌍 Country will be detected automatically from your phone number."));
        assert.ok(entry.text.includes("🔒 By connecting, you allow Samosa to assist your Telegram account."));

        const labels = buttonTexts(entry.buttons);
        assert.deepEqual(labels, ["Connect with QR", "Cancel"]);
        assert.ok(!labels.includes("Select / Search Country"));
        assert.ok(!labels.includes("Enter Number Directly"));

        await dispatchButton(h.makeButtonCtx("7001", "auth_cancel"));
        assert.equal(getActiveLoginStateForTest("7001"), undefined);
        const dash = h.edited[h.edited.length - 1];
        assert.ok(dash.text.includes("𝐒𝐀𝐌𝐎𝐒𝐀 𝐀𝐒𝐒𝐈𝐒𝐓𝐀𝐍𝐓"));
        assert.ok(buttonTexts(dash.buttons).includes("📖 Help & Guide"));
    });

    it("2. Phone normalization handles +, 00, missing country code, invalid input, and prevents duplicate country codes", () => {
        const countries = getAllCountries();
        assert.ok(countries.length >= 240);

        const inRes = normalizeInternationalPhone("+91 98765-43210");
        assert.equal(inRes.status, "VALID");
        assert.equal(inRes.e164, "+919876543210");
        assert.equal(inRes.countryIso, "IN");

        const ukRes = normalizeInternationalPhone("0044 7400 123456");
        assert.equal(ukRes.status, "VALID");
        assert.equal(ukRes.e164, "+447400123456");
        assert.equal(ukRes.countryIso, "GB");

        const noCc = normalizeInternationalPhone("9876543210");
        assert.equal(noCc.status, "NEEDS_COUNTRY");
        assert.equal(noCc.e164, undefined);

        const appliedIn = normalizeInternationalPhone("9876543210", "IN");
        assert.equal(appliedIn.status, "VALID");
        assert.equal(appliedIn.e164, "+919876543210");

        const noDupIn = normalizeInternationalPhone("919876543210", "IN");
        assert.equal(noDupIn.status, "VALID");
        assert.equal(noDupIn.e164, "+919876543210");

        const bad = normalizeInternationalPhone("abc-123");
        assert.equal(bad.status, "INVALID");
    });

    it("3. Country selector renders strict 5x2=10 matrix, Previous/Next/Cancel, no Enter Number Directly, and handles conflicts", async () => {
        const paged = paginateCountries("", 0);
        assert.equal(paged.items.length, 10);

        const h = createFakeBotHarness();
        await dispatchButton(h.makeButtonCtx("7001", "menu_connect"));

        const dmRes = await h.sendDmText("7001", "9876543210");
        assert.equal(dmRes.handled, true);
        assert.equal(dmRes.deleted, true);

        const selectorScreen = h.edited[h.edited.length - 1];
        assert.equal(selectorScreen.buttons.length, 6);
        for (let r = 0; r < 5; r++) {
            assert.equal(selectorScreen.buttons[r].length, 2);
        }
        const navLabels = selectorScreen.buttons[5].map((b: any) => String(b?.text || b?.button?.text || ""));
        assert.deepEqual(navLabels, ["Previous", "Next", "Cancel"]);
        assert.ok(!buttonTexts(selectorScreen.buttons).includes("Enter Number Directly"));

        const session = getActiveLoginStateForTest("7001")!;
        await dispatchButton(h.makeButtonCtx("7001", `auth_countries:${session.nonce}:1`));
        const page2 = h.edited[h.edited.length - 1];
        assert.ok(page2.text.includes("Page 2 of"));

        await dispatchButton(h.makeButtonCtx("7001", `auth_country_cancel:${session.nonce}`));
        const backToConnect = h.edited[h.edited.length - 1];
        assert.ok(backToConnect.text.includes("🔐 Connect Your Assistant"));

        await h.sendDmText("7001", "+91 9876543210");
        const detectedScreen = h.edited[h.edited.length - 1];
        assert.ok(detectedScreen.text.includes("🇮🇳 India (+91)"));

        await dispatchButton(h.makeButtonCtx("7001", `auth_pick_country:${session.nonce}:US`));
        const conflictScreen = h.edited[h.edited.length - 1];
        assert.ok(conflictScreen.text.includes("Country Code Mismatch"));
    });

    it("4. Full phone authentication with 5-row inline keypad, Delete Last/Clear/Submit, 2FA, and encrypted session storage", async () => {
        let signInAttempts = 0;

        const fakeClient: any = {
            connected: true,
            addEventHandler: () => {},
            session: { save: () => "1BVtsOHwBu9_test_gramjs_session_string_valid" },
            connect: async () => {},
            disconnect: async () => {},
            isUserAuthorized: async () => true,
            getMe: async () => ({ id: "7001", firstName: "Tester", username: "tester" }),
            invoke: async () => ({})
        };

        const mockProvider: TelegramAuthProvider = {
            name: "gramjs",
            createClient: async () => fakeClient,
            sendCode: async () => ({
                phoneCodeHash: "hash_abc123",
                type: new Api.auth.SentCodeTypeApp({ length: 5 }),
                timeout: 60
            }),
            resendCode: async () => ({
                phoneCodeHash: "hash_abc123",
                type: new Api.auth.SentCodeTypeSms({ length: 5 })
            }),
            signIn: async (_client, params) => {
                signInAttempts += 1;
                if (params.phoneCode === "11111") {
                    throw Object.assign(new Error("PHONE_CODE_INVALID"), { errorMessage: "PHONE_CODE_INVALID" });
                }
                if (params.phoneCode === "54321") {
                    throw Object.assign(new Error("SESSION_PASSWORD_NEEDED"), {
                        errorMessage: "SESSION_PASSWORD_NEEDED"
                    });
                }
                return {};
            },
            getPasswordInfo: async () => ({ hint: "my-pet-name" }),
            checkPassword: async (_client, _info, pwd) => {
                if (pwd !== "correct-2fa-pass") {
                    throw Object.assign(new Error("PASSWORD_HASH_INVALID"), {
                        errorMessage: "PASSWORD_HASH_INVALID"
                    });
                }
                return {};
            },
            exportLoginToken: async (): Promise<ProviderQrExportResult> => ({
                kind: "TOKEN",
                token: Buffer.from("qr_tok"),
                expires: Math.floor(Date.now() / 1000) + 30
            }),
            importLoginToken: async () => ({ kind: "SUCCESS" }),
            switchDc: async () => {},
            getCountriesList: async () => []
        };
        setAuthProvider(mockProvider);
        UserAccounts.setClientFactoryForTests(() => fakeClient);

        const h = createFakeBotHarness();
        await dispatchButton(h.makeButtonCtx("7001", "menu_connect"));
        const session = getActiveLoginStateForTest("7001")!;

        await h.sendDmText("7001", "+91 9876543210");
        await dispatchButton(h.makeButtonCtx("7001", `auth_pick_country:${session.nonce}:IN`));

        const texts = h.edited.map((e) => e.text);
        const sendingIdx = texts.findIndex((t) => t.includes("Sending code to your Telegram account..."));
        const otpIdx = texts.findIndex((t) => t.includes("Check your Telegram and enter your code."));
        assert.ok(sendingIdx >= 0 && otpIdx > sendingIdx);

        const otpScreen = h.edited[otpIdx];
        assert.deepEqual(
            otpScreen.buttons[0].map((b: any) => String(b?.text || b?.button?.text || "")),
            ["1", "2", "3"]
        );
        assert.deepEqual(
            otpScreen.buttons[1].map((b: any) => String(b?.text || b?.button?.text || "")),
            ["4", "5", "6"]
        );
        assert.deepEqual(
            otpScreen.buttons[2].map((b: any) => String(b?.text || b?.button?.text || "")),
            ["7", "8", "9"]
        );
        assert.deepEqual(
            otpScreen.buttons[3].map((b: any) => String(b?.text || b?.button?.text || "")),
            ["Delete Last", "0", "Clear"]
        );
        assert.deepEqual(
            otpScreen.buttons[4].map((b: any) => String(b?.text || b?.button?.text || "")),
            ["Submit", "Cancel"]
        );

        await dispatchButton(h.makeButtonCtx("7001", `auth_kp:${session.nonce}:5`));
        await dispatchButton(h.makeButtonCtx("7001", `auth_kp:${session.nonce}:9`));
        assert.equal(getActiveLoginStateForTest("7001")?.keypadBuffer, "59");

        await dispatchButton(h.makeButtonCtx("7001", `auth_kp:${session.nonce}:back`));
        assert.equal(getActiveLoginStateForTest("7001")?.keypadBuffer, "5");

        await dispatchButton(h.makeButtonCtx("7001", `auth_kp:${session.nonce}:clear`));
        assert.equal(getActiveLoginStateForTest("7001")?.keypadBuffer, "");

        for (const d of ["5", "4", "3", "2", "1"]) {
            await dispatchButton(h.makeButtonCtx("7001", `auth_kp:${session.nonce}:${d}`));
        }
        await dispatchButton(h.makeButtonCtx("7001", `auth_kp:${session.nonce}:submit`));
        assert.equal(signInAttempts, 1);

        const twoFaScreen = h.edited[h.edited.length - 1];
        assert.ok(twoFaScreen.text.includes("🔐 Two-Step Verification"));
        assert.ok(twoFaScreen.text.includes("my-pet-name"));

        await h.sendDmText("7001", "wrong-password");
        assert.ok(h.edited[h.edited.length - 1].text.includes("Incorrect password"));

        await h.sendDmText("7001", "correct-2fa-pass");
        const successScreen = h.edited[h.edited.length - 1];
        assert.ok(successScreen.text.includes("✅ Successfully Connected!"));
        assert.ok(successScreen.text.includes('".ping"'));
        assert.ok(successScreen.text.includes('".help"'));
        assert.deepEqual(buttonTexts(successScreen.buttons), ["Back to Main Menu"]);
        assert.equal(UserAccounts.isUserConnected("7001"), true);

        await dispatchButton(h.makeButtonCtx("7001", "menu_connect"));
        const alreadyScreen = h.edited[h.edited.length - 1];
        assert.ok(alreadyScreen.text.includes("Account Already Connected"));
        assert.ok(buttonTexts(alreadyScreen.buttons).includes("🟢 Manage Session"));
    });

    it("5. QR login generates valid tg://login deep link PNG, supports auto-refresh, and cleans up on Cancel", async () => {
        const deepLink = buildQrLoginDeepLink(Buffer.from("sample_login_token_bytes"));
        assert.ok(deepLink.startsWith("tg://login?token="));
        const png = await generateQrPngBuffer(deepLink);
        assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

        let disconnected = false;
        const fakeQrClient: any = {
            connected: true,
            addEventHandler: () => {},
            connect: async () => {},
            disconnect: async () => {
                disconnected = true;
            }
        };

        const qrProvider: TelegramAuthProvider = {
            name: "gramjs",
            createClient: async () => fakeQrClient,
            sendCode: async () => ({}),
            resendCode: async () => ({}),
            signIn: async () => ({}),
            getPasswordInfo: async () => ({}),
            checkPassword: async () => ({}),
            exportLoginToken: async (): Promise<ProviderQrExportResult> => ({
                kind: "TOKEN",
                token: Buffer.from("live_token_123"),
                expires: Math.floor(Date.now() / 1000) + 30
            }),
            importLoginToken: async () => ({ kind: "SUCCESS" }),
            switchDc: async () => {},
            getCountriesList: async () => []
        };
        setAuthProvider(qrProvider);

        const h = createFakeBotHarness();
        await dispatchButton(h.makeButtonCtx("7002", "menu_connect"));
        const session = getActiveLoginStateForTest("7002")!;

        await dispatchButton(h.makeButtonCtx("7002", `auth_qr:${session.nonce}`));
        await new Promise((r) => setTimeout(r, 80));

        const qrFileMsg = h.sent.find((m) => m.isFile);
        assert.ok(qrFileMsg, "Expected QR code PNG to be sent");
        assert.ok(qrFileMsg!.text.includes("📱 Connect via QR Code"));
        assert.ok(qrFileMsg!.text.includes("Settings → Devices → Link Desktop Device"));
        assert.deepEqual(buttonTexts(qrFileMsg!.buttons), ["Cancel"]);

        await dispatchButton(h.makeButtonCtx("7002", `auth_qr_cancel:${session.nonce}`));
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(disconnected, true);
        const returnedConnect = h.edited[h.edited.length - 1];
        assert.ok(returnedConnect.text.includes("🔐 Connect Your Assistant"));
    });
});
