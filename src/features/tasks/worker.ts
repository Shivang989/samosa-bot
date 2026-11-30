import crypto from "crypto";
import { logger } from "../../core/logger";
import { MongoStore } from "../../data/mongo/client";
import { UserAccounts } from "../../telegram/user/accounts";

const WORKER_ID = `worker_${process.pid}_${crypto.randomBytes(4).toString("hex")}`;
const LEASE_DURATION_MS = 60_000;
let isWorkerRunning = false;
let workerLoopTimeout: NodeJS.Timeout | null = null;

function scheduleNextPoll(delayMs: number): void {
    if (!isWorkerRunning) return;
    workerLoopTimeout = setTimeout(async () => {
        try {
            await processScheduledTasks();
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            logger.error("task_worker", "poll_error", { workerId: WORKER_ID, message: msg });
        } finally {
            scheduleNextPoll(4000);
        }
    }, delayMs);
    workerLoopTimeout.unref();
}

export function startTaskWorker(): void {
    if (isWorkerRunning) return;
    isWorkerRunning = true;
    logger.info("task_worker", "worker_started", { workerId: WORKER_ID });
    scheduleNextPoll(1500);
}

export function stopTaskWorker(): void {
    isWorkerRunning = false;
    if (workerLoopTimeout) {
        clearTimeout(workerLoopTimeout);
        workerLoopTimeout = null;
    }
    logger.info("task_worker", "worker_stopped", { workerId: WORKER_ID });
}
async function recoverStaleClaims(): Promise<void> {
    const col = MongoStore.collections.vault.db.collection("tasks");
    const staleThreshold = new Date(Date.now() - LEASE_DURATION_MS);
    await col.updateMany(
        { status: "RUNNING", claimedAt: { $lt: staleThreshold } },
        { $set: { status: "PENDING", lastError: "STALE_CLAIM_TIMEOUT_RECOVERED" }, $inc: { retryCount: 1 } }
    ).catch(() => {});
}

export async function processScheduledTasks(): Promise<void> {
    let col: any;
    try { col = MongoStore.collections.vault.db.collection("tasks"); } catch { return; }
    await recoverStaleClaims();
    const now = Date.now();

    const claimed = await col.findOneAndUpdate(
        { status: "PENDING", nextRun: { $lte: now } },
        {
            $set: {
                status: "RUNNING",
                claimedBy: WORKER_ID,
                claimedAt: new Date(now),
                leaseExpiresAt: new Date(now + LEASE_DURATION_MS)
            }
        },
        { returnDocument: "after" }
    ).catch(() => null);

    const task: any = (claimed as any)?.value ?? claimed;
    if (!task || !task._id) return;

    const taskId = task._id;
    const userId = String(task.userId || "");
    const client = UserAccounts.getClient(userId);

    if (!client || !client.connected) {
        await col.updateOne(
            { _id: taskId, status: "RUNNING" },
            { $set: { status: "PENDING", nextRun: now + 30_000, lastError: "CLIENT_OFFLINE" } }
        ).catch(() => {});
        return;
    }

    try {
        const cleanChatId: any = /^-?\d+$/.test(String(task.chatId)) ? BigInt(task.chatId) : task.chatId;
        const entity = await client.getInputEntity(cleanChatId);
        await client.sendMessage(entity, { message: String(task.message || "") });

        const remaining = Number(task.remaining ?? 1) - 1;
        if (Number(task.interval) > 0 && remaining > 0) {
            await col.updateOne(
                { _id: taskId },
                {
                    $set: {
                        status: "PENDING",
                        nextRun: now + Number(task.interval),
                        remaining,
                        claimedBy: null,
                        claimedAt: null,
                        lastDeliveredAt: new Date()
                    }
                }
            );
        } else {
            await col.updateOne(
                { _id: taskId },
                { $set: { status: "COMPLETED", claimedBy: null, completedAt: new Date() } }
            );
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        const retries = Number(task.retryCount || 0) + 1;
        if (retries >= 5) {
            await col.updateOne({ _id: taskId }, { $set: { status: "FAILED", lastError: msg, failedAt: new Date() } }).catch(() => {});
        } else {
            await col.updateOne(
                { _id: taskId },
                { $set: { status: "PENDING", nextRun: now + Math.min(300_000, 10_000 * Math.pow(2, retries)), retryCount: retries, lastError: msg } }
            ).catch(() => {});
        }
    }
}
