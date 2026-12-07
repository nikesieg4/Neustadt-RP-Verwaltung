-- Schichtzeit-System
CREATE TABLE IF NOT EXISTS shifts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id         TEXT NOT NULL,
  user_id          TEXT NOT NULL,
  user_name        TEXT,
  started_at       INTEGER NOT NULL,          -- ms seit 1970
  ended_at         INTEGER,                   -- ms, NULL = läuft noch
  paused_ms        INTEGER NOT NULL DEFAULT 0, -- Summe abgeschlossener Pausen
  pause_started_at INTEGER,                   -- ms, gesetzt während Pause
  status           TEXT NOT NULL DEFAULT 'aktiv', -- aktiv | pausiert | beendet
  ended_by         TEXT
);
CREATE INDEX IF NOT EXISTS idx_shifts_user ON shifts(guild_id, user_id, status);
CREATE INDEX IF NOT EXISTS idx_shifts_week ON shifts(guild_id, started_at);

-- Manuelle Korrekturen durch das Team (+/- Minuten)
CREATE TABLE IF NOT EXISTS shift_adjustments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  minutes    INTEGER NOT NULL,
  reason     TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shift_adj_week ON shift_adjustments(guild_id, created_at);
