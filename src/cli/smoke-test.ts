import http from "http";
import { setHealthProbe, startHealthServer, stopHealthServer } from "../app/health";
import { ENV } from "../config/env";
import { runProductionStartupChecklist } from "../config/startup-check";
import { DependencyHealth, SystemHealthSnapshot } from "../core/common-types";
import { closeAllDatabases, initializeDatabases, probeAllDatabases } from "../data";
import { seedDefaultDocumentation } from "../features/help/seeder/default-docs-seeder";
import { seedHindiTranslations } from "../features/help/seeder/hindi-docs-seeder";
import { setHelpDbForTests } from "../features/help/shared/collections";
import { registerAllFeatures } from "../features/register";

export interface SmokeCheckResult {
    name: string;
    passed: boolean;
    durationMs: number;
    details: string;
}

export interface SmokeSuiteReport {
    ok: boolean;
    mode: "running_instance" | "self_contained_ephemeral" | "offline_simulated";
    baseUrl: string;
    totalChecks: number;
    passedChecks: number;
    failedChecks: number;
    dependencies: DependencyHealth[];
    checks: SmokeCheckResult[];
}

export interface SmokeRunnerOptions {
    baseUrl?: string;
    requireRunning?: boolean;
    offline?: boolean;
    timeoutMs?: number;
}

function createOfflineInMemoryHelpDb() {
    const stores = new Map<string, any[]>();
    const getList = (name: string) => {
        if (!stores.has(name)) stores.set(name, []);
        return stores.get(name)!;
    };

    const matches = (doc: any, filter: any): boolean => {
        if (!filter || Object.keys(filter).length === 0) return true;
        for (const [k, v] of Object.entries(filter)) {
            if (k.startsWith("visibility.")) {
                const sub = k.split(".")[1];
                if (Boolean(doc.visibility?.[sub]) !== Boolean(v)) return false;
                continue;
            }
            const val = doc[k];
            if (v && typeof v === "object" && !(v instanceof RegExp)) {
                const cond = v as any;
                if ("$ne" in cond && val === cond.$ne) return false;
                if ("$in" in cond && !cond.$in.includes(val)) return false;
            } else if (val !== v) {
                return false;
            }
        }
        return true;
    };

    return {
        collection: (name: string) => ({
            findOne: async (filter: any) => getList(name).find((d) => matches(d, filter)) || null,
            insertOne: async (doc: any) => {
                getList(name).push({ ...doc });
                return { insertedId: "id" };
            },
            updateOne: async (filter: any, update: any) => {
                const list = getList(name);
                const idx = list.findIndex((d) => matches(d, filter));
                if (idx >= 0) {
                    if (update.$set) list[idx] = { ...list[idx], ...update.$set };
                    return { modifiedCount: 1 };
                }
                return { modifiedCount: 0 };
            },
            countDocuments: async (filter: any) =>
                getList(name).filter((d) => matches(d, filter)).length,
            find: (filter: any) => {
                let rows = getList(name).filter((d) => matches(d, filter));
                return {
                    sort: (sortSpec: Record<string, number>) => {
                        const keys = Object.keys(sortSpec);
                        rows = [...rows].sort((a, b) => {
                            for (const k of keys) {
                                if (a[k] < b[k]) return -1 * sortSpec[k];
                                if (a[k] > b[k]) return 1 * sortSpec[k];
                            }
                            return 0;
                        });
                        return {
                            limit: (l: number) => ({ toArray: async () => rows.slice(0, l) }),
                            toArray: async () => rows
                        };
                    },
                    limit: (l: number) => ({ toArray: async () => rows.slice(0, l) }),
                    toArray: async () => rows
                };
            }
        })
    } as any;
}

function formatDatabaseDiagnostic(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    if (/EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|ECONNREFUSED|Server selection timed out/i.test(raw)) {
        return `${raw} — Check network connectivity, MongoDB Atlas IP Access List (allow 0.0.0.0/0), and outbound TCP port 27017 access (or run 'npm run smoke -- --offline' to verify the HTTP & Help Center stack locally).`;
    }
    return raw;
}

async function isEndpointReachable(baseUrl: string, timeoutMs = 1500): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(`${baseUrl}/live`, { signal: controller.signal });
        return res.status === 200;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

async function runCheck(
    name: string,
    fn: () => Promise<string>
): Promise<SmokeCheckResult> {
    const start = Date.now();
    try {
        const details = await fn();
        return {
            name,
            passed: true,
            durationMs: Date.now() - start,
            details
        };
    } catch (err: unknown) {
        return {
            name,
            passed: false,
            durationMs: Date.now() - start,
            details: err instanceof Error ? err.message : String(err)
        };
    }
}

export async function runLiveSmokeTests(
    options: SmokeRunnerOptions = {}
): Promise<SmokeSuiteReport> {
    const defaultUrl = `http://127.0.0.1:${ENV.PORT}`;
    const configuredUrl = (
        options.baseUrl ||
        process.env.SMOKE_BASE_URL ||
        defaultUrl
    ).replace(/\/+$/, "");

    const checks: SmokeCheckResult[] = [];
    let dependencies: DependencyHealth[] = [];
    let startedEphemeral = false;
    let activeBaseUrl = configuredUrl;

    // 1. Always verify startup preflight checklist first
    checks.push(
        await runCheck("1. Production Startup Preflight Checklist", async () => {
            const checklist = runProductionStartupChecklist(ENV);
            if (!checklist.ok) {
                throw new Error(`Critical preflight errors: ${checklist.errors.join("; ")}`);
            }
            const warnSummary =
                checklist.warnings.length > 0
                    ? ` (${checklist.warnings.length} optional warning(s))`
                    : " (0 warnings)";
            return `Passed ${checklist.items.length} checks${warnSummary}`;
        })
    );

    const alreadyRunning = options.offline
        ? false
        : await isEndpointReachable(configuredUrl, options.timeoutMs || 1500);
    let mode: "running_instance" | "self_contained_ephemeral" | "offline_simulated" =
        "running_instance";

    if (!alreadyRunning) {
        if (options.requireRunning) {
            checks.push({
                name: "2. Live Server Reachability",
                passed: false,
                durationMs: 0,
                details: `No running Samosa instance reachable at ${configuredUrl} (--require-running set).`
            });
            return {
                ok: false,
                mode: "running_instance",
                baseUrl: configuredUrl,
                totalChecks: checks.length,
                passedChecks: checks.filter((c) => c.passed).length,
                failedChecks: checks.filter((c) => !c.passed).length,
                dependencies: [],
                checks
            };
        }

        registerAllFeatures();

        if (options.offline) {
            mode = "offline_simulated";
            setHelpDbForTests(createOfflineInMemoryHelpDb());
            checks.push(
                await runCheck("2. Offline In-Memory Store Initialization", async () => {
                    return "Initialized simulated in-memory Help Center store (--offline mode)";
                })
            );
        } else {
            mode = "self_contained_ephemeral";
            const dbInitCheck = await runCheck(
                "2. Direct Database Initialization & Migrations",
                async () => {
                    try {
                        await initializeDatabases();
                    } catch (err) {
                        throw new Error(formatDatabaseDiagnostic(err));
                    }
                    const dbHealth = await probeAllDatabases();
                    const configured = dbHealth.filter((d) => d.state !== "UNCONFIGURED");
                    return `Connected ${configured.map((d) => `${d.name}=${d.state}`).join(", ")}`;
                }
            );
            checks.push(dbInitCheck);

            if (!dbInitCheck.passed) {
                await closeAllDatabases().catch(() => {});
                const passedChecks = checks.filter((c) => c.passed).length;
                const failedChecks = checks.filter((c) => !c.passed).length;
                return {
                    ok: false,
                    mode,
                    baseUrl: configuredUrl,
                    totalChecks: checks.length,
                    passedChecks,
                    failedChecks,
                    dependencies: [],
                    checks
                };
            }
        }

        checks.push(
            await runCheck("3. Built-in Documentation Seeder Idempotency", async () => {
                const seedReport = await seedDefaultDocumentation();
                const hiReport = await seedHindiTranslations();
                if (seedReport.unmappedRuntimeCommands.length > 0) {
                    throw new Error(
                        `Unmapped runtime commands found: ${seedReport.unmappedRuntimeCommands.map((u) => u.commandKey).join(", ")}`
                    );
                }
                return `Runtime-verified=${seedReport.implementedRuntimeCommands.length}, SeededNew=${seedReport.seededCommands.length}, HindiSeeded=${hiReport.seededCommands.length}, OwnerPreserved=${seedReport.skippedOwnerEditedCommands.length}`;
            })
        );

        if (options.offline) {
            setHealthProbe(async (): Promise<DependencyHealth[]> => [
                { name: "mongo_primary", state: "HEALTHY", required: true, latencyMs: 1 }
            ]);
        } else {
            setHealthProbe(async (): Promise<DependencyHealth[]> => probeAllDatabases());
        }

        const server: http.Server = await startHealthServer(0);
        const addr = server.address() as { port: number };
        activeBaseUrl = `http://127.0.0.1:${addr.port}`;
        startedEphemeral = true;
    }

    try {
        // HTTP Check A: /live liveness probe
        checks.push(
            await runCheck("HTTP GET /live (Liveness Probe)", async () => {
                const res = await fetch(`${activeBaseUrl}/live`);
                if (res.status !== 200) {
                    throw new Error(`Expected HTTP 200, received ${res.status}`);
                }
                const data = (await res.json()) as { service?: string; alive?: boolean };
                if (data.service !== "samosa" || data.alive !== true) {
                    throw new Error(`Unexpected /live payload: ${JSON.stringify(data)}`);
                }
                return `HTTP 200 alive=true`;
            })
        );

        // HTTP Check B: / full readiness & database dependency health
        checks.push(
            await runCheck("HTTP GET / (Readiness & Database Health)", async () => {
                const res = await fetch(`${activeBaseUrl}/`);
                const snap = (await res.json()) as SystemHealthSnapshot;
                dependencies = snap.dependencies || [];

                if (res.status !== 200 || !snap.ready || !snap.alive) {
                    throw new Error(
                        `Service not ready (HTTP ${res.status}, ready=${snap.ready}): ${JSON.stringify(dependencies)}`
                    );
                }

                const degradedDb = dependencies.filter(
                    (d) =>
                        (d.name.startsWith("mongo_") ||
                            d.name.startsWith("postgres_") ||
                            d.name.startsWith("redis_")) &&
                        (d.state === "DEGRADED" || d.state === "UNAVAILABLE")
                );
                if (degradedDb.length > 0) {
                    throw new Error(
                        `Configured database tier degraded/unavailable: ${degradedDb.map((d) => `${d.name}=${d.state}`).join(", ")}`
                    );
                }

                const activeSummary = dependencies
                    .filter((d) => d.state !== "UNCONFIGURED")
                    .map(
                        (d) =>
                            `${d.name}:${d.state}${d.latencyMs !== undefined ? `(${d.latencyMs}ms)` : ""}`
                    )
                    .join(", ");
                return `HTTP 200 ready=true [${activeSummary}]`;
            })
        );

        // HTTP Check C: /help HTML portal (HEAD + GET)
        checks.push(
            await runCheck("HTTP HEAD & GET /help (Web Help Portal)", async () => {
                const headRes = await fetch(`${activeBaseUrl}/help`, { method: "HEAD" });
                if (headRes.status !== 200) {
                    throw new Error(`HEAD /help returned HTTP ${headRes.status}`);
                }
                const getRes = await fetch(`${activeBaseUrl}/help`);
                if (getRes.status !== 200) {
                    throw new Error(`GET /help returned HTTP ${getRes.status}`);
                }
                const csp = getRes.headers.get("content-security-policy") || "";
                if (!csp.includes("default-src")) {
                    throw new Error("Missing Content-Security-Policy header on /help");
                }
                const html = await getRes.text();
                if (!html.includes("Samosa Help Center")) {
                    throw new Error("Rendered /help HTML missing expected title");
                }
                return `HTTP 200 HTML (${html.length} bytes, CSP active)`;
            })
        );

        // HTTP Check D: /api/help/landing
        checks.push(
            await runCheck("HTTP GET /api/help/landing (Seeded Metrics)", async () => {
                const res = await fetch(`${activeBaseUrl}/api/help/landing`);
                if (res.status !== 200) {
                    throw new Error(`Expected HTTP 200, received ${res.status}`);
                }
                const data = (await res.json()) as {
                    commandCount: number;
                    categoryCount: number;
                    guideCount: number;
                    tutorialCount: number;
                };
                if (data.commandCount < 55 || data.categoryCount < 8) {
                    throw new Error(
                        `Expected >=55 public web commands and >=8 categories, got commands=${data.commandCount}, categories=${data.categoryCount}`
                    );
                }
                const ownerProbe = await fetch(`${activeBaseUrl}/api/help/command/owner`);
                if (ownerProbe.status !== 404) {
                    throw new Error(
                        `SECURITY_LEAK: /api/help/command/owner returned ${ownerProbe.status} instead of 404`
                    );
                }
                return `commands=${data.commandCount}, categories=${data.categoryCount}, guides=${data.guideCount}, tutorials=${data.tutorialCount}`;
            })
        );

        // HTTP Check E: /api/help/search?q=ping
        checks.push(
            await runCheck("HTTP GET /api/help/search?q=ping (Discovery API)", async () => {
                const res = await fetch(`${activeBaseUrl}/api/help/search?q=ping`);
                if (res.status !== 200) {
                    throw new Error(`Expected HTTP 200, received ${res.status}`);
                }
                const data = (await res.json()) as {
                    commands?: Array<{ commandKey: string }>;
                };
                const found = (data.commands || []).some((c) => c.commandKey === "ping");
                if (!found) {
                    throw new Error("Search for 'ping' did not return the 'ping' command");
                }
                return `HTTP 200 matched 'ping' (${data.commands?.length || 0} result(s))`;
            })
        );

        // HTTP Check F: /api/help/tutorial/samosa_quickstart_tutorial + quiz evaluation
        checks.push(
            await runCheck("HTTP GET & POST /api/help/tutorial (Quiz Security & Grading)", async () => {
                const res = await fetch(
                    `${activeBaseUrl}/api/help/tutorial/samosa_quickstart_tutorial`
                );
                if (res.status !== 200) {
                    throw new Error(`Expected HTTP 200, received ${res.status}`);
                }
                const raw = await res.text();
                if (raw.includes("correctOptionId")) {
                    throw new Error("SECURITY_LEAK: correctOptionId exposed in tutorial GET payload");
                }
                const parsed = JSON.parse(raw) as {
                    steps: Array<{ stepId: string; isQuiz?: boolean }>;
                };
                const quizStep = parsed.steps.find((s) => s.isQuiz);
                if (!quizStep) {
                    throw new Error("Expected quiz step in samosa_quickstart_tutorial");
                }

                const gradeRes = await fetch(
                    `${activeBaseUrl}/api/help/tutorial/samosa_quickstart_tutorial/quiz`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ stepId: quizStep.stepId, optionId: "A" })
                    }
                );
                const graded = (await gradeRes.json()) as { correct?: boolean };
                if (gradeRes.status !== 200 || graded.correct !== true) {
                    throw new Error(`Quiz grading failed: ${JSON.stringify(graded)}`);
                }
                return `Answer key redacted; server-side quiz grading verified`;
            })
        );
    } finally {
        if (startedEphemeral) {
            await stopHealthServer();
            if (!options.offline) {
                await closeAllDatabases();
            } else {
                setHelpDbForTests(null);
            }
        }
    }

    const passedChecks = checks.filter((c) => c.passed).length;
    const failedChecks = checks.filter((c) => !c.passed).length;

    return {
        ok: failedChecks === 0,
        mode,
        baseUrl: activeBaseUrl,
        totalChecks: checks.length,
        passedChecks,
        failedChecks,
        dependencies,
        checks
    };
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const jsonMode = args.includes("--json");
    const requireRunning = args.includes("--require-running");
    const offline = args.includes("--offline");
    const urlFlagIdx = args.indexOf("--url");
    const baseUrl = urlFlagIdx >= 0 ? args[urlFlagIdx + 1] : undefined;

    const report = await runLiveSmokeTests({ baseUrl, requireRunning, offline });

    if (jsonMode) {
        process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    } else {
        console.log(`\n🥟 Samosa Live Health & Help Center Smoke Test`);
        console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
        console.log(`• Mode:     ${report.mode}`);
        console.log(`• Target:   ${report.baseUrl}`);
        console.log(`• Summary:  ${report.passedChecks}/${report.totalChecks} checks passed\n`);

        for (const item of report.checks) {
            const badge = item.passed ? "✅ PASS" : "❌ FAIL";
            console.log(`${badge} [${item.durationMs}ms] ${item.name}`);
            console.log(`       ${item.details}`);
        }
        console.log("");
    }

    process.exit(report.ok ? 0 : 1);
}

if (require.main === module) {
    main().catch((err: unknown) => {
        console.error("SMOKE_TEST_FATAL:", err instanceof Error ? err.message : String(err));
        process.exit(1);
    });
}
