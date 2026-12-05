import crypto from "crypto";
import { logger } from "../../../core/logger";
import { getHelpCollections } from "../shared/collections";
import { HelpAuditLogDoc } from "../shared/types";

const fallbackAuditRing: HelpAuditLogDoc[] = [];

export class HelpAuditService {
    public async record(params: {
        actorId: string;
        actorName: string;
        action: string;
        entityType: string;
        entityId: string;
        summary: string;
    }): Promise<HelpAuditLogDoc> {
        const entry: HelpAuditLogDoc = {
            auditId: crypto.randomUUID(),
            actorId: String(params.actorId || "system"),
            actorName: String(params.actorName || "Owner"),
            action: params.action,
            entityType: params.entityType,
            entityId: params.entityId,
            summary: params.summary,
            createdAt: new Date()
        };

        try {
            await getHelpCollections().auditLogs.insertOne(entry);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            logger.warn("help_audit", "mongo_insert_fallback", { message });
            fallbackAuditRing.unshift(entry);
            if (fallbackAuditRing.length > 100) {
                fallbackAuditRing.pop();
            }
        }

        return entry;
    }

    public async listRecent(limit = 15, offset = 0): Promise<HelpAuditLogDoc[]> {
        try {
            return await getHelpCollections()
                .auditLogs.find({})
                .sort({ createdAt: -1 })
                .skip(Math.max(0, offset))
                .limit(Math.max(1, Math.min(50, limit)))
                .toArray();
        } catch {
            return fallbackAuditRing.slice(offset, offset + limit);
        }
    }

    public clearFallbackForTests(): void {
        fallbackAuditRing.length = 0;
    }
}

export const HelpAudit = new HelpAuditService();
