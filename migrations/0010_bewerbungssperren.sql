CREATE TABLE IF NOT EXISTS application_bans (
  guild_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  bis        INTEGER,            -- Ende (ms), NULL = unbefristet
  grund      TEXT,
  von        TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, user_id)
);
