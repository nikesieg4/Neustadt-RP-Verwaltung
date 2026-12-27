import type { Env } from "../env";
import { Colors, discord, DiscordError } from "../discord";
import { getConfig } from "../config";

interface Role {
  id: string;
  name: string;
  position: number;
  hoist: boolean;
  managed: boolean;
  color: number;
}
interface Member {
  user: { id: string; bot?: boolean; username: string; global_name?: string | null };
  roles: string[];
  nick?: string | null;
}

const MAX_PER_ROLE = 40;

export async function allMembers(env: Env, guildId: string): Promise<Member[]> {
  const out: Member[] = [];
  let after = "0";
  for (let page = 0; page < 20; page++) {
    const batch = await discord<Member[]>(env, "GET", `/guilds/${guildId}/members?limit=1000&after=${after}`);
    out.push(...batch);
    if (batch.length < 1000) break;
    after = batch[batch.length - 1].user.id;
  }
  return out;
}

/**
 * Teamliste: alle Rollen mit "Mitglieder getrennt anzeigen" (hoist), von oben nach unten.
 * Ist eine Team-Rolle eingestellt, nur Rollen ab dieser Rolle aufwärts.
 * Jede Person erscheint nur unter ihrer höchsten dieser Rollen (wie in der Mitgliederliste).
 */
export async function buildTeamliste(env: Env, guildId: string): Promise<Record<string, unknown>[]> {
  const cfg = await getConfig(env, guildId);
  const roles = await discord<Role[]>(env, "GET", `/guilds/${guildId}/roles`);
  let members: Member[];
  try {
    members = await allMembers(env, guildId);
  } catch (err) {
    if (err instanceof DiscordError && err.status === 403) {
      throw new Error(
        "Der Bot darf die Mitgliederliste nicht lesen. Aktiviere im Discord Developer Portal unter **Bot → Privileged Gateway Intents** den Schalter **Server Members Intent** und speichere.",
      );
    }
    throw err;
  }

  const teamRole = cfg.team_rolle ? roles.find((r) => r.id === cfg.team_rolle) : undefined;
  const listed = roles
    .filter((r) => r.hoist && !r.managed && r.id !== guildId && (!teamRole || r.position >= teamRole.position))
    .sort((a, b) => b.position - a.position);

  const byRole = new Map<string, string[]>(listed.map((r) => [r.id, []]));
  for (const m of members) {
    if (m.user.bot) continue;
    const top = listed.find((r) => m.roles.includes(r.id));
    if (top) byRole.get(top.id)!.push(m.user.id);
  }

  const sections = listed
    .filter((r) => byRole.get(r.id)!.length)
    .map((r) => {
      const ids = byRole.get(r.id)!;
      const shown = ids.slice(0, MAX_PER_ROLE).map((id) => `> <@${id}>`);
      if (ids.length > MAX_PER_ROLE) shown.push(`> *… und ${ids.length - MAX_PER_ROLE} weitere*`);
      return `<@&${r.id}> **(${ids.length})**\n${shown.join("\n")}`;
    });
  const total = [...byRole.values()].reduce((a, ids) => a + ids.length, 0);
  const now = Math.floor(Date.now() / 1000);

  // Auf Embeds verteilen (je max. 4000 Zeichen, max. 10 Embeds / 6000 Zeichen pro Nachricht)
  const chunks: string[] = [];
  let cur = "";
  for (const s of sections) {
    if (cur && cur.length + s.length + 2 > 3800) {
      chunks.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n\n${s}` : s.slice(0, 3800);
  }
  if (cur || !chunks.length) chunks.push(cur || "*Keine Teammitglieder gefunden.*");

  const embeds = chunks.map((description, idx) => ({
    ...(idx === 0 ? { title: "👥┃Teamliste – Neustadt RP" } : {}),
    description,
    color: Colors.BLUE,
    ...(idx === chunks.length - 1
      ? { footer: { text: `Neustadt RP • ${total} Teammitglieder` }, timestamp: new Date(now * 1000).toISOString() }
      : {}),
  }));
  const messages: Record<string, unknown>[] = [];
  let msg: typeof embeds = [];
  let size = 0;
  for (const e of embeds) {
    if (msg.length && (msg.length >= 10 || size + e.description.length > 5500)) {
      messages.push({ embeds: msg });
      msg = [];
      size = 0;
    }
    msg.push(e);
    size += e.description.length;
  }
  messages.push({ embeds: msg });
  return messages;
}

/** Cron: gepostete Teamliste aktualisieren (nur wenn sie in eine Nachricht passt). */
export async function scheduledTeamliste(env: Env) {
  const { results } = await env.DB.prepare("SELECT guild_id, channel_id, message_ids FROM posted_messages WHERE key = 'teamliste'")
    .all<{ guild_id: string; channel_id: string; message_ids: string }>();
  for (const row of results) {
    try {
      const ids = JSON.parse(row.message_ids) as string[];
      const messages = await buildTeamliste(env, row.guild_id);
      if (messages.length !== ids.length) continue; // Länge geändert → bitte neu posten
      for (let n = 0; n < ids.length; n++) {
        await discord(env, "PATCH", `/channels/${row.channel_id}/messages/${ids[n]}`, messages[n]);
      }
    } catch (err) {
      console.error("Teamliste-Update fehlgeschlagen", err);
    }
  }
}

const BOLD_DIGITS = "𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕𝟖𝟗";
const fett = (n: number) => [...String(n)].map((d) => [...BOLD_DIGITS][Number(d)]).join("");

/** Cron (alle 4 Std.): Kanalname mit der Anzahl der Teamler (Mitglieder mit Team-Rolle) aktualisieren. */
export async function scheduledTeamZaehler(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT c.guild_id, c.value AS kanal, t.value AS rolle FROM config c LEFT JOIN config t ON t.guild_id = c.guild_id AND t.key = 'team_rolle' WHERE c.key = 'teamzaehler_kanal'",
  ).all<{ guild_id: string; kanal: string; rolle: string | null }>();
  for (const row of results) {
    if (!row.rolle) continue;
    try {
      const members = await allMembers(env, row.guild_id);
      const anzahl = members.filter((m) => !m.user.bot && m.roles.includes(row.rolle!)).length;
      const kanal = await discord<{ name: string }>(env, "GET", `/channels/${row.kanal}`);
      // Vorderen Teil des Namens behalten, nur die Zahl am Ende ersetzen
      const prefix = kanal.name.replace(/[\d\u{1D7CE}-\u{1D7FF}]+\s*$/u, "");
      const name = `${prefix || "💫  |  𝐓𝐞𝐚𝐦𝐥𝐞𝐫: "}${fett(anzahl)}`;
      if (name !== kanal.name) await discord(env, "PATCH", `/channels/${row.kanal}`, { name }, "Teamler-Anzahl aktualisiert");
    } catch (err) {
      console.error("Team-Zähler fehlgeschlagen", err);
    }
  }
}
