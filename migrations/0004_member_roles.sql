-- Zwischenspeicher der Rollen (für Quoten pro Rolle im Leaderboard)
CREATE TABLE IF NOT EXISTS member_roles (
  guild_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  roles      TEXT NOT NULL, -- JSON-Array
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, user_id)
);
