import http from "http";
import { DependencyHealth, SystemHealthSnapshot } from "../core/common-types";
import { logger } from "../core/logger";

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

    return {
        service: "samosa",
        alive: true,
        ready: !criticalFailed,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
        dependencies
    };
}

export async function startHealthServer(port: number): Promise<http.Server> {
    if (healthServer) {
        return healthServer;
    }

    healthServer = http.createServer(async (req, res) => {
        if (req.url === "/live") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ service: "samosa", alive: true }));
            return;
        }

        const snapshot = await buildHealthSnapshot();
        const statusCode = snapshot.ready ? 200 : 503;

        res.writeHead(statusCode, { "Content-Type": "application/json" });
        res.end(JSON.stringify(snapshot));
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
