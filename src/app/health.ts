import http from "http";
import { DependencyHealth, SystemHealthSnapshot } from "../core/common-types";
import { logger } from "../core/logger";
import { handleWebHelpRequest } from "../features/help/adapters/web/web-help-server";

export type HealthProbe = () => Promise<DependencyHealth[]>;

let healthServer: http.Server | null = null;
let registeredProbe: HealthProbe = async () => [];

export function setHealthProbe(probe: HealthProbe): void {
    registeredProbe = probe;
}

export async function buildHealthSnapshot(): Promise<SystemHealthSnapshot> {
    const dependencies = await registeredProbe().catch((): DependencyHealth[] => []);
    const criticalFailed = dependencies.some(
        (dep) => dep.required && (dep.state === "UNAVAILABLE" || dep.state === "DEGRADED")
    );

    const enriched = dependencies.map((d) => ({ ...d, healthy: d.state === "HEALTHY" || d.state === "UNCONFIGURED", ok: d.state === "HEALTHY" || d.state === "UNCONFIGURED" }));
    return { service: "samosa", alive: true, ok: !criticalFailed, status: !criticalFailed ? "ok" : "degraded", ready: !criticalFailed, uptimeSeconds: Math.floor(process.uptime()), timestamp: new Date().toISOString(), dependencies: enriched } as SystemHealthSnapshot;
}

export async function startHealthServer(port: number): Promise<http.Server> {
    if (healthServer) {
        return healthServer;
    }

    healthServer = http.createServer((req, res) => {
        void (async () => {
            try {
                if (await handleWebHelpRequest(req, res)) {
                    return;
                }

                const pathname = new URL(req.url || "/", "http://localhost").pathname;
                if (pathname === "/live") {
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ service: "samosa", alive: true, ok: true, status: "ok" }));
                    return;
                }

                const snapshot = await buildHealthSnapshot();
                const statusCode = snapshot.ready ? 200 : 503;

                res.writeHead(statusCode, { "Content-Type": "application/json" });
                res.end(JSON.stringify(snapshot));
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err);
                logger.error("health", "http_request_error", {
                    url: req.url || "/",
                    message
                });
                if (!res.headersSent) {
                    res.writeHead(503, { "Content-Type": "application/json" });
                }
                if (!res.writableEnded) {
                    res.end(JSON.stringify({ ok: false, error: "SERVICE_UNAVAILABLE" }));
                }
            }
        })();
    });

    await new Promise<void>((resolve) => {
        healthServer!.listen(port, () => resolve());
    });

    logger.info("health", "server_listening", { port });
    return healthServer;
}

export async function stopHealthServer(): Promise<void> {
    if (!healthServer) return;
    const serverToClose = healthServer;
    healthServer = null;

    await new Promise<void>((resolve) => {
        serverToClose.close(() => resolve());
    });
    logger.info("health", "server_closed");
}
