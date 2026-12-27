import type { Env } from "../env";
import { Colors, discord } from "../discord";
import { getConfig } from "../config";

interface Role { id: string; name: string; position: number; managed: boolean }
interface Member { nick?: string | null; roles: string[]; user: { id: string; username: string; global_name?: string | null; avatar?: string | null } }
interface Akte { thread_id: string; message_id: string; seit: number; aktiv: number }

const warnRolesOf = (env: Env) => (env.WARN_ROLLEN ?? "").split(",").map((s) => s.trim()).filter(Boolean);

async function kopf(env: Env, guildId: string, uid: string, akte: { seit: number; aktiv: number }, cfg: Record<string, string>) {
  const [roles, member, count] = await Promise.all([
    discord<Role[]>(env, "GET", `/guilds/${guildId}/roles`),
    discord<Member>(env, "GET", `/guilds/${guildId}/members/${uid}`).catch(() => null),
    env.DB.prepare("SELECT COUNT(*) AS n FROM rank_changes WHERE guild_id = ? AND user_id = ?").bind(guildId, uid).first<number>("n"),
  ]);
  const levels = warnRolesOf(env);
  const pos = new Map(roles.map((r) => [r.id, r]));
  const teamPos = cfg.team_rolle ? pos.get(cfg.team_rolle)?.position ?? 0 : 0;
  const teamRollen = (member?.roles ?? [])
    .map((r) => pos.get(r))
    .filter((r): r is Role => !!r && !r.managed && !levels.includes(r.id) && r.position > teamPos && !r.name.startsWith("═"))
    .sort((a, b) => b.position - a.position);
  const rang = teamRollen[0];
  const warn = levels.reduce((lv, r, idx) => ((member?.roles ?? []).includes(r) ? idx + 1 : lv), 0);
  const name = member ? member.nick || member.user.global_name || member.user.username : "Unbekannt";
  const imTeam = !!member && !!cfg.team_rolle && member.roles.includes(cfg.team_rolle);
  const status = !member ? "❌ Nicht mehr auf dem Server" : imTeam ? "🟢 Im Team" : "🚪 Nicht im Team";
  return {
    name,
    rangName: rang?.name ?? "–",
    embed: {
      title: `🗂️ Personalakte: ${name}`,
      color: imTeam ? Colors.BLUE : Colors.GREY,
      ...(member?.user.avatar ? { thumbnail: { url: `https://cdn.discordapp.com/avatars/${uid}/${member.user.avatar}.png?size=128` } } : {}),
      fields: [
        { name: "Teammitglied", value: `<@${uid}>`, inline: true },
        { name: "Status", value: status, inline: true },
        { name: "Rang", value: rang ? `<@&${rang.id}>` : "–", inline: true },
        { name: "Teamwarn", value: warn ? `<@&${levels[warn - 1]}> (${warn}/3)` : "keiner", inline: true },
        { name: "Im Team seit", value: `<t:${Math.floor(akte.seit / 1000)}:D>`, inline: true },
        { name: "Einträge", value: String(count ?? 0), inline: true },
        ...(teamRollen.length > 1 ? [{ name: "Weitere Rollen", value: teamRollen.slice(1, 15).map((r) => `<@&${r.id}>`).join(" ").slice(0, 1024), inline: false }] : []),
      ],
      footer: { text: "Neustadt RP • Personalakte • Verlauf darunter" },
      timestamp: new Date().toISOString(),
    },
  };
}

/** Akte holen oder (falls Forum eingestellt) neu anlegen. */
export async function akteHolen(env: Env, guildId: string, uid: string, seit?: number): Promise<Akte | null> {
  const cfg = await getConfig(env, guildId);
  if (!cfg.personalakten_forum) return null;
  const vorhanden = await env.DB.prepare("SELECT thread_id, message_id, seit, aktiv FROM personal_files WHERE guild_id = ? AND user_id = ?")
    .bind(guildId, uid)
    .first<Akte>();
  if (vorhanden) return vorhanden;
  const start = seit ?? Date.now();
  const k = await kopf(env, guildId, uid, { seit: start, aktiv: 1 }, cfg);
  const thread = await discord<{ id: string; message?: { id: string } }>(env, "POST", `/channels/${cfg.personalakten_forum}/threads`, {
    name: `${k.name} | ${k.rangName}`.slice(0, 100),
    message: { embeds: [k.embed], allowed_mentions: { parse: [] } },
  });
  const akte = { thread_id: thread.id, message_id: thread.message?.id ?? thread.id, seit: start, aktiv: 1 };
  await env.DB.prepare("INSERT OR IGNORE INTO personal_files (guild_id, user_id, thread_id, message_id, seit) VALUES (?, ?, ?, ?, ?)")
    .bind(guildId, uid, akte.thread_id, akte.message_id, akte.seit)
    .run();
  return akte;
}

/**
 * Eintrag in die Personalakte schreiben (Uprank, Downrank, Warn, Einstellung, Kick …) und Kopf aktualisieren.
 * Fehler werden nur geloggt, damit die eigentliche Aktion nie daran scheitert.
 */
export async function akteEintrag(env: Env, guildId: string, uid: string, embed: Record<string, unknown>, opts: { seit?: number; neuSeit?: boolean } = {}) {
  try {
    const akte = await akteHolen(env, guildId, uid, opts.seit);
    if (!akte) return;
    if (opts.neuSeit && opts.seit) {
      akte.seit = opts.seit;
      await env.DB.prepare("UPDATE personal_files SET seit = ?, aktiv = 1 WHERE guild_id = ? AND user_id = ?").bind(opts.seit, guildId, uid).run();
    }
    // Archivierte Akte wieder öffnen, dann Eintrag posten
    await discord(env, "PATCH", `/channels/${akte.thread_id}`, { archived: false }).catch(() => {});
    await discord(env, "POST", `/channels/${akte.thread_id}/messages`, {
      allowed_mentions: { parse: [] },
      embeds: [{ ...embed, timestamp: (embed.timestamp as string | undefined) ?? new Date().toISOString() }],
    });
    const cfg = await getConfig(env, guildId);
    const k = await kopf(env, guildId, uid, akte, cfg);
    await discord(env, "PATCH", `/channels/${akte.thread_id}/messages/${akte.message_id}`, { embeds: [k.embed] }).catch(() => {});
    await discord(env, "PATCH", `/channels/${akte.thread_id}`, { name: `${k.name} | ${k.rangName}`.slice(0, 100) }).catch(() => {});
  } catch (err) {
    console.error("Personalakte fehlgeschlagen", err);
  }
}
