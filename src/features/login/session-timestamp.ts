import { ENV } from "../../config/env";
import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { UserAccounts } from "../../telegram/user/accounts";

export interface StoredSessionRecord {
    sessionString: string;
    lastConnectedAt?: Date;
    status?: string;
}

export async function getStoredSessionRecord(userId: string): Promise<StoredSessionRecord | null> {
    const cleanId = String(userId || "").trim();
    if (!cleanId) return null;

    if (PostgresStore.isPrimaryReady()) {
        const res = await PostgresStore.query<{
            encrypted_session: string;
            last_connected_at: Date | string | null;
            status: string | null;
        }>(
            `SELECT encrypted_session, last_connected_at, status FROM sessions WHERE user_id = $1`,
            [cleanId]
        ).catch(() => null);

        const row = res?.rows[0];
        if (row?.encrypted_session) {
            const parsedDate = row.last_connected_at ? new Date(row.last_connected_at) : undefined;
            return {
                sessionString: row.encrypted_session,
                lastConnectedAt: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : undefined,
                status: row.status || undefined
            };
        }
    }

    try {
        const doc = await MongoStore.collections.vault.db
            .collection("sessions")
            .findOne({ userId: cleanId });
        if (doc?.sessionString) {
            const parsedDate = doc.lastConnectedAt ? new Date(doc.lastConnectedAt) : undefined;
            return {
                sessionString: String(doc.sessionString),
                lastConnectedAt: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : undefined,
                status: doc.status ? String(doc.status) : undefined
            };
        }
    } catch {}

    return null;
}

export async function getActualLastConnectedAt(userId: string): Promise<Date | undefined> {
    const cleanId = String(userId || "").trim();
    const liveIdentity = UserAccounts.getIdentity(cleanId);
    if (liveIdentity?.connectedAt && !Number.isNaN(liveIdentity.connectedAt.getTime())) {
        return liveIdentity.connectedAt;
    }

    const stored = await getStoredSessionRecord(cleanId);
    return stored?.lastConnectedAt;
}

export async function recordSuccessfulConnectionTimestamp(
    userId: string,
    connectedAt: Date
): Promise<void> {
    const cleanId = String(userId || "").trim();
    if (!cleanId || Number.isNaN(connectedAt.getTime())) return;

    if (PostgresStore.isPrimaryReady()) {
        await PostgresStore.query(
            `UPDATE sessions
             SET status = 'CONNECTED',
                 last_connected_at = $2,
                 last_state_change = $2,
                 last_error = NULL,
                 reconnect_attempts = 0
             WHERE user_id = $1`,
            [cleanId, connectedAt.toISOString()]
        ).catch(() => {});
    }

    try {
        await MongoStore.collections.vault.db.collection("sessions").updateOne(
            { userId: cleanId },
            {
                $set: {
                    status: "CONNECTED",
                    lastConnectedAt: connectedAt,
                    lastStateChange: connectedAt,
                    lastError: null,
                    reconnectAttempts: 0
                }
            }
        );
    } catch {}
}

export async function markSessionDisconnectedPreservingTimestamp(userId: string): Promise<void> {
    const cleanId = String(userId || "").trim();
    if (!cleanId) return;

    if (PostgresStore.isPrimaryReady()) {
        await PostgresStore.query(
            `UPDATE sessions
             SET status = 'DISCONNECTED',
                 last_state_change = NOW()
             WHERE user_id = $1`,
            [cleanId]
        ).catch(() => {});
    }

    try {
        await MongoStore.collections.vault.db.collection("sessions").updateOne(
            { userId: cleanId },
            {
                $set: {
                    status: "DISCONNECTED",
                    lastStateChange: new Date()
                }
            }
        );
    } catch {}
}

/**
 * Formats a Date into exact "DD/MM/YYYY, HH:mm AM/PM" using the configured timezone.
 * Returns "Not Available" if no valid timestamp exists.
 */
export function formatLastConnectTimestamp(
    date: Date | undefined | null,
    timeZone: string = ENV.TIMEZONE
): string {
    if (!date || !(date instanceof Date) || Number.isNaN(date.getTime())) {
        return "Not Available";
    }

    try {
        const formatter = new Intl.DateTimeFormat("en-US", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: true
        });
        const parts = formatter.formatToParts(date);
        const lookup = new Map<string, string>();
        for (const p of parts) {
            lookup.set(p.type, p.value);
        }

        const day = lookup.get("day");
        const month = lookup.get("month");
        const year = lookup.get("year");
        const hour = lookup.get("hour");
        const minute = lookup.get("minute");
        const dayPeriod = (lookup.get("dayPeriod") || "").toUpperCase();

        if (day && month && year && hour && minute && dayPeriod) {
            return `${day}/${month}/${year}, ${hour}:${minute} ${dayPeriod}`;
        }
    } catch {}

    return "Not Available";
}
