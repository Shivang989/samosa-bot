import { RedisPool } from "./clients";

export interface QueueNotification {
    jobId: string;
    userId: string;
    jobType: string;
    enqueuedAt: number;
}

export class RedisQueueTransport {
    public async push(queueName: string, item: QueueNotification): Promise<boolean> {
        const client = RedisPool.getClient("queue");
        if (!client) return false;

        try {
            await client.rpush(`queue:${queueName}`, JSON.stringify(item));
            return true;
        } catch {
            return false;
        }
    }

    public async pop(queueName: string): Promise<QueueNotification | null> {
        const client = RedisPool.getClient("queue");
        if (!client) return null;

        try {
            const raw = await client.lpop(`queue:${queueName}`);
            if (!raw) return null;
            return JSON.parse(raw) as QueueNotification;
        } catch {
            return null;
        }
    }
}

export const redisQueue = new RedisQueueTransport();

