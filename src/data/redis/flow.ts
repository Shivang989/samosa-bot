import { RedisPool } from "./clients";

const PREFIX = "flow:";

export class RedisFlowStateService {
    public async getFlowState<T>(flowKey: string): Promise<T | null> {
        const client = RedisPool.getClient("flow");
        if (!client) return null;

        try {
            const raw = await client.get(`${PREFIX}${flowKey}`);
            if (!raw) return null;
            return JSON.parse(raw) as T;
        } catch {
            return null;
        }
    }

    public async setFlowState<T>(flowKey: string, state: T, ttlSeconds = 600): Promise<boolean> {
        const client = RedisPool.getClient("flow");
        if (!client) return false;

        try {
            await client.set(`${PREFIX}${flowKey}`, JSON.stringify(state), "EX", Math.max(10, ttlSeconds));
            return true;
        } catch {
            return false;
        }
    }

    public async clearFlowState(flowKey: string): Promise<void> {
        const client = RedisPool.getClient("flow");
        if (!client) return;

        try {
            await client.del(`${PREFIX}${flowKey}`);
        } catch {}
    }
}

export const redisFlow = new RedisFlowStateService();
