import dns from "dns";
import { logger } from "../core/logger";

const LOOPBACK_DNS = new Set(["127.0.0.1", "::1", "0.0.0.0", "[::1]"]);
const DEFAULT_FALLBACK_DNS = ["1.1.1.1", "8.8.8.8", "1.0.0.1", "8.8.4.4"];

export interface SrvRecordEntry {
    name: string;
    port: number;
}

export interface SrvTxtLookupResult {
    srvRecords: SrvRecordEntry[];
    txtParams: string;
}

/**
 * On Android/Termux, Node.js c-ares defaults to 127.0.0.1:53 where no local DNS daemon
 * is running. If configured servers are empty or loopback-only, sets reachable resolvers.
 */
export function ensureResolvableDns(
    explicitServersRaw: string = (process.env.DNS_SERVERS || "").trim()
): string[] {
    if (explicitServersRaw) {
        const custom = explicitServersRaw
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        if (custom.length > 0) {
            dns.setServers(custom);
            return dns.getServers();
        }
    }

    const current = dns.getServers();
    const hasNonLoopback = current.some((srv) => !LOOPBACK_DNS.has(srv));
    if (!hasNonLoopback) {
        dns.setServers(DEFAULT_FALLBACK_DNS);
    }

    return dns.getServers();
}

async function queryDohJson(
    endpoint: string,
    name: string,
    type: "SRV" | "TXT",
    timeoutMs = 5000
): Promise<Array<{ data: string }>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const url = `${endpoint}?name=${encodeURIComponent(name)}&type=${type}`;
        const res = await fetch(url, {
            headers: { Accept: "application/dns-json" },
            signal: controller.signal
        });
        if (!res.ok) {
            throw new Error(`DoH HTTP ${res.status}`);
        }
        const json = (await res.json()) as {
            Status?: number;
            Answer?: Array<{ data?: string }>;
        };
        if (json.Status !== 0 || !Array.isArray(json.Answer)) {
            throw new Error(`DoH DNS status ${json.Status ?? "unknown"}`);
        }
        return json.Answer.filter((a): a is { data: string } => typeof a.data === "string");
    } finally {
        clearTimeout(timer);
    }
}

async function lookupSrvAndTxtViaDoh(hostname: string): Promise<SrvTxtLookupResult> {
    const srvName = `_mongodb._tcp.${hostname}`;
    const endpoints = [
        "https://dns.google/resolve",
        "https://cloudflare-dns.com/dns-query"
    ];

    let lastErr: unknown = null;
    for (const ep of endpoints) {
        try {
            const srvAnswers = await queryDohJson(ep, srvName, "SRV");
            const srvRecords: SrvRecordEntry[] = [];
            for (const ans of srvAnswers) {
                // Format: "<priority> <weight> <port> <target>."
                const parts = ans.data.trim().split(/\s+/);
                if (parts.length >= 4) {
                    const port = Number(parts[2]);
                    const target = parts[3].replace(/\.$/, "");
                    if (Number.isInteger(port) && port > 0 && target) {
                        srvRecords.push({ name: target, port });
                    }
                }
            }
            if (srvRecords.length === 0) {
                throw new Error("No SRV records returned");
            }

            let txtParams = "";
            try {
                const txtAnswers = await queryDohJson(ep, hostname, "TXT");
                txtParams = txtAnswers
                    .map((a) => a.data.replace(/^"|"$/g, "").trim())
                    .join("&");
            } catch {
                // TXT record is optional in MongoDB SRV spec
            }

            return { srvRecords, txtParams };
        } catch (err) {
            lastErr = err;
        }
    }

    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || "DoH SRV lookup failed"));
}

async function lookupSrvAndTxtNative(hostname: string, timeoutMs = 2500): Promise<SrvTxtLookupResult> {
    ensureResolvableDns();
    const srvName = `_mongodb._tcp.${hostname}`;

    const withTimeout = <T>(promise: Promise<T>): Promise<T> =>
        new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("NATIVE_DNS_SRV_TIMEOUT")), timeoutMs);
            promise.then(
                (val) => {
                    clearTimeout(timer);
                    resolve(val);
                },
                (err) => {
                    clearTimeout(timer);
                    reject(err);
                }
            );
        });

    const rawSrv = await withTimeout(dns.promises.resolveSrv(srvName));
    const srvRecords = rawSrv.map((r) => ({
        name: r.name.replace(/\.$/, ""),
        port: r.port
    }));

    let txtParams = "";
    try {
        const rawTxt = await withTimeout(dns.promises.resolveTxt(hostname));
        txtParams = rawTxt.map((chunks) => chunks.join("")).join("&");
    } catch {
        // Optional TXT record
    }

    return { srvRecords, txtParams };
}

/**
 * Expands `mongodb+srv://` URIs into standard `mongodb://host1:port,host2:port/...` URIs.
 * Uses native DNS SRV/TXT first, automatically falling back to DNS-over-HTTPS (port 443)
 * when raw UDP port 53 is blocked (such as on Android/Termux mobile networks).
 */
export async function resolveMongoSrvUri(
    uri: string,
    customResolver?: (hostname: string) => Promise<SrvTxtLookupResult>
): Promise<string> {
    if (!uri.startsWith("mongodb+srv://")) {
        return uri;
    }

    const parsed = new URL(uri);
    const hostname = parsed.hostname;
    if (!hostname) {
        return uri;
    }

    let lookup: SrvTxtLookupResult;
    if (customResolver) {
        lookup = await customResolver(hostname);
    } else {
        try {
            lookup = await lookupSrvAndTxtNative(hostname);
        } catch {
            lookup = await lookupSrvAndTxtViaDoh(hostname);
            logger.info("dns", "resolved_mongodb_srv_via_doh", {
                cluster: hostname,
                shards: lookup.srvRecords.length
            });
        }
    }

    if (!lookup.srvRecords.length) {
        return uri;
    }

    const mergedParams = new URLSearchParams();
    if (lookup.txtParams) {
        const txtSearch = new URLSearchParams(lookup.txtParams);
        for (const [k, v] of txtSearch.entries()) {
            mergedParams.set(k, v);
        }
    }
    for (const [k, v] of parsed.searchParams.entries()) {
        mergedParams.set(k, v);
    }
    if (!mergedParams.has("tls") && !mergedParams.has("ssl")) {
        mergedParams.set("tls", "true");
    }

    const authPart = parsed.username
        ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ""}@`
        : "";
    const hostList = lookup.srvRecords.map((r) => `${r.name}:${r.port}`).join(",");
    const dbPath = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "/";
    const queryStr = mergedParams.toString();

    return `mongodb://${authPart}${hostList}${dbPath}${queryStr ? `?${queryStr}` : ""}`;
}
