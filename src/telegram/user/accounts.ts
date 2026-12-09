import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import { ENV } from "../../config/env";
import { DependencyHealth } from "../../core/common-types";
import { logger } from "../../core/logger";
import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { usersPostgresRepo } from "../../data/postgres/repos/users.repo";
import { decryptField } from "../../security/encrypt";
import { RequiredRole } from "../../speed/dispatch";
import { SessionIdentity } from "../types";
import { attachUserClientEvents } from "./events";
import { SessionHealthMonitor } from "../../features/login/session-health";
import { SessionLatencyMonitor } from "../../features/login/session-latency";
import { recordSuccessfulConnectionTimestamp } from "../../features/login/session-timestamp";

export interface SessionRecordInput {
    userId: string;
    sessionString: string;
    firstName?: string;
    username?: string;
    role?: RequiredRole;
}

export function decodeStoredSession(rawSession: string): string {
    const trimmed = String(rawSession || "").trim();
    if (!trimmed) return "";

    if (trimmed.startsWith("enc:v1:")) {
        const decrypted = decryptField(trimmed);
        return decrypted.success ? decrypted.data.trim() : "";
    }

    return trimmed;
}

class UserAccountPool {
    private clients: Map<string, TelegramClient> = new Map();
    private clientFactoryForTests: ((sessionString: string) => TelegramClient) | null = null;

    public setClientFactoryForTests(factory: ((sessionString: string) => TelegramClient) | null): void {
        this.clientFactoryForTests = factory;
    }
    private identities: Map<string, SessionIdentity> = new Map();

    public getClient(userId: string): TelegramClient | undefined {
        return this.clients.get(String(userId || "").trim());
    }

    public getIdentity(userId: string): SessionIdentity | undefined {
        return this.identities.get(String(userId || "").trim());
    }

    public getActiveUserIds(): string[] {
        const active: string[] = [];
        for (const [uid, client] of this.clients.entries()) {
            if (client && client.connected) {
                active.push(uid);
            }
        }
        return active;
    }

    public isUserConnected(userId: string): boolean {
        const client = this.clients.get(String(userId || "").trim());
        return Boolean(client && client.connected);
    }

    public resolveRole(userId: string, storedRole?: string): RequiredRole {
        if (ENV.OWNER_IDS.includes(String(userId).trim()) || storedRole === "OWNER") {
            return "OWNER";
        }
        return "USER";
    }

    public async startSession(record: SessionRecordInput): Promise<boolean> {
        const userId = String(record.userId || "").trim();
        const sessionString = decodeStoredSession(record.sessionString);
        if (!userId || !sessionString) {
            return false;
        }

        await this.stopSession(userId);

        const client = this.clientFactoryForTests
            ? this.clientFactoryForTests(sessionString)
            : new TelegramClient(
                  new StringSession(sessionString),
                  ENV.API_ID,
                  ENV.API_HASH,
                  {
                      connectionRetries: 5,
                      autoReconnect: true,
                      useWSS: false
                  }
              );

        try {
            await client.connect();
            const authorized = await client.isUserAuthorized().catch(() => false);
            if (!authorized) {
                await client.disconnect().catch(() => {});
                logger.warn("user_accounts", "session_unauthorized", { userId });
                return false;
            }

            const me: any = await client.getMe().catch(() => null);
            const resolvedId = String(me?.id || userId).trim();
            const firstName = String(me?.firstName || record.firstName || "User").trim();
            const username = me?.username ? String(me.username) : record.username;
            const role = this.resolveRole(resolvedId, record.role);

            const connectedAt = new Date();
            const identity: SessionIdentity = {
                userId: resolvedId,
                firstName,
                username,
                role,
                connectedAt
            };

            this.clients.set(resolvedId, client);
            this.identities.set(resolvedId, identity);
            SessionHealthMonitor.recordConnectionSuccess(resolvedId, connectedAt.getTime());
            void recordSuccessfulConnectionTimestamp(resolvedId, connectedAt);
            void SessionLatencyMonitor.probeClientRoundTrip(resolvedId, client);
            attachUserClientEvents(client, identity);

            logger.info("user_accounts", "session_connected", {
                userId: resolvedId,
                role
            });
            return true;
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            logger.warn("user_accounts", "session_connect_failed", { userId, message });
            await client.disconnect().catch(() => {});
            return false;
        }
    }

    public async stopSession(userId: string): Promise<void> {
        const cleanId = String(userId || "").trim();
        const existing = this.clients.get(cleanId);
        if (existing) {
            await existing.disconnect().catch(() => {});
            this.clients.delete(cleanId);
            this.identities.delete(cleanId);
        }
        SessionLatencyMonitor.clearUser(cleanId);
    }

    public async runHeartbeatSweep(): Promise<void> {
        for (const [uid, client] of this.clients.entries()) {
            if (!client || !client.connected) {
                SessionHealthMonitor.recordHeartbeatFailure(uid, false);
                continue;
            }
            const sample = await SessionLatencyMonitor.probeClientRoundTrip(uid, client);
            if (sample) {
                SessionHealthMonitor.recordHeartbeatSuccess(uid);
            } else {
                SessionHealthMonitor.recordHeartbeatFailure(uid, false);
            }
        }
    }

    public async restoreAllSessions(): Promise<number> {
        const records: SessionRecordInput[] = [];

        if (PostgresStore.isPrimaryReady()) {
            const pgRows = await usersPostgresRepo.listConnectedSessions().catch(() => []);
            for (const row of pgRows) {
                records.push({
                    userId: row.user_id,
                    sessionString: row.encrypted_session
                });
            }
        }

        if (records.length === 0) {
            try {
                const mongoSessions = await MongoStore.collections.vault.db
                    .collection("sessions")
                    .find({ status: { $in: ["CONNECTED", "ACTIVE"] } })
                    .toArray();

                for (const doc of mongoSessions) {
                    if (doc.userId && doc.sessionString) {
                        records.push({
                            userId: String(doc.userId),
                            sessionString: String(doc.sessionString),
                            firstName: doc.firstName ? String(doc.firstName) : undefined,
                            username: doc.username ? String(doc.username) : undefined,
                            role: doc.role === "OWNER" ? "OWNER" : "USER"
                        });
                    }
                }
            } catch {}
        }

        if (records.length === 0 && ENV.STRING_SESSION) {
            records.push({
                userId: ENV.OWNER_IDS[0] || "owner",
                sessionString: ENV.STRING_SESSION,
                role: "OWNER"
            });
        }

        let connectedCount = 0;
        for (const rec of records) {
            const ok = await this.startSession(rec);
            if (ok) connectedCount++;
        }

        logger.info("user_accounts", "restore_complete", {
            attempted: records.length,
            connected: connectedCount
        });
        return connectedCount;
    }

    public async disconnectAll(): Promise<void> {
        const ids = Array.from(this.clients.keys());
        for (const uid of ids) {
            await this.stopSession(uid);
        }
        logger.info("user_accounts", "all_sessions_disconnected", { count: ids.length });
    }

    public probeHealth(): DependencyHealth {
        const activeCount = this.getActiveUserIds().length;
        return {
            name: "telegram_user_pool",
            required: false,
            state: activeCount > 0 ? "HEALTHY" : "DEGRADED"
        };
    }
}

export const UserAccounts = new UserAccountPool();

setInterval(() => {
    void UserAccounts.runHeartbeatSweep();
}, 60_000).unref();
