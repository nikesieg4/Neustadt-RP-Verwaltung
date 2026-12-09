export interface Env {
  DB: D1Database;
  GATEWAY: DurableObjectNamespace;
  ROLEJOBS: DurableObjectNamespace;
  DISCORD_APPLICATION_ID: string;
  DISCORD_PUBLIC_KEY: string;
  DISCORD_GUILD_ID: string;
  DEFAULT_SERVER_CODE: string;
  /** Warn-Rollen, kommagetrennt: 1. Warn, 2. Warn, 3. Warn (Teamsperre) */
  WARN_ROLLEN?: string;
  /** Secret: Bot-Token aus dem Discord Developer Portal */
  DISCORD_BOT_TOKEN: string;
  /** Secret (optional): Schlüssel für die Webseiten-API */
  API_KEY?: string;
}
