import { ENV } from "../../../config/env";
import { AuthorizationError } from "../../../core/errors";
import { PostgresStore } from "../../../data/postgres/client";
import { ALL_HELP_PERMISSIONS, HelpPermission } from "../shared/types";

const inMemoryFallbackGrants = new Map<string, Set<HelpPermission>>();

export function isRootOwner(userId: string): boolean {
    const cleanId = String(userId || "").trim();
    return Boolean(cleanId && ENV.OWNER_IDS.includes(cleanId));
}

export class HelpPermissionsService {
    public async getUserPermissions(userId: string): Promise<HelpPermission[]> {
        const cleanId = String(userId || "").trim();
        if (!cleanId) return [];
        if (isRootOwner(cleanId)) {
            return [...ALL_HELP_PERMISSIONS];
        }

        if (PostgresStore.isPrimaryReady()) {
            try {
                const res = await PostgresStore.query<{ permission: string }>(
                    `SELECT permission FROM help_admin_permissions WHERE user_id = $1`,
                    [cleanId]
                );
                return res.rows
                    .map((r) => r.permission as HelpPermission)
                    .filter((p) => ALL_HELP_PERMISSIONS.includes(p));
            } catch {}
        }

        return Array.from(inMemoryFallbackGrants.get(cleanId) || []);
    }

    public async hasPermission(userId: string, permission: HelpPermission): Promise<boolean> {
        if (isRootOwner(userId)) return true;
        const perms = await this.getUserPermissions(userId);
        return perms.includes(permission);
    }

    public async hasAnyDocAdminPermission(userId: string): Promise<boolean> {
        if (isRootOwner(userId)) return true;
        const perms = await this.getUserPermissions(userId);
        return perms.length > 0;
    }

    public async requirePermission(userId: string, permission: HelpPermission): Promise<void> {
        const allowed = await this.hasPermission(userId, permission);
        if (!allowed) {
            throw new AuthorizationError(`Missing required documentation permission: ${permission}`);
        }
    }

    public async grantPermission(
        actorId: string,
        targetUserId: string,
        permission: HelpPermission
    ): Promise<void> {
        const cleanActor = String(actorId || "").trim();
        const cleanTarget = String(targetUserId || "").trim();
        if (!cleanTarget || !/^\d+$/.test(cleanTarget)) {
            throw new Error("Invalid target Telegram user ID.");
        }
        if (cleanActor === cleanTarget && !isRootOwner(cleanActor)) {
            throw new AuthorizationError("Admins cannot grant additional permissions to themselves.");
        }
        await this.requirePermission(cleanActor, "help.permission.manage");

        if (PostgresStore.isPrimaryReady()) {
            await PostgresStore.query(
                `INSERT INTO help_admin_permissions (user_id, permission, granted_by, granted_at)
                 VALUES ($1, $2, $3, NOW())
                 ON CONFLICT (user_id, permission) DO UPDATE
                 SET granted_by = EXCLUDED.granted_by, granted_at = NOW()`,
                [cleanTarget, permission, cleanActor]
            );
            return;
        }

        const set = inMemoryFallbackGrants.get(cleanTarget) || new Set<HelpPermission>();
        set.add(permission);
        inMemoryFallbackGrants.set(cleanTarget, set);
    }

    public async revokePermission(
        actorId: string,
        targetUserId: string,
        permission: HelpPermission
    ): Promise<void> {
        const cleanActor = String(actorId || "").trim();
        const cleanTarget = String(targetUserId || "").trim();
        if (isRootOwner(cleanTarget)) {
            throw new AuthorizationError("Root owner permissions cannot be revoked.");
        }
        await this.requirePermission(cleanActor, "help.permission.manage");

        if (PostgresStore.isPrimaryReady()) {
            await PostgresStore.query(
                `DELETE FROM help_admin_permissions WHERE user_id = $1 AND permission = $2`,
                [cleanTarget, permission]
            );
            return;
        }

        inMemoryFallbackGrants.get(cleanTarget)?.delete(permission);
    }

    public async listAuthorizedAdmins(): Promise<Array<{ userId: string; permissions: HelpPermission[] }>> {
        const result = new Map<string, HelpPermission[]>();
        for (const ownerId of ENV.OWNER_IDS) {
            result.set(ownerId, [...ALL_HELP_PERMISSIONS]);
        }

        if (PostgresStore.isPrimaryReady()) {
            try {
                const res = await PostgresStore.query<{ user_id: string; permission: string }>(
                    `SELECT user_id, permission FROM help_admin_permissions ORDER BY user_id ASC`
                );
                for (const row of res.rows) {
                    if (isRootOwner(row.user_id)) continue;
                    const perm = row.permission as HelpPermission;
                    if (!ALL_HELP_PERMISSIONS.includes(perm)) continue;
                    const list = result.get(row.user_id) || [];
                    list.push(perm);
                    result.set(row.user_id, list);
                }
                return Array.from(result.entries()).map(([userId, permissions]) => ({
                    userId,
                    permissions
                }));
            } catch {}
        }

        for (const [uid, perms] of inMemoryFallbackGrants.entries()) {
            if (!isRootOwner(uid) && perms.size > 0) {
                result.set(uid, Array.from(perms));
            }
        }
        return Array.from(result.entries()).map(([userId, permissions]) => ({
            userId,
            permissions
        }));
    }

    public clearFallbackForTests(): void {
        inMemoryFallbackGrants.clear();
    }
}

export const HelpPermissions = new HelpPermissionsService();

export async function canAccessDocumentationManager(userId: string): Promise<boolean> {
    if (isRootOwner(userId)) return true;
    return HelpPermissions.hasAnyDocAdminPermission(userId);
}
