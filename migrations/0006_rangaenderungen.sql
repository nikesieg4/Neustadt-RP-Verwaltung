-- Verlauf von Upranks/Downranks
CREATE TABLE IF NOT EXISTS rank_changes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id      TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  typ           TEXT NOT NULL,       -- uprank | downrank
  vorher        TEXT,                -- Rollen-ID
  nachher       TEXT,                -- Rollen-ID
  hinzugefuegt  TEXT NOT NULL DEFAULT '[]', -- JSON-Array zusätzlicher Rollen
  entfernt      TEXT NOT NULL DEFAULT '[]', -- JSON-Array entfernter Rollen
  grund         TEXT,
  von           TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rank_changes_user ON rank_changes(guild_id, user_id);
