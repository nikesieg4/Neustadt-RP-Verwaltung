CREATE TABLE IF NOT EXISTS player_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  art TEXT NOT NULL,            -- warn | kick | bann
  roblox_id TEXT,               -- numerische Roblox-ID, falls bekannt
  roblox_name TEXT NOT NULL,    -- Benutzername (wie eingegeben oder von Roblox)
  grund TEXT NOT NULL,
  dauer TEXT,
  beweise TEXT,
  moderator_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_player_logs_id ON player_logs (guild_id, roblox_id);
CREATE INDEX IF NOT EXISTS idx_player_logs_name ON player_logs (guild_id, roblox_name COLLATE NOCASE);
