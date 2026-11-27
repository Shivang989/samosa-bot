import { DependencyHealth } from "../core/common-types";
import { MongoStore } from "./mongo/client";
import { PostgresStore } from "./postgres/client";
import { RedisPool } from "./redis/clients";

export async function initializeDatabases(): Promise<void> {
    await MongoStore.connectPrimary();
    await Promise.all([
        MongoStore.connectSecondaryBackup(),
        PostgresStore.connectPrimary(),
        PostgresStore.connectSecondaryBackup(),
        RedisPool.connectConfigured()
    ]);
}

export async function probeAllDatabases(): Promise<DependencyHealth[]> {
    const [mongo, postgres, redis] = await Promise.all([
        MongoStore.probeHealth(),
        PostgresStore.probeHealth(),
        RedisPool.probeHealth()
    ]);
    return [...mongo, ...postgres, ...redis];
}

export async function closeAllDatabases(): Promise<void> {
    await Promise.all([
        RedisPool.closeAll(),
        PostgresStore.closeAll(),
        MongoStore.closeAll()
    ]);
}
