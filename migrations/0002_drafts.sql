-- Zwischenspeicher für mehrteilige Bewerbungsformulare (je 5 Fragen pro Teil)
CREATE TABLE IF NOT EXISTS application_drafts (
  guild_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  position   TEXT NOT NULL,
  answers    TEXT NOT NULL DEFAULT '{}',  -- JSON: { frageId: antwort }
  step       INTEGER NOT NULL DEFAULT 0,  -- nächster offener Teil
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (guild_id, user_id, position)
);
