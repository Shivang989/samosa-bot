import { ChildProcess, spawn, spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { ENV } from "../config/env";
import { RotatingLogWriter } from "./log-rotator";

export interface SupervisorPaths {
    rootDir: string;
    runtimeDir: string;
    logsDir: string;
    stateFile: string;
    outLogFile: string;
    errLogFile: string;
    supervisorLogFile: string;
}

export interface SupervisorState {
    status: "STARTING" | "RUNNING" | "RESTARTING" | "STOPPED";
    supervisorPid: number;
    workerPid: number | null;
    command: string;
    args: string[];
    startedAt: string;
    lastWorkerStartAt: string | null;
    restartCount: number;
    lastExitCode: number | null;
    lastExitSignal: string | null;
    lastRestartReason: string | null;
    wakeLockActive: boolean;
}

export interface SupervisorConfig {
    paths?: SupervisorPaths;
    command?: string;
    args?: string[];
    healthUrl?: string;
    maxMemoryMb?: number;
    maxLogBytes?: number;
    maxLogFiles?: number;
    minBackoffMs?: number;
    maxBackoffMs?: number;
    stableResetMs?: number;
    healthCheckIntervalMs?: number;
    enableWakeLock?: boolean;
}

export function resolveSupervisorPaths(rootDir: string = process.cwd()): SupervisorPaths {
    const absRoot = path.resolve(rootDir);
    const runtimeDir = path.join(absRoot, ".samosa-runtime");
    const logsDir = path.join(absRoot, "logs");
    return {
        rootDir: absRoot,
        runtimeDir,
        logsDir,
        stateFile: path.join(runtimeDir, "supervisor.json"),
        outLogFile: path.join(logsDir, "samosa.out.log"),
        errLogFile: path.join(logsDir, "samosa.err.log"),
        supervisorLogFile: path.join(logsDir, "supervisor.log")
    };
}

export function computeRestartBackoffMs(
    consecutiveFailures: number,
    minBackoffMs = 1000,
    maxBackoffMs = 30000
): number {
    const attempt = Math.max(0, consecutiveFailures - 1);
    const raw = minBackoffMs * Math.pow(2, Math.min(attempt, 6));
    return Math.min(maxBackoffMs, raw);
}

export function isProcessAlive(pid: number | null | undefined): boolean {
    if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

export function readProcessRssMb(pid: number | null | undefined): number | null {
    if (!pid || !Number.isInteger(pid) || pid <= 0) return null;
    try {
        const statusPath = `/proc/${pid}/status`;
        if (fs.existsSync(statusPath)) {
            const content = fs.readFileSync(statusPath, "utf8");
            const match = content.match(/^VmRSS:\s+(\d+)\s+kB/m);
            if (match) {
                return Math.round((Number(match[1]) / 1024) * 10) / 10;
            }
        }
    } catch {
        // Fallback below
    }

    try {
        const res = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], {
            encoding: "utf8",
            timeout: 1000
        });
        const kb = Number(String(res.stdout || "").trim());
        if (Number.isFinite(kb) && kb > 0) {
            return Math.round((kb / 1024) * 10) / 10;
        }
    } catch {
        // Ignore on unsupported platforms
    }
    return null;
}

function tryTermuxWakeLock(acquire: boolean): boolean {
    if (process.env.SAMOSA_DISABLE_WAKELOCK === "1") return false;
    const bin = acquire ? "termux-wake-lock" : "termux-wake-unlock";
    try {
        const res = spawnSync(bin, [], { timeout: 2000, stdio: "ignore" });
        return res.status === 0;
    } catch {
        return false;
    }
}

async function probeHttpLive(url: string, timeoutMs = 1500): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { signal: controller.signal });
        return res.status === 200;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

export function detectExternalSupervisorConflict(
    paths: SupervisorPaths = resolveSupervisorPaths(),
    port: number = ENV.PORT
): string | null {
    // 1. Check if PM2 is managing a samosa-bot instance
    try {
        const pm2Res = spawnSync("pm2", ["jlist"], { encoding: "utf8", timeout: 2000 });
        if (pm2Res.status === 0 && pm2Res.stdout) {
            const list = JSON.parse(pm2Res.stdout);
            if (Array.isArray(list)) {
                const activePm2 = list.find(
                    (app: any) =>
                        app?.name === "samosa-bot" &&
                        app?.pm2_env?.status === "online" &&
                        isProcessAlive(app?.pid)
                );
                if (activePm2) {
                    return `PM2 app "samosa-bot" (PID ${activePm2.pid}) is already running. Stop it with "pm2 stop samosa-bot" before starting the native supervisor.`;
                }
            }
        }
    } catch {
        // pm2 not installed or daemon not running
    }

    // 2. Check if another process already owns our state file or TCP port
    const existing = readState(paths.stateFile);
    if (existing && !isProcessAlive(existing.supervisorPid) && existing.workerPid && isProcessAlive(existing.workerPid)) {
        // Reap orphaned worker from a dead supervisor
        try {
            process.kill(existing.workerPid, "SIGTERM");
        } catch {}
    }

    return null;
}

function readState(stateFile: string): SupervisorState | null {
    try {
        if (!fs.existsSync(stateFile)) return null;
        return JSON.parse(fs.readFileSync(stateFile, "utf8")) as SupervisorState;
    } catch {
        return null;
    }
}

function writeState(stateFile: string, state: SupervisorState): void {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, stateFile);
}

/**
 * Runs the foreground supervisor daemon loop (invoked in detached mode by `start`).
 */
export async function runSupervisorDaemon(config: SupervisorConfig = {}): Promise<void> {
    const paths = config.paths || resolveSupervisorPaths();
    fs.mkdirSync(paths.runtimeDir, { recursive: true });
    fs.mkdirSync(paths.logsDir, { recursive: true });

    const command = config.command || process.execPath;
    const args = config.args || ["--expose-gc", path.join(paths.rootDir, "dist", "index.js")];
    const maxMemoryMb = config.maxMemoryMb ?? Number(process.env.SAMOSA_MAX_MEMORY_MB || 380);
    const maxLogBytes =
        config.maxLogBytes ?? Number(process.env.SAMOSA_LOG_MAX_BYTES || 5 * 1024 * 1024);
    const maxLogFiles = config.maxLogFiles ?? Number(process.env.SAMOSA_LOG_MAX_FILES || 5);
    const minBackoffMs = config.minBackoffMs ?? 1000;
    const maxBackoffMs = config.maxBackoffMs ?? 30000;
    const stableResetMs = config.stableResetMs ?? 30000;
    const healthCheckIntervalMs = config.healthCheckIntervalMs ?? 15000;
    const healthUrl =
        config.healthUrl !== undefined
            ? config.healthUrl
            : `http://127.0.0.1:${ENV.PORT}/live`;

    const outWriter = new RotatingLogWriter({
        filePath: paths.outLogFile,
        maxBytes: maxLogBytes,
        maxFiles: maxLogFiles,
        redact: true
    });
    const errWriter = new RotatingLogWriter({
        filePath: paths.errLogFile,
        maxBytes: maxLogBytes,
        maxFiles: maxLogFiles,
        redact: true
    });
    const supWriter = new RotatingLogWriter({
        filePath: paths.supervisorLogFile,
        maxBytes: maxLogBytes,
        maxFiles: maxLogFiles,
        redact: true
    });

    const logSup = (event: string, meta?: Record<string, unknown>) => {
        supWriter.writeLine(
            JSON.stringify({
                ts: new Date().toISOString(),
                service: "samosa-supervisor",
                event,
                ...(meta ? { meta } : {})
            })
        );
    };

    const wakeLockActive =
        config.enableWakeLock !== false ? tryTermuxWakeLock(true) : false;

    const state: SupervisorState = {
        status: "STARTING",
        supervisorPid: process.pid,
        workerPid: null,
        command,
        args,
        startedAt: new Date().toISOString(),
        lastWorkerStartAt: null,
        restartCount: 0,
        lastExitCode: null,
        lastExitSignal: null,
        lastRestartReason: null,
        wakeLockActive
    };
    writeState(paths.stateFile, state);
    logSup("supervisor_started", {
        supervisorPid: process.pid,
        command,
        args,
        maxMemoryMb,
        wakeLockActive
    });

    let child: ChildProcess | null = null;
    let stopping = false;
    let consecutiveFailures = 0;
    let lastSpawnEpoch = 0;
    let consecutiveHealthFailures = 0;
    let pendingRestartTimer: NodeJS.Timeout | null = null;

    const spawnWorker = () => {
        if (stopping) return;

        lastSpawnEpoch = Date.now();
        consecutiveHealthFailures = 0;

        const spawned = spawn(command, args, {
            cwd: paths.rootDir,
            env: {
                ...process.env,
                SAMOSA_SUPERVISED: "1"
            },
            stdio: ["ignore", "pipe", "pipe"]
        });

        child = spawned;
        state.status = "RUNNING";
        state.workerPid = spawned.pid ?? null;
        state.lastWorkerStartAt = new Date().toISOString();
        writeState(paths.stateFile, state);

        logSup("worker_spawned", {
            workerPid: spawned.pid,
            restartCount: state.restartCount
        });

        spawned.stdout?.on("data", (chunk: Buffer) => outWriter.write(chunk));
        spawned.stderr?.on("data", (chunk: Buffer) => errWriter.write(chunk));

        spawned.on("exit", (code, signal) => {
            if (child?.pid === spawned.pid) {
                child = null;
            }
            state.workerPid = null;
            state.lastExitCode = code;
            state.lastExitSignal = signal;

            if (stopping) {
                state.status = "STOPPED";
                writeState(paths.stateFile, state);
                return;
            }

            const ranForMs = Date.now() - lastSpawnEpoch;
            if (ranForMs >= stableResetMs) {
                consecutiveFailures = 1;
            } else {
                consecutiveFailures += 1;
            }

            const delayMs = computeRestartBackoffMs(
                consecutiveFailures,
                minBackoffMs,
                maxBackoffMs
            );
            state.status = "RESTARTING";
            state.restartCount += 1;
            state.lastRestartReason = signal
                ? `SIGNAL_${signal}`
                : `EXIT_CODE_${code ?? "UNKNOWN"}`;
            writeState(paths.stateFile, state);

            logSup("worker_crashed_scheduling_restart", {
                code,
                signal,
                ranForMs,
                restartCount: state.restartCount,
                backoffMs: delayMs
            });

            pendingRestartTimer = setTimeout(() => {
                pendingRestartTimer = null;
                spawnWorker();
            }, delayMs);
        });
    };

    const watchdogTimer = setInterval(() => {
        void (async () => {
            if (stopping || !child || !child.pid) return;

            // 1. Memory RSS watchdog
            const rssMb = readProcessRssMb(child.pid);
            if (rssMb !== null && rssMb > maxMemoryMb) {
                logSup("memory_threshold_exceeded_restarting", {
                    workerPid: child.pid,
                    rssMb,
                    maxMemoryMb
                });
                state.lastRestartReason = `MEMORY_${rssMb}MB>${maxMemoryMb}MB`;
                writeState(paths.stateFile, state);
                child.kill("SIGTERM");
                return;
            }

            // 2. HTTP /live liveness watchdog (after initial boot grace period)
            if (healthUrl && Date.now() - lastSpawnEpoch > Math.max(healthCheckIntervalMs, 15000)) {
                const alive = await probeHttpLive(healthUrl, 1500);
                if (alive) {
                    consecutiveHealthFailures = 0;
                } else {
                    consecutiveHealthFailures += 1;
                    logSup("health_probe_missed", {
                        workerPid: child.pid,
                        consecutiveHealthFailures,
                        healthUrl
                    });
                    if (consecutiveHealthFailures >= 3) {
                        logSup("health_watchdog_restarting_unresponsive_worker", {
                            workerPid: child.pid
                        });
                        state.lastRestartReason = "HEALTH_PROBE_TIMEOUT";
                        writeState(paths.stateFile, state);
                        child.kill("SIGTERM");
                    }
                }
            }
        })();
    }, healthCheckIntervalMs);

    const gracefulShutdown = async (sig: string) => {
        if (stopping) return;
        stopping = true;
        clearInterval(watchdogTimer);
        if (pendingRestartTimer) {
            clearTimeout(pendingRestartTimer);
            pendingRestartTimer = null;
        }

        logSup("supervisor_stopping", { signal: sig, workerPid: child?.pid ?? null });

        if (child && child.pid && isProcessAlive(child.pid)) {
            const targetChild = child;
            targetChild.kill("SIGTERM");

            await new Promise<void>((resolve) => {
                const forceTimer = setTimeout(() => {
                    if (targetChild.pid && isProcessAlive(targetChild.pid)) {
                        targetChild.kill("SIGKILL");
                    }
                    resolve();
                }, 6000);

                targetChild.once("exit", () => {
                    clearTimeout(forceTimer);
                    resolve();
                });
            });
        }

        if (wakeLockActive) {
            tryTermuxWakeLock(false);
        }

        state.status = "STOPPED";
        state.workerPid = null;
        writeState(paths.stateFile, state);
        logSup("supervisor_stopped", { signal: sig });
        process.exit(0);
    };

    process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
    process.on("SIGINT", () => void gracefulShutdown("SIGINT"));

    spawnWorker();
}

export async function startSupervisedService(
    config: SupervisorConfig = {}
): Promise<SupervisorState> {
    const paths = config.paths || resolveSupervisorPaths();
    fs.mkdirSync(paths.runtimeDir, { recursive: true });
    fs.mkdirSync(paths.logsDir, { recursive: true });

    const existing = readState(paths.stateFile);
    if (existing && isProcessAlive(existing.supervisorPid)) {
        return existing;
    }

    if (!config.command) {
        const conflict = detectExternalSupervisorConflict(paths);
        if (conflict) {
            throw new Error(`SUPERVISOR_CONFLICT: ${conflict}`);
        }
        const portAlreadyBound = await probeHttpLive(`http://127.0.0.1:${ENV.PORT}/live`, 800);
        if (portAlreadyBound) {
            throw new Error(
                `SUPERVISOR_CONFLICT: Port ${ENV.PORT} is already serving /live from another process. Stop the existing instance before starting the native supervisor.`
            );
        }
    }

    const entryDist = path.join(paths.rootDir, "dist", "index.js");
    if (!config.command && !fs.existsSync(entryDist)) {
        throw new Error("dist/index.js not found. Run 'npm run build' before starting the service.");
    }

    const supervisorScript = __filename;
    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (config.command) childEnv.SAMOSA_SUP_CMD = config.command;
    if (config.args) childEnv.SAMOSA_SUP_ARGS = JSON.stringify(config.args);
    if (config.healthUrl !== undefined) childEnv.SAMOSA_SUP_HEALTH_URL = config.healthUrl;
    if (config.minBackoffMs !== undefined)
        childEnv.SAMOSA_SUP_MIN_BACKOFF_MS = String(config.minBackoffMs);
    if (config.maxBackoffMs !== undefined)
        childEnv.SAMOSA_SUP_MAX_BACKOFF_MS = String(config.maxBackoffMs);
    if (config.healthCheckIntervalMs !== undefined)
        childEnv.SAMOSA_SUP_HEALTH_INTERVAL_MS = String(config.healthCheckIntervalMs);
    if (config.enableWakeLock === false) childEnv.SAMOSA_DISABLE_WAKELOCK = "1";

    const daemon = spawn(process.execPath, [supervisorScript, "__daemon__", paths.rootDir], {
        cwd: paths.rootDir,
        detached: true,
        stdio: "ignore",
        env: childEnv
    });
    daemon.unref();

    // Wait up to 8 seconds for supervisor state & worker PID to come online
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150));
        const st = readState(paths.stateFile);
        if (st && isProcessAlive(st.supervisorPid) && st.workerPid && isProcessAlive(st.workerPid)) {
            return st;
        }
    }

    const finalState = readState(paths.stateFile);
    if (!finalState || !isProcessAlive(finalState.supervisorPid)) {
        throw new Error(
            `Supervisor failed to stay running. Inspect ${paths.errLogFile} and ${paths.supervisorLogFile}.`
        );
    }
    return finalState;
}

export async function stopSupervisedService(
    paths: SupervisorPaths = resolveSupervisorPaths()
): Promise<{ stopped: boolean; previousPid: number | null }> {
    const state = readState(paths.stateFile);
    if (!state || !isProcessAlive(state.supervisorPid)) {
        if (state && state.status !== "STOPPED") {
            state.status = "STOPPED";
            state.workerPid = null;
            writeState(paths.stateFile, state);
        }
        return { stopped: false, previousPid: state?.supervisorPid ?? null };
    }

    const supPid = state.supervisorPid;
    process.kill(supPid, "SIGTERM");

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
        if (!isProcessAlive(supPid)) {
            return { stopped: true, previousPid: supPid };
        }
        await new Promise((r) => setTimeout(r, 150));
    }

    // Force cleanup if still alive
    try {
        if (state.workerPid && isProcessAlive(state.workerPid)) {
            process.kill(state.workerPid, "SIGKILL");
        }
        process.kill(supPid, "SIGKILL");
    } catch {}

    return { stopped: true, previousPid: supPid };
}

export async function getSupervisedStatus(
    paths: SupervisorPaths = resolveSupervisorPaths()
): Promise<{
    running: boolean;
    httpLive: boolean;
    workerRssMb: number | null;
    state: SupervisorState | null;
}> {
    const state = readState(paths.stateFile);
    const supAlive = Boolean(state && isProcessAlive(state.supervisorPid));
    const workerAlive = Boolean(state && isProcessAlive(state.workerPid));
    const httpLive = await probeHttpLive(`http://127.0.0.1:${ENV.PORT}/live`, 1200);
    const workerRssMb = workerAlive ? readProcessRssMb(state?.workerPid) : null;

    return {
        running: supAlive && workerAlive,
        httpLive,
        workerRssMb,
        state
    };
}

/**
 * End-to-end automated recovery drill:
 * Spawns a supervised dummy HTTP worker in an isolated temp runtime directory,
 * verifies HTTP /live passes, kills the worker with SIGKILL (simulating an abrupt OOM/crash),
 * verifies the supervisor automatically respawns the worker within backoff window,
 * verifies HTTP /live recovers, and cleans up all test processes and temp files.
 */
export async function runSupervisorRecoveryDrill(): Promise<{
    ok: boolean;
    initialWorkerPid: number;
    recoveredWorkerPid: number;
    recoveryDurationMs: number;
    restartCount: number;
}> {
    const tmpRoot = fs.mkdtempSync(path.join(osTmpDir(), "samosa-sup-drill-"));
    const testPaths = resolveSupervisorPaths(tmpRoot);
    const portFile = path.join(testPaths.runtimeDir, "worker.port");

    const workerScript = path.join(tmpRoot, "mock-worker.js");
    fs.writeFileSync(
        workerScript,
        `
const http = require("http");
const fs = require("fs");
const srv = http.createServer((req, res) => {
  if (req.url === "/live") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ service: "samosa", alive: true, pid: process.pid }));
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(0, "127.0.0.1", () => {
  fs.writeFileSync(${JSON.stringify(portFile)}, String(srv.address().port));
  console.log("MOCK_WORKER_READY pid=" + process.pid);
});
process.on("SIGTERM", () => {
  srv.close(() => process.exit(0));
});
`,
        "utf8"
    );

    try {
        const started = await startSupervisedService({
            paths: testPaths,
            command: process.execPath,
            args: [workerScript],
            healthUrl: "",
            minBackoffMs: 250,
            maxBackoffMs: 1000,
            healthCheckIntervalMs: 5000,
            enableWakeLock: false
        });

        const initialWorkerPid = started.workerPid!;
        if (!initialWorkerPid || !isProcessAlive(initialWorkerPid)) {
            throw new Error("Initial supervised worker did not start");
        }

        // Wait for port file and verify HTTP /live
        let initialPort = 0;
        const portDeadline = Date.now() + 3000;
        while (Date.now() < portDeadline) {
            if (fs.existsSync(portFile)) {
                initialPort = Number(fs.readFileSync(portFile, "utf8").trim());
                if (initialPort > 0) break;
            }
            await new Promise((r) => setTimeout(r, 80));
        }
        if (!initialPort || !(await probeHttpLive(`http://127.0.0.1:${initialPort}/live`, 1000))) {
            throw new Error("Initial supervised worker failed HTTP /live check");
        }

        // Inject abrupt crash via SIGKILL
        fs.rmSync(portFile, { force: true });
        const crashStart = Date.now();
        process.kill(initialWorkerPid, "SIGKILL");

        // Wait for supervisor to detect crash and respawn a new worker PID
        let recoveredWorkerPid = 0;
        let restartCount = 0;
        const recoverDeadline = Date.now() + 6000;
        while (Date.now() < recoverDeadline) {
            await new Promise((r) => setTimeout(r, 120));
            const st = readState(testPaths.stateFile);
            if (
                st &&
                st.restartCount >= 1 &&
                st.workerPid &&
                st.workerPid !== initialWorkerPid &&
                isProcessAlive(st.workerPid) &&
                fs.existsSync(portFile)
            ) {
                const newPort = Number(fs.readFileSync(portFile, "utf8").trim());
                if (newPort > 0 && (await probeHttpLive(`http://127.0.0.1:${newPort}/live`, 1000))) {
                    recoveredWorkerPid = st.workerPid;
                    restartCount = st.restartCount;
                    break;
                }
            }
        }

        if (!recoveredWorkerPid) {
            throw new Error("Supervisor did not recover crashed worker within 6000ms");
        }

        const recoveryDurationMs = Date.now() - crashStart;
        return {
            ok: true,
            initialWorkerPid,
            recoveredWorkerPid,
            recoveryDurationMs,
            restartCount
        };
    } finally {
        await stopSupervisedService(testPaths).catch(() => {});
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
}

function osTmpDir(): string {
    return process.env.TMPDIR || "/tmp";
}

async function main(): Promise<void> {
    const [action, arg1] = process.argv.slice(2);

    if (action === "__daemon__") {
        const paths = resolveSupervisorPaths(arg1 || process.cwd());
        const customArgs = process.env.SAMOSA_SUP_ARGS
            ? (JSON.parse(process.env.SAMOSA_SUP_ARGS) as string[])
            : undefined;
        await runSupervisorDaemon({
            paths,
            command: process.env.SAMOSA_SUP_CMD || undefined,
            args: customArgs,
            healthUrl:
                process.env.SAMOSA_SUP_HEALTH_URL !== undefined
                    ? process.env.SAMOSA_SUP_HEALTH_URL
                    : undefined,
            minBackoffMs: process.env.SAMOSA_SUP_MIN_BACKOFF_MS
                ? Number(process.env.SAMOSA_SUP_MIN_BACKOFF_MS)
                : undefined,
            maxBackoffMs: process.env.SAMOSA_SUP_MAX_BACKOFF_MS
                ? Number(process.env.SAMOSA_SUP_MAX_BACKOFF_MS)
                : undefined,
            healthCheckIntervalMs: process.env.SAMOSA_SUP_HEALTH_INTERVAL_MS
                ? Number(process.env.SAMOSA_SUP_HEALTH_INTERVAL_MS)
                : undefined,
            enableWakeLock: process.env.SAMOSA_DISABLE_WAKELOCK !== "1"
        });
        return;
    }

    const paths = resolveSupervisorPaths();

    if (action === "start") {
        const st = await startSupervisedService({ paths });
        console.log(`✅ Samosa Supervisor running`);
        console.log(`   • Supervisor PID: ${st.supervisorPid}`);
        console.log(`   • Worker PID:     ${st.workerPid}`);
        console.log(`   • Wake-Lock:      ${st.wakeLockActive ? "ACTIVE" : "NOT_ACQUIRED"}`);
        console.log(`   • Logs:           ${paths.outLogFile}`);
        return;
    }

    if (action === "stop") {
        const res = await stopSupervisedService(paths);
        console.log(
            res.stopped
                ? `🛑 Stopped Samosa Supervisor (PID ${res.previousPid})`
                : `ℹ️ Samosa Supervisor was not running`
        );
        return;
    }

    if (action === "restart") {
        await stopSupervisedService(paths);
        const st = await startSupervisedService({ paths });
        console.log(
            `🔄 Restarted Samosa Supervisor (Supervisor PID ${st.supervisorPid}, Worker PID ${st.workerPid})`
        );
        return;
    }

    if (action === "status") {
        const st = await getSupervisedStatus(paths);
        console.log(`\n🥟 Samosa Process Supervisor Status`);
        console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
        console.log(`• Running:        ${st.running ? "YES" : "NO"}`);
        console.log(`• HTTP /live:     ${st.httpLive ? "200 OK" : "UNREACHABLE"}`);
        console.log(`• Supervisor PID: ${st.state?.supervisorPid ?? "N/A"}`);
        console.log(`• Worker PID:     ${st.state?.workerPid ?? "N/A"}`);
        console.log(`• Worker RSS:     ${st.workerRssMb !== null ? `${st.workerRssMb} MB` : "N/A"}`);
        console.log(`• Restarts:       ${st.state?.restartCount ?? 0}`);
        console.log(`• Wake-Lock:      ${st.state?.wakeLockActive ? "ACTIVE" : "INACTIVE"}`);
        console.log(`• Last Reason:    ${st.state?.lastRestartReason ?? "None"}\n`);
        return;
    }

    if (action === "logs") {
        const lineCount = Number(arg1 || 40);
        for (const file of [paths.supervisorLogFile, paths.outLogFile, paths.errLogFile]) {
            if (fs.existsSync(file)) {
                const lines = fs.readFileSync(file, "utf8").trim().split("\n");
                console.log(`=== ${path.basename(file)} (last ${Math.min(lineCount, lines.length)} lines) ===`);
                console.log(lines.slice(-lineCount).join("\n"));
            }
        }
        return;
    }

    if (action === "recover-test") {
        const drill = await runSupervisorRecoveryDrill();
        console.log(`\n🛡️ Samosa Supervisor Crash-Recovery Verification Drill`);
        console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
        console.log(`✅ PASS — Automatic crash detection & respawn verified`);
        console.log(`   • Initial Worker PID:   ${drill.initialWorkerPid} (killed with SIGKILL)`);
        console.log(`   • Recovered Worker PID: ${drill.recoveredWorkerPid}`);
        console.log(`   • Recovery Latency:     ${drill.recoveryDurationMs}ms`);
        console.log(`   • Restart Counter:      ${drill.restartCount}\n`);
        return;
    }

    console.log(
        "Usage: node dist/cli/supervisor.js <start|stop|restart|status|logs|recover-test>"
    );
    process.exit(1);
}

if (require.main === module) {
    main().catch((err: unknown) => {
        console.error("SUPERVISOR_ERROR:", err instanceof Error ? err.message : String(err));
        process.exit(1);
    });
}
