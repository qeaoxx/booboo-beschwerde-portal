CREATE TABLE IF NOT EXISTS push_outbox (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  audience TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  claimed_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0
);

INSERT INTO portal_settings (setting_key, setting_value, updated_at)
VALUES ('schema_version', '8', CURRENT_TIMESTAMP)
ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at;
