import crypto from "crypto";
import { Button } from "telegram/tl/custom/button";
import { ButtonRouter } from "../../telegram/router/buttons";
import { UserAccounts } from "../../telegram/user/accounts";
import { buildMainDashboard, editMenuMessage, isUserSessionConnected } from "../menus/screens";
import { buildManageSessionDashboard } from "./dashboard-view";
import { clearLoginState } from "./flow";
import { SessionHealthMonitor } from "./session-health";
import { formatLatencyDisplay, SessionLatencyMonitor } from "./session-latency";
import {
    formatLastConnectTimestamp,
    getActualLastConnectedAt,
    getStoredSessionRecord,
    markSessionDisconnectedPreservingTimestamp
} from "./session-timestamp";

interface ActiveDashboardToken {
    userId: string;
    nonce: string;
    createdAt: number;
}

const DASHBOARD_NONCE_TTL_MS = 15 * 60 * 1000;
const activeDashboardTokens = new Map<string, ActiveDashboardToken>();
const inFlightSessionOps = new Set<string>();

function issueDashboardNonce(userId: string): string {
    const cleanId = String(userId || "").trim();
    const nonce = crypto.randomBytes(6).toString("hex");
    activeDashboardTokens.set(cleanId, {
        userId: cleanId,
        nonce,
        createdAt: Date.now()
    });
    return nonce;
}

function validateDashboardNonce(userId: string, providedNonce: string | undefined): boolean {
    const cleanId = String(userId || "").trim();
    const entry = activeDashboardTokens.get(cleanId);
    if (!entry || entry.userId !== cleanId) return false;
    if (Date.now() - entry.createdAt > DASHBOARD_NONCE_TTL_MS) {
        activeDashboardTokens.delete(cleanId);
        return false;
    }
    return Boolean(providedNonce && entry.nonce === providedNonce);
}

export function getActiveDashboardNonceForTest(userId: string): string | undefined {
    return activeDashboardTokens.get(String(userId || "").trim())?.nonce;
}

export function clearManageDashboardStateForTest(): void {
    activeDashboardTokens.clear();
    inFlightSessionOps.clear();
}

async function renderAndSendManageDashboard(params: {
    event: any;
    bot: any;
    userId: string;
    firstName: string;
    statusBanner?: string;
    forceFreshLatency?: boolean;
}): Promise<void> {
    const { event, bot, userId, firstName, statusBanner, forceFreshLatency } = params;
    const identity = UserAccounts.getIdentity(userId);
    const resolvedFirstName = identity?.firstName || firstName || "User";

    const [lastConnectedAt, latencyMeasurement] = await Promise.all([
        getActualLastConnectedAt(userId),
        SessionLatencyMonitor.getOrMeasureLatency(userId, { forceRefresh: forceFreshLatency })
    ]);

    const health = SessionHealthMonitor.evaluate(userId);
    const nonce = issueDashboardNonce(userId);

    const view = buildManageSessionDashboard({
        firstName: resolvedFirstName,
        lastConnectDisplay: formatLastConnectTimestamp(lastConnectedAt),
        health,
        latencyDisplay: formatLatencyDisplay(latencyMeasurement),
        nonce,
        statusBanner
    });

    await editMenuMessage(event, bot, view.text, view.buttons, view.entities);
}

async function handleSessionRestartAction(ctx: any, providedNonce?: string): Promise<void> {
    const userId = String(ctx.userId || "").trim();
    const liveIdentity = UserAccounts.getIdentity(userId);
    if (liveIdentity && liveIdentity.userId !== userId) {
        return;
    }

    if (providedNonce !== undefined && !validateDashboardNonce(userId, providedNonce)) {
        if (typeof ctx.event?.answer === "function") {
            await ctx.event
                .answer({
                    message: "This dashboard view has expired. Please open Manage Session again.",
                    alert: true
                })
                .catch(() => {});
        }
        return;
    }

    if (inFlightSessionOps.has(userId)) {
        if (typeof ctx.event?.answer === "function") {
            await ctx.event
                .answer({ message: "A session operation is already in progress.", alert: true })
                .catch(() => {});
        }
        return;
    }

    inFlightSessionOps.add(userId);
    try {
        await editMenuMessage(
            ctx.event,
            ctx.bot,
            "⏳ Restarting your Samosa session...",
            []
        );

        const record = await getStoredSessionRecord(userId);
        if (!record) {
            await editMenuMessage(
                ctx.event,
                ctx.bot,
                "⚠️ No stored session found to restart. Please connect your account first.",
                [[Button.inline("⬅️ Back", Buffer.from("menu_home"))]]
            );
            return;
        }

        SessionLatencyMonitor.invalidateUser(userId);

        const restarted = await UserAccounts.startSession({
            userId,
            sessionString: record.sessionString,
            firstName: ctx.firstName,
            username: ctx.username
        });

        await renderAndSendManageDashboard({
            event: ctx.event,
            bot: ctx.bot,
            userId,
            firstName: ctx.firstName,
            forceFreshLatency: restarted,
            statusBanner: restarted
                ? "✅ Session restarted and reconnected successfully."
                : "❌ Restart failed. Previous connection timestamp preserved — please reconnect."
        });
    } finally {
        inFlightSessionOps.delete(userId);
    }
}

async function handleSessionDisconnectAction(ctx: any, providedNonce?: string): Promise<void> {
    const userId = String(ctx.userId || "").trim();
    const liveIdentity = UserAccounts.getIdentity(userId);
    if (liveIdentity && liveIdentity.userId !== userId) {
        return;
    }

    if (providedNonce !== undefined && !validateDashboardNonce(userId, providedNonce)) {
        if (typeof ctx.event?.answer === "function") {
            await ctx.event
                .answer({
                    message: "This dashboard view has expired. Please open Manage Session again.",
                    alert: true
                })
                .catch(() => {});
        }
        return;
    }

    if (inFlightSessionOps.has(userId)) {
        if (typeof ctx.event?.answer === "function") {
            await ctx.event
                .answer({ message: "A session operation is already in progress.", alert: true })
                .catch(() => {});
        }
        return;
    }

    inFlightSessionOps.add(userId);
    try {
        const wasConnected = isUserSessionConnected(userId);
        await UserAccounts.stopSession(userId);
        SessionLatencyMonitor.clearUser(userId);
        await markSessionDisconnectedPreservingTimestamp(userId);

        await renderAndSendManageDashboard({
            event: ctx.event,
            bot: ctx.bot,
            userId,
            firstName: ctx.firstName,
            forceFreshLatency: false,
            statusBanner: wasConnected
                ? "🔌 Disconnected safely. Your encrypted session remains saved."
                : "ℹ️ Session was already disconnected."
        });
    } finally {
        inFlightSessionOps.delete(userId);
    }
}

export function registerSessionManageHandlers(): void {
    ButtonRouter.registerExact("menu_home", async (ctx) => {
        activeDashboardTokens.delete(ctx.userId);
        await clearLoginState(ctx.userId);
        const { text, buttons } = buildMainDashboard({
            userId: ctx.userId,
            firstName: ctx.firstName,
            username: ctx.username
        });
        await editMenuMessage(ctx.event, ctx.bot, text, buttons);
    });

    ButtonRouter.registerExact("menu_manage", async (ctx) => {
        await renderAndSendManageDashboard({
            event: ctx.event,
            bot: ctx.bot,
            userId: ctx.userId,
            firstName: ctx.firstName,
            forceFreshLatency: false
        });
    });

    ButtonRouter.registerPrefix("session_restart:", async (ctx) => {
        const nonce = ctx.data.split(":")[1] || "";
        await handleSessionRestartAction(ctx, nonce);
    });

    ButtonRouter.registerExact("session_restart", async (ctx) => {
        await handleSessionRestartAction(ctx);
    });

    ButtonRouter.registerPrefix("session_terminate:", async (ctx) => {
        const nonce = ctx.data.split(":")[1] || "";
        await handleSessionDisconnectAction(ctx, nonce);
    });

    ButtonRouter.registerExact("session_terminate", async (ctx) => {
        await handleSessionDisconnectAction(ctx);
    });
}
