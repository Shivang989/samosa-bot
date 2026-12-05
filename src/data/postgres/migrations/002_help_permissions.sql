CREATE TABLE IF NOT EXISTS help_admin_permissions (
    user_id TEXT NOT NULL,
    permission TEXT NOT NULL,
    granted_by TEXT NOT NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, permission)
);

CREATE INDEX IF NOT EXISTS idx_help_admin_permissions_user ON help_admin_permissions(user_id);
