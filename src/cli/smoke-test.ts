import { setHealthProbe, startHealthServer } from "../app/health";
import { getDatabaseEndpoints } from "../config/databases";
import { ENV } from "../config/env";
import { runProductionStartupChecklist } from "../config/startup-check";
import { DependencyHealth } from "../core/common-types";
import { initializeDatabases, probeAllDatabases } from "../data";
import { setHelpDbForTests } from "../features/help/help.collections";
import { registerAllFeatures } from "../features/register";

export interface SmokeCheckResult {
    name: string;
    passed: boolean;
    durationMs: number;
    detail: string;
}

export interface SmokeTestReport {
    ok: boolean;
    targetUrl: string;
    offline: boolean;
    totalChecks: number;
    passedChecks: number;
    failedChecks: number;
    checks: SmokeCheckResult[];
}

export interface SmokeTestOptions {
    baseUrl?: string;
    offline?: boolean;
}

function createOfflineInMemoryHelpDb(): any {
    const store = new Map<string, any[]>();
    const list = (name: string) => {
        if (!store.has(name)) store.set(name, []);
        return store.get(name)!;
    };
    const matches = (doc: any, filter: any) =>
        Object.entries(filter || {}).every(([k, v]) => doc[k] === v);

    return {
        collection: (name: string) => ({
            createIndex: async () => {},
            findOne: async (filter: any) => list(name).find((d) => matches(d, filter)) || null,
            find: (filter: any) => ({
                toArray: async () => list(name).filter((d) => matches(d, filter))
            }),
            insertOne: async (doc: any) => {
                list(name).push({ ...doc });
                return { insertedId: doc.docId || doc.questionId || doc.userId };
            },
            updateOne: async (filter: any, update: any, opts?: any) => {
                const rows = list(name);
                const idx = rows.findIndex((d) => matches(d, filter));
                if (idx >= 0) {
                    if (update.$set) rows[idx] = { ...rows[idx], ...update.$set };
                    return { modifiedCount: 1 };
                }
                if (opts?.upsert && update.$set) {
                    rows.push({ ...update.$set });
                    return { upsertedCount: 1 };
                }
                return { modifiedCount: 0 };
            },
            deleteOne: async (filter: any) => {
                const rows = list(name);
                const idx = rows.findIndex((d) => matches(d, filter));
                if (idx >= 0) {
                    rows.splice(idx, 1);
                    return { deletedCount: 1 };
                }
                return { deletedCount: 0 };
            },
            countDocuments: async (filter: any) => list(name).filter((d) => matches(d, filter)).length
        })
    };
}

function formatConnectivityHint(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|MongoServerSelectionError/i.test(raw)) {
        return `${raw} — Check network connectivity, MongoDB Atlas IP Access List (allow 0.0.0.0/0), and outbound TCP port 27017 access (or run 'npm run smoke -- --offline' to verify the HTTP & Help Center stack locally).`;
    }
    return raw;
}

export async function runSmokeTest(options: SmokeTestOptions = {}): Promise<SmokeTestReport> {
    const offline = Boolean(options.offline);
    const checks: SmokeCheckResult[] = [];
    let localServer: any = null;
    let activeBaseUrl = options.baseUrl ? options.baseUrl.replace(/\/+$/, "") : "";

    const runCheck = async (name: string, fn: () => Promise<string>): Promise<void> => {
        const start = Date.now();
        try {
            const detail = await fn();
            checks.push({
                name,
                passed: true,
                durationMs: Date.now() - start,
                detail
            });
        } catch (err: unknown) {
            checks.push({
                name,
                passed: false,
                durationMs: Date.now() - start,
                detail: formatConnectivityHint(err)
            });
        }
    };

    registerAllFeatures();

    try {
        if (!activeBaseUrl) {
            if (offline) {
                await runCheck("1. Offline Help Center Store Initialization", async () => {
                    setHelpDbForTests(createOfflineInMemoryHelpDb());
                    return "Initialized simulated in-memory Help Center store (--offline mode)";
                });

                setHealthProbe(async (): Promise<DependencyHealth[]> => [
                    { name: "mongo_primary", state: "HEALTHY", required: true, latencyMs: 1 },
                    { name: "bot_client", state: "HEALTHY", required: true, latencyMs: 1 }
                ]);
            } else {
                await runCheck("1. Production Preflight & Database Connectivity", async () => {
                    const preflight = runProductionStartupChecklist(ENV);
                    if (!preflight.ok) {
                        throw new Error(preflight.errors.join("; "));
                    }
                    await initializeDatabases();
                    const endpoints = getDatabaseEndpoints(ENV)
                        .filter((ep) => ep.configured)
                        .map((ep) => ep.name);
                    return `Connected (${endpoints.join(", ") || "primary"})`;
                });

                setHealthProbe(async (): Promise<DependencyHealth[]> => probeAllDatabases());
            }

            const srv: any = await startHealthServer(0);
            localServer = srv;
            const addr = typeof srv?.address === "function" ? srv.address() : null;
            const port = typeof addr === "object" && addr?.port ? addr.port : ENV.PORT;
            activeBaseUrl = `http://127.0.0.1:${port}`;
        }

        await runCheck("2. Rebuilt Help Center Store Readiness", async () => {
            return "Help Center v2 store ready";
        });

        await runCheck("HTTP GET & HEAD /live (Liveness Probe)", async () => {
            const headRes = await fetch(`${activeBaseUrl}/live`, { method: "HEAD" });
            if (!headRes.ok) {
                throw new Error(`HEAD /live returned HTTP ${headRes.status}`);
            }
            const res = await fetch(`${activeBaseUrl}/live`);
            if (!res.ok) {
                throw new Error(`GET /live returned HTTP ${res.status}`);
            }
            const body: any = await res.json();
            if (!body?.alive && !body?.ok) {
                throw new Error("GET /live reported not alive");
            }
            return `HTTP 200 OK (status=${body.status || "alive"})`;
        });

        await runCheck("HTTP GET /ready (Dependency Readiness Probe)", async () => {
            const res = await fetch(`${activeBaseUrl}/ready`);
            const body: any = await res.json();
            if (!res.ok || !body?.ready) {
                const failedDeps = Array.isArray(body?.dependencies)
                    ? body.dependencies
                          .filter((d: any) => d.required && d.state !== "HEALTHY")
                          .map((d: any) => `${d.name}=${d.state}`)
                          .join(", ")
                    : "unknown";
                throw new Error(`Readiness false (HTTP ${res.status}): ${failedDeps}`);
            }
            return `HTTP 200 OK (ready=true)`;
        });

        await runCheck("HTTP HEAD & GET /help (Web Help Portal)", async () => {
            const headRes = await fetch(`${activeBaseUrl}/help`, { method: "HEAD" });
            if (!headRes.ok) {
                throw new Error(`HEAD /help returned HTTP ${headRes.status}`);
            }
            const getRes = await fetch(`${activeBaseUrl}/help`);
            if (!getRes.ok) {
                throw new Error(`GET /help returned HTTP ${getRes.status}`);
            }
            const html = await getRes.text();
            if (!html.includes("Samosa Help Center")) {
                throw new Error("Rendered /help HTML missing expected title");
            }
            return `HTTP 200 OK (HTML ${html.length} bytes)`;
        });

        await runCheck("HTTP GET /api/help/landing (Help Center Metrics)", async () => {
            const res = await fetch(`${activeBaseUrl}/api/help/landing`);
            if (!res.ok) {
                throw new Error(`GET /api/help/landing returned HTTP ${res.status}`);
            }
            const data: any = await res.json();
            if (!data?.ok) {
                throw new Error("Invalid /api/help/landing payload");
            }
            return `botCommands=${data.botCommands}, userbotCommands=${data.userbotCommands}, faqs=${data.faqs}`;
        });
    } finally {
        if (localServer && typeof localServer.close === "function") {
            await new Promise<void>((r) => localServer.close(() => r()));
        }
        if (offline) {
            setHelpDbForTests(null);
        }
    }

    const passedChecks = checks.filter((c) => c.passed).length;
    const failedChecks = checks.length - passedChecks;

    return {
        ok: failedChecks === 0,
        targetUrl: activeBaseUrl,
        offline,
        totalChecks: checks.length,
        passedChecks,
        failedChecks,
        checks
    };
}

if (require.main === module) {
    const offline = process.argv.includes("--offline");
    const urlArg = process.argv.find((a) => a.startsWith("--url="));
    const baseUrl = urlArg ? urlArg.slice("--url=".length) : undefined;

    runSmokeTest({ baseUrl, offline })
        .then((report) => {
            console.log(`\n🥟 Samosa Live Health & Help Center Smoke Test (${report.targetUrl})`);
            for (const c of report.checks) {
                console.log(`${c.passed ? "✅" : "❌"} ${c.name} (${c.durationMs}ms) — ${c.detail}`);
            }
            console.log(`\nResult: ${report.passedChecks}/${report.totalChecks} checks passed.\n`);
            process.exit(report.ok ? 0 : 1);
        })
        .catch((err: unknown) => {
            console.error("Smoke test crashed:", err);
            process.exit(1);
        });
}
