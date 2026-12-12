import type { Env } from "../env";
import { Colors, discord, DiscordError } from "../discord";
import { allMembers } from "./teamliste";
import { effektiverAblauf, warnRoles } from "./rang";

const DAY = 86_400_000;
const tage = (ms: number) => {
  const d = Math.max(0, Math.ceil(ms / DAY));
  return d === 1 ? "noch 1 Tag" : `noch ${d} Tage`;
};

/**
 * Teamwarn-Liste: alle mit Warn-Rolle, sortiert nach Warn-Stufe (hoch zuerst),
 * bei Gleichstand die frischeste Warn zuerst. Pro Person die Restlaufzeit jeder Stufe.
 */
export async function buildTeamwarnliste(env: Env, guildId: string): Promise<Record<string, unknown>[]> {
  const levels = warnRoles(env);
  if (levels.length < 3) throw new Error("Die Warn-Rollen sind nicht eingerichtet (WARN_ROLLEN).");
  let members;
  try {
    members = await allMembers(env, guildId);
  } catch (err) {
    if (err instanceof DiscordError && err.status === 403) throw new Error("Der Bot darf die Mitgliederliste nicht lesen (Server Members Intent).");
    throw err;
  }
  // Letzte Warn-Änderung und letzte Warn je Person
  const { results } = await env.DB.prepare(
    "SELECT user_id, typ, nachher, created_at, ablauf FROM rank_changes WHERE guild_id = ? AND typ IN ('warn', 'unwarn') ORDER BY id",
  )
    .bind(guildId)
    .all<{ user_id: string; typ: string; nachher: string | null; created_at: number; ablauf: number | null }>();
  const last = new Map<string, { created_at: number; ablauf: number | null }>();
  const lastWarn = new Map<string, number>();
  const stufenAblauf = new Map<string, number>(); // `${user}:${stufe}` → Ablauf des Warns, der diese Stufe vergeben hat
  for (const r of results) {
    last.set(r.user_id, { created_at: r.created_at, ablauf: r.ablauf });
    if (r.typ === "warn") {
      lastWarn.set(r.user_id, r.created_at);
      const lv = r.nachher ? levels.indexOf(r.nachher) + 1 : 0;
      if (lv === 1 || lv === 2) stufenAblauf.set(`${r.user_id}:${lv}`, effektiverAblauf(r));
    }
  }

  const now = Date.now();
  const rows = members
    .filter((m) => !m.user.bot)
    .map((m) => {
      const level = levels.reduce((lv, role, idx) => (m.roles.includes(role) ? idx + 1 : lv), 0);
      return { id: m.user.id, level, info: last.get(m.user.id), warnAt: lastWarn.get(m.user.id) ?? 0 };
    })
    .filter((r) => r.level > 0)
    .sort((a, b) => b.level - a.level || b.warnAt - a.warnAt);

  const lines = rows.map((r) => {
    const parts: string[] = [];
    // Ablauf der aktuellen Stufe steht in der letzten Änderung; tiefere Stufen haben ihr eigenes Datum.
    let oben: number | null = null;
    if (r.level === 3) {
      const ende = r.info?.ablauf ?? null;
      parts.push(ende ? `🔒 Teamsperre ${tage(ende - now)}` : "🔒 Teamsperre unbefristet");
      oben = ende === null ? null : ende + 30 * DAY; // danach bleibt Warn 2 noch 30 Tage
      parts.push(oben === null ? "Warn 2 danach noch 30 Tage" : `Warn 2 ${tage(oben - now)}`);
    } else if (r.info) {
      oben = effektiverAblauf(r.info);
      parts.push(`Warn ${r.level} ${tage(oben - now)}`);
    } else {
      parts.push(`Warn ${r.level} (ohne Eintrag)`);
    }
    for (let lv = Math.min(r.level, 3) - (r.level === 3 ? 2 : 1); lv >= 1; lv--) {
      const e = stufenAblauf.get(`${r.id}:${lv}`);
      if (e === undefined) parts.push(`Warn ${lv} (ohne Eintrag)`);
      else if (oben === null || e <= oben) parts.push(`Warn ${lv} endet mit Warn ${lv + 1}`);
      else parts.push(`Warn ${lv} ${tage(e - now)}`);
      if (e !== undefined && oben !== null) oben = Math.max(oben, e);
    }
    const seit = r.warnAt ? ` • zuletzt <t:${Math.floor(r.warnAt / 1000)}:R>` : "";
    return `${r.level === 3 ? "🔴" : r.level === 2 ? "🟠" : "🟡"} <@${r.id}> – ${parts.join(" – ")}${seit}`;
  });

  const counts = [3, 2, 1].map((lv) => rows.filter((r) => r.level === lv).length);
  const header = `🔴 Teamsperre: **${counts[0]}** • 🟠 Warn 2: **${counts[1]}** • 🟡 Warn 1: **${counts[2]}**\n\n`;
  const chunks: string[] = [];
  let cur = header;
  for (const l of lines) {
    if (cur.length + l.length + 1 > 3900) {
      chunks.push(cur);
      cur = "";
    }
    cur += `${l}\n`;
  }
  if (!lines.length) cur += "*Aktuell hat niemand einen Teamwarn.* ✅";
  chunks.push(cur);

  const embeds = chunks.slice(0, 10).map((description, idx) => ({
    ...(idx === 0 ? { title: "⚠️┃Teamwarn-Liste – Neustadt RP" } : {}),
    description,
    color: counts[0] ? Colors.RED : counts[1] ? Colors.ORANGE : Colors.GREEN,
    ...(idx === Math.min(chunks.length, 10) - 1
      ? { footer: { text: `Neustadt RP • ${rows.length} mit Teamwarn • wird automatisch aktualisiert` }, timestamp: new Date(now).toISOString() }
      : {}),
  }));
  return [{ embeds, allowed_mentions: { parse: [] } }];
}

/** Cron: gepostete Teamwarn-Liste aktualisieren. */
export async function scheduledTeamwarnliste(env: Env) {
  const { results } = await env.DB.prepare("SELECT guild_id, channel_id, message_ids FROM posted_messages WHERE key = 'teamwarnliste'")
    .all<{ guild_id: string; channel_id: string; message_ids: string }>();
  for (const row of results) {
    try {
      const [id] = JSON.parse(row.message_ids) as string[];
      const [msg] = await buildTeamwarnliste(env, row.guild_id);
      await discord(env, "PATCH", `/channels/${row.channel_id}/messages/${id}`, msg);
    } catch (err) {
      console.error("Teamwarn-Liste-Update fehlgeschlagen", err);
    }
  }
}
