import { PostgresStore } from "../client";
import { PgScheduledTaskRow, PgJobRecordRow } from "../models";

export class OperationsPostgresRepository {
    public async createScheduledTask(input: {
        userId: string;
        chatId: string;
        isChannel?: boolean;
        message: string;
        nextRunAt: Date;
        intervalSec: number;
        remainingCount: number;
    }): Promise<string> {
        const res = await PostgresStore.query<{ id: string }>(
            `INSERT INTO scheduled_tasks (user_id, chat_id, is_channel, message, next_run_at, interval_sec, remaining_count)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
            [
                input.userId,
                input.chatId,
                Boolean(input.isChannel),
                input.message,
                input.nextRunAt,
                input.intervalSec,
                input.remainingCount
            ]
        );
        return String(res.rows[0].id);
    }

    public async listPendingTasks(userId: string): Promise<PgScheduledTaskRow[]> {
        const res = await PostgresStore.query<PgScheduledTaskRow>(
            `SELECT * FROM scheduled_tasks WHERE user_id = $1 AND status = 'PENDING' ORDER BY next_run_at ASC`,
            [userId]
        );
        return res.rows;
    }

    public async cancelScheduledTask(userId: string, taskId: string): Promise<boolean> {
        const res = await PostgresStore.query(
            `UPDATE scheduled_tasks SET status = 'CANCELLED' WHERE id = $1 AND user_id = $2 AND status = 'PENDING'`,
            [taskId, userId]
        );
        return (res.rowCount || 0) > 0;
    }

    public async recordJob(job: {
        jobId: string;
        userId: string;
        jobType: string;
        payload?: Record<string, unknown>;
    }): Promise<void> {
        await PostgresStore.query(
            `INSERT INTO job_records (job_id, user_id, job_type, payload, status)
             VALUES ($1, $2, $3, $4::jsonb, 'QUEUED')
             ON CONFLICT (job_id) DO NOTHING`,
            [job.jobId, job.userId, job.jobType, JSON.stringify(job.payload || {})]
        );
    }

    public async getJob(jobId: string): Promise<PgJobRecordRow | null> {
        const res = await PostgresStore.query<PgJobRecordRow>(
            `SELECT * FROM job_records WHERE job_id = $1`,
            [jobId]
        );
        return res.rows[0] || null;
    }

    public async getSystemConfig(key: string): Promise<string | null> {
        const res = await PostgresStore.query<{ config_value: string }>(
            `SELECT config_value FROM system_config WHERE config_key = $1`,
            [key]
        );
        return res.rows[0]?.config_value ?? null;
    }

    public async setSystemConfig(key: string, value: string): Promise<void> {
        await PostgresStore.query(
            `INSERT INTO system_config (config_key, config_value, updated_at)
             VALUES ($1, $2, NOW())
             ON CONFLICT (config_key) DO UPDATE
             SET config_value = EXCLUDED.config_value,
                 updated_at = NOW()`,
            [key, value]
        );
    }

    public async deleteSystemConfig(key: string): Promise<void> {
        await PostgresStore.query(`DELETE FROM system_config WHERE config_key = $1`, [key]);
    }
}

export const operationsPostgresRepo = new OperationsPostgresRepository();
