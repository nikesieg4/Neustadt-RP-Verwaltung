-- Massen-Rollenvergabe ohne Durable Object: Fortschritt in D1, abgearbeitet per Cron (jede Minute)
CREATE TABLE IF NOT EXISTS role_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  job TEXT NOT NULL,          -- JSON (RoleJob)
  done INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_role_jobs_done ON role_jobs (done);
