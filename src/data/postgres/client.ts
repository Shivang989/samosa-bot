import fs from "fs";
import path from "path";
import { Pool, QueryResult, QueryResultRow } from "pg";
import { ENV } from "../../config/env";
import { DependencyHealth } from "../../core/common-types";
import { logger } from "../../core/logger";

export function loadHelpPermissionsMigrationSql(): string {
    const candidatePaths = [
        path.join(__dirname, "migrations", "002_help_permissions.sql"),
        path.join(process.cwd(), "src", "data", "postgres", "migrations", "002_help_permissions.sql")
    ];
    for (const filePath of candidatePaths) {
        if (fs.existsSync(filePath)) {
            return fs.readFileSync(filePath, "utf8");
        }
    }
    throw new Error("MIGRATION_FILE_MISSING: Could not locate 002_help_permissions.sql.");
}

export function loadInitialMigrationSql(): string {
    const candidatePaths = [
        path.join(__dirname, "migrations", "001_initial.sql"),
        path.join(process.cwd(), "src", "data", "postgres", "migrations", "001_initial.sql")
    ];

    for (const filePath of candidatePaths) {
        if (fs.existsSync(filePath)) {
            return fs.readFileSync(filePath, "utf8");
        }
    }

    throw new Error("MIGRATION_FILE_MISSING: Could not locate 001_initial.sql.");
}

class PostgresManager {
    private primaryPool: Pool | null = null;
    // Secondary PostgreSQL is strictly a read/backup DR target (never accepts concurrent writes)
    private secondaryPool: Pool | null = null;

    public async connectPrimary(connectionString: string = ENV.POSTGRES_PRIMARY_URL): Promise<void> {
        if (!connectionString) return;
        if (this.primaryPool) return;

        const pool = new Pool({
            connectionString,
            max: 10,
            idleTimeoutMillis: 30_000,
            connectionTimeoutMillis: 5_000,
            statement_timeout: 5_000
        });
        pool.on("error", (err: Error) => {
            logger.warn("postgres", "primary_pool_error", { message: err.message });
        });

        try {
            this.primaryPool = pool;
            await pool.query("SELECT 1");
            await this.runMigrations();
            logger.info("postgres", "primary_connected_and_migrated");
        } catch (err) {
            this.primaryPool = null;
            await pool.end().catch(() => {});
            throw err;
        }
    }

    public async connectSecondaryBackup(connectionString: string = ENV.POSTGRES_SECONDARY_URL): Promise<void> {
        if (!connectionString) return;
        if (this.secondaryPool) return;

        try {
            this.secondaryPool = new Pool({
                connectionString,
                max: 4,
                idleTimeoutMillis: 30_000,
                connectionTimeoutMillis: 5_000,
                statement_timeout: 5_000
            });
            this.secondaryPool.on("error", (err: Error) => {
                logger.warn("postgres", "secondary_pool_error", { message: err.message });
            });
            await this.secondaryPool.query("SELECT 1");
            logger.info("postgres", "secondary_backup_connected");
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            logger.warn("postgres", "secondary_backup_unavailable", { message });
            await this.secondaryPool?.end().catch(() => {});
            this.secondaryPool = null;
        }
    }

    public async runMigrations(): Promise<void> {
        if (!this.primaryPool) return;

        const sql = loadInitialMigrationSql();
        const client = await this.primaryPool.connect();
        try {
            await client.query("BEGIN");
            await client.query(sql);
            await client.query(
                `INSERT INTO schema_migrations (version, name)
                 VALUES (1, '001_initial')
                 ON CONFLICT (version) DO NOTHING`
            );
            const helpPermSql = loadHelpPermissionsMigrationSql();
            await client.query(helpPermSql);
            await client.query(
                `INSERT INTO schema_migrations (version, name)
                 VALUES (2, '002_help_permissions')
                 ON CONFLICT (version) DO NOTHING`
            );
            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    public isPrimaryReady(): boolean {
        return this.primaryPool !== null;
    }

    public async query<T extends QueryResultRow = QueryResultRow>(
        text: string,
        params: unknown[] = []
    ): Promise<QueryResult<T>> {
        if (!this.primaryPool) {
            throw new Error("POSTGRES_NOT_CONNECTED: Primary PostgreSQL pool is not initialized.");
        }
        return this.primaryPool.query<T>(text, params);
    }

    public async queryReadOnlyBackup<T extends QueryResultRow = QueryResultRow>(
        text: string,
        params: unknown[] = []
    ): Promise<QueryResult<T>> {
        const trimmed = text.trim().toUpperCase();
        if (!trimmed.startsWith("SELECT")) {
            throw new Error("SPLIT_BRAIN_GUARD: Secondary PostgreSQL only permits read-only SELECT queries.");
        }
        if (!this.secondaryPool) {
            throw new Error("POSTGRES_SECONDARY_UNAVAILABLE: Secondary backup pool is not connected.");
        }
        return this.secondaryPool.query<T>(text, params);
    }

    public async probeHealth(): Promise<DependencyHealth[]> {
        const results: DependencyHealth[] = [];

        if (!ENV.POSTGRES_PRIMARY_URL) {
            results.push({ name: "postgres_primary", state: "UNCONFIGURED", required: false });
        } else if (!this.primaryPool) {
            results.push({ name: "postgres_primary", state: "DEGRADED", required: false });
        } else {
            const start = Date.now();
            try {
                await this.primaryPool.query("SELECT 1");
                results.push({
                    name: "postgres_primary",
                    state: "HEALTHY",
                    required: false,
                    latencyMs: Date.now() - start
                });
            } catch {
                results.push({ name: "postgres_primary", state: "DEGRADED", required: false });
            }
        }

        if (!ENV.POSTGRES_SECONDARY_URL) {
            results.push({ name: "postgres_secondary", state: "UNCONFIGURED", required: false });
        } else if (!this.secondaryPool) {
            results.push({ name: "postgres_secondary", state: "DEGRADED", required: false });
        } else {
            const start = Date.now();
            try {
                await this.secondaryPool.query("SELECT 1");
                results.push({
                    name: "postgres_secondary",
                    state: "HEALTHY",
                    required: false,
                    latencyMs: Date.now() - start
                });
            } catch {
                results.push({ name: "postgres_secondary", state: "DEGRADED", required: false });
            }
        }

        return results;
    }

    public async closeAll(): Promise<void> {
        if (this.primaryPool) {
            await this.primaryPool.end().catch(() => {});
            this.primaryPool = null;
        }
        if (this.secondaryPool) {
            await this.secondaryPool.end().catch(() => {});
            this.secondaryPool = null;
        }
        logger.info("postgres", "pools_closed");
    }
}

export const PostgresStore = new PostgresManager();
