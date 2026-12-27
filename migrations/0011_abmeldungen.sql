CREATE TABLE IF NOT EXISTS absences (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  user_name  TEXT NOT NULL DEFAULT '',
  von        INTEGER NOT NULL,
  bis        INTEGER NOT NULL,
  grund      TEXT NOT NULL,
  thread_id  TEXT,
  message_id TEXT,
  status     TEXT NOT NULL DEFAULT 'aktiv',  -- aktiv | zurueck | abgelaufen
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_absences_status ON absences (status, bis);
