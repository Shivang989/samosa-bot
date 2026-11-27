export interface PgUserRow {
    user_id: string;
    first_name: string;
    username: string | null;
    role: "OWNER" | "USER";
    created_at: Date;
    updated_at: Date;
}

export interface PgSessionRow {
    user_id: string;
    encrypted_session: string;
    encrypted_phone: string | null;
    encrypted_two_fa: string | null;
    status: string;
    last_connected_at: Date | null;
    last_state_change: Date;
    last_error: string | null;
    reconnect_attempts: number;
}

export interface PgSettingsRow {
    user_id: string;
    assist_enabled: boolean;
    assist_inactivity_ms: number;
    custom_persona: string | null;
    afk_enabled: boolean;
    afk_message: string;
    updated_at: Date;
}

export interface PgQuickDmContactRow {
    user_id: string;
    alias: string;
    target_id: string;
    label: string | null;
    created_at: Date;
}

export interface PgScheduledTaskRow {
    id: string;
    user_id: string;
    chat_id: string;
    is_channel: boolean;
    message: string;
    next_run_at: Date;
    interval_sec: number;
    remaining_count: number;
    status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
    claimed_by: string | null;
    lease_expires_at: Date | null;
    retry_count: number;
    last_error: string | null;
    created_at: Date;
}

export interface PgJobRecordRow {
    job_id: string;
    user_id: string;
    job_type: string;
    payload: Record<string, unknown>;
    status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";
    attempts: number;
    last_error: string | null;
    created_at: Date;
    completed_at: Date | null;
}
