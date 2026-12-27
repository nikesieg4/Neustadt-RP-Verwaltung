import type { Env } from "../env";
import { discord } from "../discord";
import { getConfig } from "../config";
import { allMembers } from "./teamliste";

/** Team-Kürzel im Nickname: "N | Name" im Team, "ABM | Name" während einer Abmeldung. */
export type Prefix = "N" | "ABM" | null;
const PREFIX_RE = /^\s*(N|ABM)\s*\|\s*/i;
/** Beliebige vorhandene Nametags vorne: "MOD | ", "[SUP] ", "(T) ", "SL ┃ " … (auch mehrere hintereinander) */
const TAG_RE = /^\s*(?:[^|┃│¦\s][^|┃│¦]{0,9}\s*[|┃│¦]\s*|\[[^\]]{1,10}\]\s*|\([^)]{1,10}\)\s*)+/;

interface Member { nick?: string | null; roles: string[]; user: { id: string; username: string; global_name?: string | null; bot?: boolean } }

export const basisName = (m: Member) => (m.nick || m.user.global_name || m.user.username).replace(TAG_RE, "").trim() || m.user.username;
const wunschNick = (m: Member, p: Prefix) => (p ? `${p} | ${basisName(m)}` : basisName(m)).slice(0, 32);

async function anwenden(env: Env, guildId: string, m: Member, p: Prefix): Promise<boolean> {
  const soll = wunschNick(m, p);
  const ist = m.nick || "";
  // Ohne Prefix: nur ändern, wenn noch ein Prefix drinsteht
  if (!p && !PREFIX_RE.test(ist)) return false;
  if (soll === ist) return false;
  await discord(env, "PATCH", `/guilds/${guildId}/members/${m.user.id}`, { nick: soll }, "Team-Kürzel im Nickname");
  return true;
}

/** Sofort für eine Person setzen (z. B. bei Abmeldung, Einstellung, Teamkick). Fehler werden ignoriert. */
export async function setPrefix(env: Env, guildId: string, uid: string, p: Prefix | "auto") {
  try {
    const m = await discord<Member>(env, "GET", `/guilds/${guildId}/members/${uid}`);
    if (p === "auto") p = await prefixFor(env, guildId, m, await getConfig(env, guildId));
    await anwenden(env, guildId, m, p);
  } catch {
    /* Owner, höhere Rolle oder nicht mehr auf dem Server */
  }
}

async function abwesend(env: Env, guildId: string): Promise<Set<string>> {
  const { results } = await env.DB.prepare("SELECT user_id FROM absences WHERE guild_id = ? AND status = 'aktiv' AND von <= ?")
    .bind(guildId, Date.now())
    .all<{ user_id: string }>();
  return new Set(results.map((r) => r.user_id));
}

async function prefixFor(env: Env, guildId: string, m: Member, cfg: Record<string, string>): Promise<Prefix> {
  if (!cfg.team_rolle || !m.roles.includes(cfg.team_rolle)) return null;
  return (await abwesend(env, guildId)).has(m.user.id) ? "ABM" : "N";
}

/** Cron (alle 10 Min.): Kürzel bei allen abgleichen, höchstens 30 Änderungen pro Lauf. */
export async function syncNicknames(env: Env) {
  const guildId = env.DISCORD_GUILD_ID;
  const cfg = await getConfig(env, guildId);
  if (!cfg.team_rolle || cfg.nick_kuerzel === "aus") return;
  const [members, abm] = await Promise.all([allMembers(env, guildId) as Promise<Member[]>, abwesend(env, guildId)]);
  let changes = 0;
  for (const m of members) {
    if (m.user.bot) continue;
    const p: Prefix = m.roles.includes(cfg.team_rolle) ? (abm.has(m.user.id) ? "ABM" : "N") : null;
    try {
      if (await anwenden(env, guildId, m, p)) changes++;
    } catch {
      /* z. B. Owner oder Rolle über dem Bot */
    }
    if (changes >= 30) break;
  }
}
