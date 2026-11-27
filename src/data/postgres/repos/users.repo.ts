import { PostgresStore } from "../client";
import { PgUserRow, PgSessionRow, PgSettingsRow, PgQuickDmContactRow } from "../models";

export class UsersPostgresRepository {
    public async upsertUser(
        userId: string,
        firstName: string,
        username?: string,
        role: "OWNER" | "USER" = "USER"
    ): Promise<void> {
        await PostgresStore.query(
            `INSERT INTO users (user_id, first_name, username, role, updated_at)
             VALUES ($1, $2, $3, $4, NOW())
             ON CONFLICT (user_id) DO UPDATE
             SET first_name = EXCLUDED.first_name,
                 username = COALESCE(EXCLUDED.username, users.username),
                 updated_at = NOW()`,
            [userId, firstName, username || null, role]
        );

        await PostgresStore.query(
            `INSERT INTO settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
            [userId]
        );
    }

    public async getUser(userId: string): Promise<PgUserRow | null> {
        const res = await PostgresStore.query<PgUserRow>(
            `SELECT * FROM users WHERE user_id = $1`,
            [userId]
        );
        return res.rows[0] || null;
    }

    public async upsertSession(
        userId: string,
        encryptedSession: string,
        status = "CONNECTED",
        encryptedPhone?: string
    ): Promise<void> {
        await PostgresStore.query(
            `INSERT INTO sessions (user_id, encrypted_session, encrypted_phone, status, last_connected_at, last_state_change)
             VALUES ($1, $2, $3, $4, NOW(), NOW())
             ON CONFLICT (user_id) DO UPDATE
             SET encrypted_session = EXCLUDED.encrypted_session,
                 encrypted_phone = COALESCE(EXCLUDED.encrypted_phone, sessions.encrypted_phone),
                 status = EXCLUDED.status,
                 last_connected_at = NOW(),
                 last_state_change = NOW(),
                 last_error = NULL,
                 reconnect_attempts = 0`,
            [userId, encryptedSession, encryptedPhone || null, status]
        );
    }

    public async listConnectedSessions(): Promise<PgSessionRow[]> {
        const res = await PostgresStore.query<PgSessionRow>(
            `SELECT * FROM sessions WHERE status = 'CONNECTED'`
        );
        return res.rows;
    }

    public async getSettings(userId: string): Promise<PgSettingsRow | null> {
        const res = await PostgresStore.query<PgSettingsRow>(
            `SELECT * FROM settings WHERE user_id = $1`,
            [userId]
        );
        return res.rows[0] || null;
    }

    public async updateSettings(
        userId: string,
        patch: Partial<Pick<PgSettingsRow, "assist_enabled" | "assist_inactivity_ms" | "custom_persona" | "afk_enabled" | "afk_message">>
    ): Promise<void> {
        await PostgresStore.query(
            `UPDATE settings
             SET assist_enabled = COALESCE($2, assist_enabled),
                 assist_inactivity_ms = COALESCE($3, assist_inactivity_ms),
                 custom_persona = COALESCE($4, custom_persona),
                 afk_enabled = COALESCE($5, afk_enabled),
                 afk_message = COALESCE($6, afk_message),
                 updated_at = NOW()
             WHERE user_id = $1`,
            [
                userId,
                patch.assist_enabled ?? null,
                patch.assist_inactivity_ms ?? null,
                patch.custom_persona ?? null,
                patch.afk_enabled ?? null,
                patch.afk_message ?? null
            ]
        );
    }

    public async upsertQuickDmContact(userId: string, alias: string, targetId: string, label?: string): Promise<void> {
        await PostgresStore.query(
            `INSERT INTO quick_dm_contacts (user_id, alias, target_id, label)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, alias) DO UPDATE
             SET target_id = EXCLUDED.target_id,
                 label = COALESCE(EXCLUDED.label, quick_dm_contacts.label)`,
            [userId, alias.toLowerCase(), targetId, label || null]
        );
    }

    public async listQuickDmContacts(userId: string): Promise<PgQuickDmContactRow[]> {
        const res = await PostgresStore.query<PgQuickDmContactRow>(
            `SELECT * FROM quick_dm_contacts WHERE user_id = $1 ORDER BY alias ASC`,
            [userId]
        );
        return res.rows;
    }

    public async deleteQuickDmContact(userId: string, aliasOrTargetId: string): Promise<boolean> {
        const res = await PostgresStore.query(
            `DELETE FROM quick_dm_contacts WHERE user_id = $1 AND (alias = $2 OR target_id = $3)`,
            [userId, aliasOrTargetId.toLowerCase(), aliasOrTargetId]
        );
        return (res.rowCount || 0) > 0;
    }
}

export const usersPostgresRepo = new UsersPostgresRepository();
