-- Schnellere Suche nach Einstellungen über alle Server (Cron)
CREATE INDEX IF NOT EXISTS idx_config_key ON config(key);
-- Laufende Schichten schnell finden
CREATE INDEX IF NOT EXISTS idx_shifts_open ON shifts(guild_id, status);
