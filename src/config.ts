import type { Env } from "./env";
import { hasPerm, Perm, type Interaction } from "./discord";

/** Alle Einstellungen, die man mit /einstellungen setzen kann. */
export const CONFIG_KEYS = {
  team_rolle: "Team-Rolle (darf Tickets sehen, Bewerbungen bearbeiten, RP starten)",
  ticket_kategorie: "Standard-Kategorie für Tickets (wenn für eine Ticketart keine eigene gesetzt ist)",
  log_kanal: "Log-Kanal (Ticket-Protokolle, Bewerbungsentscheidungen)",
  bewerbungssperre_rolle: "Rolle für Bewerbungssperre (blockiert Bewerbungen, wird bei /bewerbungssperre vergeben)",
  bewerbung_log_kanal: "Log-Kanal für angenommene/abgelehnte Bewerbungen (sonst Log-Kanal)",
  bewerbung_kanal: "Kanal, in dem neue Bewerbungen zur Prüfung landen",
  rp_kanal: "Kanal für die RP-Start-Ankündigung",
  rp_ping_rolle: "Rolle, die beim RP-Start gepingt wird",
  server_code: "Server-Code für die RP-Start-Nachricht",
  uprank_kanal: "Kanal für Uprank-/Downrank-Ankündigungen (sonst der aktuelle Kanal)",
  teamzaehler_kanal: "Kanal, dessen Name die Teamler-Anzahl zeigt (alle 4 Stunden)",
  spielerlog_kanal: "Kanal für Kick-/Bann-Logs der Ingame-Moderation (sonst Log-Kanal)",
  personalakten_forum: "Forum für Personalakten (ein Beitrag pro Teammitglied)",
  abmeldung_forum: "Forum für Abmeldungen (Abmelde-Panel)",
  schicht_log_kanal: "Log-Kanal für Schicht-Start und -Ende (leer = keine Schicht-Logs)",
  schicht_rolle: "Rolle, die Schichten erfassen darf (leer = alle)",
  schicht_leaderboard: "Kanal des Schicht-Leaderboards (/schicht leaderboard)",
  schicht_quote: "Schicht-Quote in Minuten pro Woche (/schicht quote)",
} as const;
export type ConfigKey = keyof typeof CONFIG_KEYS | `bewerbung_rolle_${string}` | `ticket_kategorie_${string}` | `ticket_ping_${string}` | `ticket_rollen_${string}` | `bewerbung_kanal_${string}` | `bewerbung_log_kanal_${string}` | "schicht_woche" | `schicht_quote_rolle_${string}` | `schicht_quote_nutzer_${string}`;

// Kurzer Zwischenspeicher, damit nicht jeder Klick die Datenbank fragt.
const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; data: Record<string, string> }>();

export async function getConfig(env: Env, guildId: string): Promise<Record<string, string>> {
  const hit = cache.get(guildId);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ...hit.data };
  const { results } = await env.DB.prepare("SELECT key, value FROM config WHERE guild_id = ?")
    .bind(guildId)
    .all<{ key: string; value: string }>();
  const out: Record<string, string> = {};
  for (const r of results) out[r.key] = r.value;
  cache.set(guildId, { at: Date.now(), data: out });
  return { ...out };
}

export async function setConfig(env: Env, guildId: string, key: ConfigKey, value: string | null) {
  const hit = cache.get(guildId);
  if (hit) {
    if (value === null) delete hit.data[key];
    else hit.data[key] = value;
  }
  if (value === null) {
    await env.DB.prepare("DELETE FROM config WHERE guild_id = ? AND key = ?").bind(guildId, key).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO config (guild_id, key, value) VALUES (?, ?, ?) ON CONFLICT(guild_id, key) DO UPDATE SET value = excluded.value",
    )
      .bind(guildId, key, value)
      .run();
  }
}

/** Team = hat die Team-Rolle oder "Server verwalten"/Admin. */
export function isTeam(i: Interaction, cfg: Record<string, string>): boolean {
  if (i.berechtigt) return true;
  if (hasPerm(i, Perm.MANAGE_GUILD)) return true;
  const role = cfg.team_rolle;
  return !!role && (i.member?.roles ?? []).includes(role);
}

export function serverCode(env: Env, cfg: Record<string, string>): string {
  return cfg.server_code || env.DEFAULT_SERVER_CODE;
}
