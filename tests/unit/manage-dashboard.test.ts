import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.API_ID = process.env.API_ID || "123456";
process.env.API_HASH = process.env.API_HASH || "test_api_hash_value";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:test_bot_token_value";
process.env.ENCRYPTION_KEY =
    process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.MONGO_PRIMARY_URI = process.env.MONGO_PRIMARY_URI || "mongodb://localhost:27017/samosa_test";

import { Api } from "telegram";
import { encryptField } from "../../src/security/encrypt";
import {
    buildManageSessionDashboard,
    renderQuotedBlocks
} from "../../src/features/login/dashboard-view";
import {
    clearManageDashboardStateForTest,
    getActiveDashboardNonceForTest
} from "../../src/features/login/manage";
import { SessionHealthCalculator } from "../../src/features/login/session-health";
import {
    formatLatencyDisplay,
    SessionLatencyMonitor
} from "../../src/features/login/session-latency";
import { formatLastConnectTimestamp } from "../../src/features/login/session-timestamp";
import { registerAllFeatures } from "../../src/features/register";
import { ButtonRouter } from "../../src/telegram/router/buttons";
import { UserAccounts } from "../../src/telegram/user/accounts";
import { MongoStore } from "../../src/data/mongo/client";

registerAllFeatures();

describe("Samosa Manage Session Dashboard Redesign — Comprehensive Suite", () => {
    beforeEach(() => {
        clearManageDashboardStateForTest();
        SessionLatencyMonitor.resetAllForTests();
    });

    it("1. Formats Last Connect timestamps in DD/MM/YYYY, HH:mm AM/PM using configured timezone and handles missing dates", () => {
        // 2026-12-05T11:41:00.000Z === 05/12/2026, 05:11 PM in Asia/Kolkata (UTC+5:30)
        const sampleUtc = new Date("2026-12-05T11:41:00.000Z");
        const formattedIst = formatLastConnectTimestamp(sampleUtc, "Asia/Kolkata");
        assert.equal(formattedIst, "05/12/2026, 05:11 PM");

        // Missing or invalid date returns "Not Available" (never current system time)
        assert.equal(formatLastConnectTimestamp(undefined), "Not Available");
        assert.equal(formatLastConnectTimestamp(null), "Not Available");
        assert.equal(formatLastConnectTimestamp(new Date("invalid")), "Not Available");
    });

    it("2. Renders exact Manage Session dashboard layout, {q}...{/q} blockquotes, and 2-row button structure", () => {
        const view = buildManageSessionDashboard({
            firstName: "Shivang",
            lastConnectDisplay: "05/12/2026, 05:11 PM",
            health: {
                grade: "Great",
                emoji: "💚",
                label: "Health: Great",
                reasons: ["ALL_METRICS_OPTIMAL"]
            },
            latencyDisplay: "45 ms",
            nonce: "deadbeef1234"
        });

        // Raw template preserves {q}...{/q} syntax
        assert.ok(view.rawTemplate.includes("ㅤㅤㅤㅤㅤㅤㅤㅤㅤDASHBOARD"));
        assert.ok(view.rawTemplate.includes("━━━━━━━━━━━━━━━━━━━━━"));
        assert.ok(view.rawTemplate.includes("• 👤 User: Shivang"));
        assert.ok(view.rawTemplate.includes("• {q}🕒 Last Connect: 05/12/2026, 05:11 PM{/q}"));
        assert.ok(view.rawTemplate.includes("• 💚 Health: Great"));
        assert.ok(view.rawTemplate.includes("• {q}🏓 Latency: 45 ms{/q}"));
        assert.ok(view.rawTemplate.includes("{q}⚙️ Options below:{/q}"));

        // Rendered Telegram message converts {q}...{/q} into 3 MessageEntityBlockquote entities
        assert.equal(view.entities.length, 3);
        assert.ok(view.entities.every((e) => e instanceof Api.MessageEntityBlockquote));
        assert.ok(!view.text.includes("{q}"));
        assert.ok(!view.text.includes("{/q}"));

        // Outdated fields must NOT appear
        assert.ok(!view.text.includes("Operator:"));
        assert.ok(!view.text.includes("User ID:"));
        assert.ok(!view.text.includes("Connected & Active"));
        assert.ok(!view.text.includes("Security Envelope"));
        assert.ok(!view.text.includes("Choose an operation below"));

        // Exact 2-row button layout with exact names "Restart", "Disconnect", and "Back"
        assert.equal(view.buttons.length, 2);
        assert.equal(view.buttons[0].length, 2);
        assert.equal(view.buttons[1].length, 1);
        assert.equal(view.buttons[0][0].text, "🔄 Restart");
        assert.equal(view.buttons[0][1].text, "🔌 Disconnect");
        assert.equal(view.buttons[1][0].text, "⬅️ Back");
        assert.ok(!view.buttons[0][0].text.includes("Session"));
        assert.ok(!view.buttons[0][1].text.includes("Session"));
    });

    it("3. Calculates Great, Good, and Bad session health from rolling metrics without overreacting to a single ping spike", () => {
        const calc = new SessionHealthCalculator({
            latencyWarnMs: 300,
            latencyCritMs: 1000,
            eluWarnRatio: 0.7,
            eluCritRatio: 0.9
        });

        const baseResources = {
            rssMb: 120,
            heapUsedMb: 50,
            heapTotalMb: 100,
            eventLoopUtilization: 0.15,
            activeBackground: 0,
            queuedBackground: 0,
            maxConcurrency: 2,
            underPressure: false,
            pressureReasons: []
        };

        const now = 1_700_000_000_000;
        calc.recordConnectionSuccess("u_health", now);
        SessionLatencyMonitor.recordSample("u_health", 42, now);

        // Optimal metrics -> Great
        const great = calc.evaluate("u_health", {
            isConnected: true,
            resourceMetrics: baseResources,
            nowMs: now
        });
        assert.equal(great.grade, "Great");
        assert.equal(great.label, "Health: Great");

        // Single high ping spike (1500 ms after 42 ms) -> Good, NOT Bad
        SessionLatencyMonitor.recordSample("u_health", 1500, now + 1000);
        const singleSpike = calc.evaluate("u_health", {
            isConnected: true,
            resourceMetrics: baseResources,
            nowMs: now + 1000
        });
        assert.equal(singleSpike.grade, "Good");
        assert.equal(singleSpike.label, "Health: Good");

        // Sustained critical latency across consecutive samples -> Bad
        SessionLatencyMonitor.recordSample("u_health", 1600, now + 2000);
        const sustainedBad = calc.evaluate("u_health", {
            isConnected: true,
            resourceMetrics: baseResources,
            nowMs: now + 2000
        });
        assert.equal(sustainedBad.grade, "Bad");
        assert.equal(sustainedBad.label, "Health: Bad");
        assert.ok(Boolean(sustainedBad.diagnosticHint));

        // Disconnected session immediately overrides performance metrics -> Bad
        SessionLatencyMonitor.recordSample("u_health", 30, now + 3000);
        SessionLatencyMonitor.recordSample("u_health", 30, now + 4000);
        const disconnectedBad = calc.evaluate("u_health", {
            isConnected: false,
            resourceMetrics: baseResources,
            nowMs: now + 4000
        });
        assert.equal(disconnectedBad.grade, "Bad");
    });

    it("4. Measures real round-trip latency with caching and returns N/A when unavailable", async () => {
        // Unavailable / disconnected returns null -> "N/A" (never "0 ms")
        const unavail = await SessionLatencyMonitor.getOrMeasureLatency("unconnected_user");
        assert.equal(unavail, null);
        assert.equal(formatLatencyDisplay(unavail), "N/A");

        let pingCalls = 0;
        const fakeClient: any = {
            connected: true,
            invoke: async (req: any) => {
                if (req instanceof Api.Ping) {
                    pingCalls += 1;
                    await new Promise((r) => setTimeout(r, 8));
                    return { pingId: req.pingId };
                }
                return {};
            }
        };

        const origGetClient = UserAccounts.getClient.bind(UserAccounts);
        (UserAccounts as any).getClient = (uid: string) =>
            uid === "ping_user" ? fakeClient : origGetClient(uid);

        try {
            const first = await SessionLatencyMonitor.getOrMeasureLatency("ping_user");
            assert.ok(first !== null && first.pingMs >= 1);
            assert.equal(pingCalls, 1);

            // Second call within TTL uses cache without making another Telegram network call
            const second = await SessionLatencyMonitor.getOrMeasureLatency("ping_user");
            assert.equal(second?.pingMs, first?.pingMs);
            assert.equal(pingCalls, 1);
        } finally {
            (UserAccounts as any).getClient = origGetClient;
        }
    });

    it("5. End-to-end Manage Session callbacks: preserves Last Connect on view/disconnect/failed restart, updates on successful restart, and Back returns to main menu", async () => {
        const userId = "777001";
        const initialConnect = new Date("2026-12-05T09:00:00.000Z");
        let storedDoc: any = {
            userId,
            sessionString: encryptField("1BVtsOHoBu_saved_session"),
            firstName: "Aarav",
            status: "CONNECTED",
            lastConnectedAt: initialConnect
        };

        const origMongoDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(MongoStore), "collections");
        Object.defineProperty(MongoStore, "collections", {
            configurable: true,
            get: () => ({
                vault: {
                    db: {
                        collection: () => ({
                            findOne: async () => ({ ...storedDoc }),
                            updateOne: async (_f: any, u: any) => {
                                storedDoc = { ...storedDoc, ...u.$set };
                                return {};
                            }
                        })
                    }
                }
            })
        });

        let connectedState = true;
        let activeClientCount = 1;
        let nextRestartSucceeds = true;
        let currentConnectedAt: Date | undefined = initialConnect;

        const origIsConnected = UserAccounts.isUserConnected.bind(UserAccounts);
        const origGetIdentity = UserAccounts.getIdentity.bind(UserAccounts);
        const origGetClient = UserAccounts.getClient.bind(UserAccounts);
        const origStartSession = UserAccounts.startSession.bind(UserAccounts);
        const origStopSession = UserAccounts.stopSession.bind(UserAccounts);

        (UserAccounts as any).isUserConnected = (uid: string) =>
            uid === userId ? connectedState : origIsConnected(uid);
        (UserAccounts as any).getIdentity = (uid: string) =>
            uid === userId && connectedState
                ? { userId, firstName: "Aarav", role: "USER", connectedAt: currentConnectedAt }
                : origGetIdentity(uid);
        (UserAccounts as any).getClient = (uid: string) =>
            uid === userId && connectedState
                ? {
                      connected: true,
                      invoke: async () => {
                          await new Promise((r) => setTimeout(r, 5));
                          return {};
                      }
                  }
                : origGetClient(uid);
        (UserAccounts as any).startSession = async (rec: any) => {
            if (rec.userId !== userId) return origStartSession(rec);
            if (!nextRestartSucceeds) {
                return false;
            }
            // Ensures old client is replaced without creating duplicate active clients
            activeClientCount = 1;
            connectedState = true;
            currentConnectedAt = new Date("2026-12-05T11:41:00.000Z");
            storedDoc.lastConnectedAt = currentConnectedAt;
            storedDoc.status = "CONNECTED";
            return true;
        };
        (UserAccounts as any).stopSession = async (uid: string) => {
            if (uid === userId) {
                connectedState = false;
                activeClientCount = 0;
                currentConnectedAt = undefined;
                return;
            }
            return origStopSession(uid);
        };

        try {
            let lastEdit: any = null;
            const makeEvent = (data: string) => ({
                data: Buffer.from(data),
                senderId: userId,
                messageId: 50,
                isPrivate: true,
                peerId: { className: "PeerUser", userId },
                getSender: async () => ({ id: userId, firstName: "Aarav", username: "aarav" }),
                answer: async () => {},
                edit: async (opts: any) => {
                    lastEdit = opts;
                }
            });

            // 1. Open Manage Session -> displays initial Last Connect without mutating it
            await ButtonRouter.route(makeEvent("menu_manage"), {} as any, "SamosaBot");
            assert.ok(lastEdit?.text.includes("DASHBOARD"));
            assert.ok(lastEdit?.text.includes("• 👤 User: Aarav"));
            assert.ok(lastEdit?.text.includes("05/12/2026, 02:30 PM"));
            assert.equal(storedDoc.lastConnectedAt.getTime(), initialConnect.getTime());

            const nonce1 = getActiveDashboardNonceForTest(userId)!;
            assert.ok(nonce1);

            // Stale nonce is rejected
            let staleAlert = "";
            await ButtonRouter.route(
                {
                    ...makeEvent("session_restart:stale_nonce_000"),
                    answer: async (a: any) => {
                        staleAlert = a?.message || "";
                    }
                },
                {} as any,
                "SamosaBot"
            );
            assert.ok(staleAlert.includes("expired"));

            // 2. Restart succeeds -> updates Last Connect, keeps single client, refreshes health & latency
            await ButtonRouter.route(makeEvent(`session_restart:${nonce1}`), {} as any, "SamosaBot");
            assert.equal(activeClientCount, 1);
            assert.ok(lastEdit?.text.includes("05/12/2026, 05:11 PM"));
            assert.ok(lastEdit?.text.includes("Health: Great"));

            // 3. Failed restart does NOT overwrite Last Connect
            const nonce2 = getActiveDashboardNonceForTest(userId)!;
            nextRestartSucceeds = false;
            await ButtonRouter.route(makeEvent(`session_restart:${nonce2}`), {} as any, "SamosaBot");
            assert.equal(storedDoc.lastConnectedAt.toISOString(), "2026-12-05T11:41:00.000Z");

            // 4. Disconnect stops client, preserves Last Connect, sets Health: Bad and Latency: N/A
            const nonce3 = getActiveDashboardNonceForTest(userId)!;
            await ButtonRouter.route(makeEvent(`session_terminate:${nonce3}`), {} as any, "SamosaBot");
            assert.equal(connectedState, false);
            assert.equal(activeClientCount, 0);
            assert.ok(lastEdit?.text.includes("Health: Bad"));
            assert.ok(lastEdit?.text.includes("Latency: N/A"));
            assert.ok(lastEdit?.text.includes("05/12/2026, 05:11 PM"));
            assert.ok(Boolean(storedDoc.sessionString)); // Encrypted session preserved

            // 5. Back returns to main Samosa menu without altering state
            await ButtonRouter.route(makeEvent("menu_home"), {} as any, "SamosaBot");
            assert.ok(lastEdit?.text.includes("𝐒𝐀𝐌𝐎𝐒𝐀 𝐀𝐒𝐒𝐈𝐒𝐓𝐀𝐍𝐓"));
            assert.ok(lastEdit?.buttons.some((row: any[]) => row.some((b: any) => b.text === "⚡ Connect")));
        } finally {
            (UserAccounts as any).isUserConnected = origIsConnected;
            (UserAccounts as any).getIdentity = origGetIdentity;
            (UserAccounts as any).getClient = origGetClient;
            (UserAccounts as any).startSession = origStartSession;
            (UserAccounts as any).stopSession = origStopSession;
            if (origMongoDesc) {
                Object.defineProperty(MongoStore, "collections", origMongoDesc);
            }
        }
    });
});
