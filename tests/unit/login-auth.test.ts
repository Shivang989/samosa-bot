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

import { redisFlow } from "../../src/data/redis/flow";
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
import {
    dropInMemoryLoginStateForTest,
    terminateLoginSession
} from "../../src/features/login/state";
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
    const edited: Array<{ userId: string; text: string; buttons: any[][] }> = [];
    const sent: Array<{ userId: string; text: string; buttons?: any[][]; isFile?: boolean }> = [];
    let nextId = 500;

    const bot: any = {
        editMessage: async (peer: any, opts: any) => {
            const uid = String(peer);
            edited.push({ userId: uid, text: String(opts.text || ""), buttons: opts.buttons || [] });
            return { id: opts.message || nextId++ };
        },
        sendMessage: async (peer: any, opts: any) => {
            const uid = String(peer);
            const id = nextId++;
            sent.push({ userId: uid, text: String(opts.message || ""), buttons: opts.buttons || [] });
            return { id };
        },
        sendFile: async (peer: any, opts: any) => {
            const uid = String(peer);
            const id = nextId++;
            sent.push({ userId: uid, text: String(opts.caption || ""), buttons: opts.buttons || [], isFile: true });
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
            getInputChat: async () => userId,
            edit: async (opts: any) => {
                edited.push({
                    userId,
                    text: String(opts.text || opts.message || ""),
                    buttons: opts.buttons || []
                });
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

    const userEdits = (userId: string) => edited.filter((e) => e.userId === userId);

    return { bot, edited, sent, makeButtonCtx, sendDmText, userEdits };
}

function makeFakeUserClient(userId: string) {
    return {
        connected: true,
        addEventHandler: () => {},
        session: { save: () => `1BVtsOHwBu9_session_${userId}` },
        connect: async () => {},
        disconnect: async () => {},
        isUserAuthorized: async () => true,
        getMe: async () => ({ id: userId, firstName: `User${userId}`, username: `u${userId}` }),
        invoke: async () => ({})
    } as any;
}

describe("Samosa Connect & Country Selection — End-to-End Verification Suite", () => {
    beforeEach(() => {
        resetLocalRateLimitsForTest();
        loginRateLimiter.setConfig({
            minRequestIntervalSeconds: 0,
            maxRequestsPerWindow: 50,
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

    it("1-3. Handles +, 00, missing country code, invalid input, and validates every supported country in catalog", () => {
        const allCountries = getAllCountries();
        assert.ok(allCountries.length >= 240);

        for (const country of allCountries) {
            assert.ok(country.iso.length === 2);
            assert.ok(/^\d+$/.test(country.callingCode));
            assert.ok(country.flag.length > 0);
        }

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

        const appliedUs = normalizeInternationalPhone("6502530000", "US");
        assert.equal(appliedUs.status, "VALID");
        assert.equal(appliedUs.e164, "+16502530000");

        const appliedCm = normalizeInternationalPhone("670000001", "CM");
        assert.equal(appliedCm.status, "VALID");
        assert.equal(appliedCm.e164, "+237670000001");

        const bad = normalizeInternationalPhone("not-a-number");
        assert.equal(bad.status, "INVALID");
    });

    it("4-8. Country selection triggers real sendCode, prevents duplicate rapid clicks, and handles network & flood errors", async () => {
        let sendCodeCalls = 0;
        let mode: "SUCCESS" | "NETWORK_ERROR" | "FLOOD" = "NETWORK_ERROR";

        const fakeClient = makeFakeUserClient("7001");
        UserAccounts.setClientFactoryForTests(() => fakeClient);

        const provider: TelegramAuthProvider = {
            name: "gramjs",
            createClient: async () => fakeClient,
            sendCode: async (_c, params) => {
                sendCodeCalls += 1;
                await new Promise((r) => setTimeout(r, 30));
                if (mode === "NETWORK_ERROR") {
                    throw new Error("ETIMEDOUT: Connection to Telegram timed out.");
                }
                if (mode === "FLOOD") {
                    throw Object.assign(new Error("FLOOD_WAIT_120"), { errorMessage: "FLOOD_WAIT_120" });
                }
                assert.equal(params.phoneNumber, "+919876543210");
                return {
                    phoneCodeHash: "hash_live_1",
                    type: new Api.auth.SentCodeTypeApp({ length: 5 }),
                    timeout: 60
                };
            },
            resendCode: async () => ({}),
            signIn: async () => ({}),
            getPasswordInfo: async () => ({}),
            checkPassword: async () => ({}),
            exportLoginToken: async (): Promise<ProviderQrExportResult> => ({ kind: "SUCCESS" }),
            importLoginToken: async () => ({ kind: "SUCCESS" }),
            switchDc: async () => {},
            getCountriesList: async () => []
        };
        setAuthProvider(provider);

        const h = createFakeBotHarness();
        await dispatchButton(h.makeButtonCtx("7001", "menu_connect"));
        const session = getActiveLoginStateForTest("7001")!;
        assert.equal(session.state, "WAITING_FOR_PHONE");

        // Submit national number without country code -> moves to COUNTRY_SELECTION
        await h.sendDmText("7001", "9876543210");
        assert.equal(getActiveLoginStateForTest("7001")?.state, "COUNTRY_SELECTION");

        // Rapid double click on India (+91) while NETWORK_ERROR -> sends only once and shows Retry option
        await Promise.all([
            dispatchButton(h.makeButtonCtx("7001", `auth_pick_country:${session.nonce}:IN`)),
            dispatchButton(h.makeButtonCtx("7001", `auth_pick_country:${session.nonce}:IN`))
        ]);
        assert.equal(sendCodeCalls, 1);
        const netErrScreen = h.userEdits("7001").at(-1)!;
        assert.ok(netErrScreen.text.includes("Unable to Reach Telegram"));
        assert.ok(buttonTexts(netErrScreen.buttons).some((t) => t.includes("Retry")));

        // Tap Retry with mode = SUCCESS -> shows sending message then transitions to WAITING_FOR_CODE
        mode = "SUCCESS";
        await dispatchButton(h.makeButtonCtx("7001", `auth_retry_send:${session.nonce}`));
        assert.equal(sendCodeCalls, 2);
        assert.equal(getActiveLoginStateForTest("7001")?.state, "WAITING_FOR_CODE");

        const texts = h.userEdits("7001").map((e) => e.text);
        const sendingIdx = texts.findIndex((t) => t.includes("Sending login code to your Telegram account..."));
        const codeScreenIdx = texts.findIndex((t) => t.includes("🔐 Enter Telegram Login Code"));
        assert.ok(sendingIdx >= 0 && codeScreenIdx > sendingIdx);

        const codeScreen = h.userEdits("7001")[codeScreenIdx];
        assert.deepEqual(
            codeScreen.buttons[3].map((b: any) => String(b?.text || b?.button?.text || "")),
            ["Backspace", "0", "Clear"]
        );
        assert.deepEqual(
            codeScreen.buttons[4].map((b: any) => String(b?.text || b?.button?.text || "")),
            ["Submit", "Cancel"]
        );

        // Test Flood-limit handling on a new attempt
        await terminateLoginSession("7001", "CANCELLED");
        mode = "FLOOD";
        await dispatchButton(h.makeButtonCtx("7001", "menu_connect"));
        const sFlood = getActiveLoginStateForTest("7001")!;
        await h.sendDmText("7001", "+919876543210");
        await dispatchButton(h.makeButtonCtx("7001", `auth_pick_country:${sFlood.nonce}:IN`));
        const floodScreen = h.userEdits("7001").at(-1)!;
        assert.ok(floodScreen.text.includes("LOGIN TEMPORARILY PAUSED"));
        assert.equal(getActiveLoginStateForTest("7001"), undefined);
    });

    it("9-11. Cancel during in-flight sendCode aborts cleanly, expired state restarts flow, and two users stay isolated", async () => {
        let resolveUser1Send!: () => void;
        const user1Gate = new Promise<void>((r) => {
            resolveUser1Send = r;
        });

        const provider: TelegramAuthProvider = {
            name: "gramjs",
            createClient: async () => makeFakeUserClient("multi"),
            sendCode: async (_c, params) => {
                if (params.phoneNumber === "+919876543210") {
                    await user1Gate;
                }
                return {
                    phoneCodeHash: `hash_${params.phoneNumber}`,
                    type: new Api.auth.SentCodeTypeApp({ length: 5 }),
                    timeout: 60
                };
            },
            resendCode: async () => ({}),
            signIn: async () => ({}),
            getPasswordInfo: async () => ({}),
            checkPassword: async () => ({}),
            exportLoginToken: async (): Promise<ProviderQrExportResult> => ({ kind: "SUCCESS" }),
            importLoginToken: async () => ({ kind: "SUCCESS" }),
            switchDc: async () => {},
            getCountriesList: async () => []
        };
        setAuthProvider(provider);

        const h = createFakeBotHarness();

        // Start User 7001 and User 7002 simultaneously
        await dispatchButton(h.makeButtonCtx("7001", "menu_connect"));
        await dispatchButton(h.makeButtonCtx("7002", "menu_connect"));

        const s1 = getActiveLoginStateForTest("7001")!;
        const s2 = getActiveLoginStateForTest("7002")!;
        assert.notEqual(s1.nonce, s2.nonce);

        await h.sendDmText("7001", "9876543210");
        await h.sendDmText("7002", "6502530000");

        // Trigger User 7001 country selection (in-flight) and User 7002 country selection (completes immediately)
        const p1 = dispatchButton(h.makeButtonCtx("7001", `auth_pick_country:${s1.nonce}:IN`));
        await new Promise((r) => setTimeout(r, 20));
        await dispatchButton(h.makeButtonCtx("7002", `auth_pick_country:${s2.nonce}:US`));

        assert.equal(getActiveLoginStateForTest("7002")?.state, "WAITING_FOR_CODE");
        assert.equal(getActiveLoginStateForTest("7002")?.e164Phone, "+16502530000");

        // User 7001 taps Cancel while sendCode is still in-flight
        await dispatchButton(h.makeButtonCtx("7001", "auth_cancel"));
        assert.equal(getActiveLoginStateForTest("7001"), undefined);

        // Now resolve User 7001's delayed sendCode -> must NOT overwrite dashboard with OTP screen
        resolveUser1Send();
        await p1;
        const u1Last = h.userEdits("7001").at(-1)!;
        assert.ok(u1Last.text.includes("𝐒𝐀𝐌𝐎𝐒𝐀 𝐀𝐒𝐒𝐈𝐒𝐓𝐀𝐍𝐓"));
        assert.equal(getActiveLoginStateForTest("7001"), undefined);

        // Stale/expired callback restarts Connect flow cleanly instead of hanging
        await dispatchButton(h.makeButtonCtx("7003", "auth_pick_country:expired_nonce_999:IN"));
        const restarted = getActiveLoginStateForTest("7003");
        assert.equal(restarted?.state, "WAITING_FOR_PHONE");
        assert.ok(h.userEdits("7003").at(-1)!.text.includes("🔐 Connect Your Assistant"));
    });

    it("12-15. Supports direct connection without 2FA, connection with 2FA, QR login, and recovery across app restart", async () => {
        let activeConnectUid = "7001";
        UserAccounts.setClientFactoryForTests((sessionStr) => {
            const uid = sessionStr.includes("7002") ? "7002" : "7001";
            return makeFakeUserClient(uid);
        });

        const provider: TelegramAuthProvider = {
            name: "gramjs",
            createClient: async () => makeFakeUserClient(activeConnectUid),
            sendCode: async () => ({
                phoneCodeHash: "hash_ok",
                type: new Api.auth.SentCodeTypeApp({ length: 5 }),
                timeout: 60
            }),
            resendCode: async () => ({}),
            signIn: async (_c, params) => {
                if (params.phoneCode === "22222") {
                    throw Object.assign(new Error("SESSION_PASSWORD_NEEDED"), {
                        errorMessage: "SESSION_PASSWORD_NEEDED"
                    });
                }
                return {};
            },
            getPasswordInfo: async () => ({ hint: "blue-sky" }),
            checkPassword: async (_c, _i, pwd) => {
                assert.equal(pwd, "secret2fa");
                return {};
            },
            exportLoginToken: async (): Promise<ProviderQrExportResult> => ({
                kind: "TOKEN",
                token: Buffer.from("qr_tok_test"),
                expires: Math.floor(Date.now() / 1000) + 30
            }),
            importLoginToken: async () => ({ kind: "SUCCESS" }),
            switchDc: async () => {},
            getCountriesList: async () => []
        };
        setAuthProvider(provider);

        const h = createFakeBotHarness();

        // Case 14: Account WITHOUT 2FA -> WAITING_FOR_CODE -> CONNECTED directly
        await dispatchButton(h.makeButtonCtx("7001", "menu_connect"));
        const sNo2Fa = getActiveLoginStateForTest("7001")!;
        await h.sendDmText("7001", "9876543210");
        await dispatchButton(h.makeButtonCtx("7001", `auth_pick_country:${sNo2Fa.nonce}:IN`));
        for (const d of ["1", "2", "3", "4", "5"]) {
            await dispatchButton(h.makeButtonCtx("7001", `auth_kp:${sNo2Fa.nonce}:${d}`));
        }
        await dispatchButton(h.makeButtonCtx("7001", `auth_kp:${sNo2Fa.nonce}:submit`));
        assert.equal(UserAccounts.isUserConnected("7001"), true);
        assert.ok(h.userEdits("7001").at(-1)!.text.includes("✅ Successfully Connected!"));

        // Case 13: Account WITH 2FA -> WAITING_FOR_2FA -> CONNECTED
        activeConnectUid = "7002";
        await dispatchButton(h.makeButtonCtx("7002", "menu_connect"));
        const s2Fa = getActiveLoginStateForTest("7002")!;
        await h.sendDmText("7002", "+1 650 253 0000");
        await dispatchButton(h.makeButtonCtx("7002", `auth_pick_country:${s2Fa.nonce}:US`));
        for (const d of ["2", "2", "2", "2", "2"]) {
            await dispatchButton(h.makeButtonCtx("7002", `auth_kp:${s2Fa.nonce}:${d}`));
        }
        await dispatchButton(h.makeButtonCtx("7002", `auth_kp:${s2Fa.nonce}:submit`));
        assert.equal(getActiveLoginStateForTest("7002")?.state, "WAITING_FOR_2FA");
        await h.sendDmText("7002", "secret2fa");
        assert.equal(UserAccounts.isUserConnected("7002"), true);
        assert.ok(h.userEdits("7002").at(-1)!.text.includes("✅ Successfully Connected!"));

        // Case 15: Simulated application restart during COUNTRY_SELECTION using Redis flow persistence
        const redisStore = new Map<string, any>();
        const origGet = redisFlow.getFlowState.bind(redisFlow);
        const origSet = redisFlow.setFlowState.bind(redisFlow);
        const origClear = redisFlow.clearFlowState.bind(redisFlow);
        (redisFlow as any).getFlowState = async (k: string) => redisStore.get(k) ?? null;
        (redisFlow as any).setFlowState = async (k: string, v: any) => {
            redisStore.set(k, v);
            return true;
        };
        (redisFlow as any).clearFlowState = async (k: string) => {
            redisStore.delete(k);
        };

        try {
            await dispatchButton(h.makeButtonCtx("7003", "menu_connect"));
            const sRestart = getActiveLoginStateForTest("7003")!;
            await h.sendDmText("7003", "9876543210");
            assert.equal(getActiveLoginStateForTest("7003")?.state, "COUNTRY_SELECTION");

            // Drop in-memory state to simulate process restart
            dropInMemoryLoginStateForTest("7003");
            assert.equal(getActiveLoginStateForTest("7003"), undefined);

            // User clicks India button after restart -> restores state from Redis and sends OTP!
            await dispatchButton(h.makeButtonCtx("7003", `auth_pick_country:${sRestart.nonce}:IN`));
            assert.equal(getActiveLoginStateForTest("7003")?.state, "WAITING_FOR_CODE");
            assert.equal(getActiveLoginStateForTest("7003")?.e164Phone, "+919876543210");
        } finally {
            (redisFlow as any).getFlowState = origGet;
            (redisFlow as any).setFlowState = origSet;
            (redisFlow as any).clearFlowState = origClear;
        }

        // QR deep-link & PNG sanity check
        const deepLink = buildQrLoginDeepLink(Buffer.from("qr_tok_test"));
        assert.ok(deepLink.startsWith("tg://login?token="));
        const png = await generateQrPngBuffer(deepLink);
        assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    });
});
