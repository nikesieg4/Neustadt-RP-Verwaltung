-- Einstellungen pro Discord-Server (Schlüssel/Wert)
CREATE TABLE IF NOT EXISTS config (
  guild_id TEXT NOT NULL,
  key      TEXT NOT NULL,
  value    TEXT NOT NULL,
  PRIMARY KEY (guild_id, key)
);

-- Tickets
CREATE TABLE IF NOT EXISTS tickets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id    TEXT NOT NULL,
  channel_id  TEXT,
  user_id     TEXT NOT NULL,
  user_name   TEXT,
  category    TEXT NOT NULL,
  subject     TEXT,
  description TEXT,
  status      TEXT NOT NULL DEFAULT 'offen',   -- offen | geschlossen | geloescht
  claimed_by  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at   TEXT,
  closed_by   TEXT
);
CREATE INDEX IF NOT EXISTS idx_tickets_channel ON tickets(channel_id);
CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(guild_id, user_id, status);

-- Bewerbungen (aus Discord oder später von der Webseite)
CREATE TABLE IF NOT EXISTS applications (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id           TEXT NOT NULL,
  user_id            TEXT,                         -- Discord-User-ID
  user_name          TEXT,
  source             TEXT NOT NULL DEFAULT 'discord', -- discord | web
  position           TEXT NOT NULL,                -- z. B. polizei, feuerwehr ...
  answers            TEXT NOT NULL,                -- JSON: [{ "id", "frage", "antwort" }]
  status             TEXT NOT NULL DEFAULT 'offen', -- offen | angenommen | abgelehnt
  reviewer_id        TEXT,
  review_note        TEXT,
  review_channel_id  TEXT,
  review_message_id  TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_applications_user ON applications(guild_id, user_id);
CREATE INDEX IF NOT EXISTS idx_applications_status ON applications(guild_id, status);

-- Vom Bot gepostete Info-Nachrichten (damit Reposts die alten ersetzen)
CREATE TABLE IF NOT EXISTS posted_messages (
  guild_id    TEXT NOT NULL,
  key         TEXT NOT NULL,
  channel_id  TEXT NOT NULL,
  message_ids TEXT NOT NULL,  -- JSON-Array
  PRIMARY KEY (guild_id, key)
);

-- RP-Sessions (Start/Ende über den Knopf im Verwaltungskanal)
CREATE TABLE IF NOT EXISTS rp_sessions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id    TEXT NOT NULL,
  started_by  TEXT NOT NULL,
  started_at  TEXT NOT NULL DEFAULT (datetime('now')),
  ended_by    TEXT,
  ended_at    TEXT,
  channel_id  TEXT,
  message_id  TEXT,
  server_code TEXT
);
