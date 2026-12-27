CREATE TABLE IF NOT EXISTS personal_files (
  guild_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  thread_id  TEXT NOT NULL,
  message_id TEXT NOT NULL,
  seit       INTEGER NOT NULL,     -- im Team seit (Einstellung bzw. Anlage der Akte)
  aktiv      INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (guild_id, user_id)
);
