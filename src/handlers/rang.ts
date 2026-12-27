import type { Env } from "../env";
import { Colors, deferred, discord, hasPerm, Perm, reply, userId, type Interaction } from "../discord";
import { getConfig } from "../config";
import { log } from "./log";
import { akteEintrag, akteHolen } from "./akte";
import { setPrefix } from "./nickname";

interface Role {
  id: string;
  name: string;
  position: number;
  managed: boolean;
}

const MANAGE_ROLES = 1n << 28n;

const mention = (id: string) => `<@&${id}>`;
const list = (ids: string[]) => (ids.length ? ids.map(mention).join(", ") : "–");

/** /rang uprank|downrank|warn|unwarn|verlauf */
export async function rangCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const guildId = i.guild_id!;
  const sub = i.data.options[0];
  const opts: Record<string, any> = Object.fromEntries((sub.options ?? []).map((o: any) => [o.name, o.value]));

  if (!hasPerm(i, MANAGE_ROLES)) return reply("⛔ Dafür brauchst du die Berechtigung **Rollen verwalten**.");

  if (sub.name === "verlauf") return verlauf(env, guildId, opts.nutzer);
  if (sub.name === "warn" || sub.name === "unwarn") return warnCommand(env, ctx, i, sub.name, opts);
  if (sub.name === "zusatzrolle") return zusatzrolle(env, ctx, i, opts);
  if (sub.name === "teamkick") return teamkick(env, ctx, i, opts);
  if (sub.name === "einstellen") return einstellen(env, ctx, i, opts);
  if (sub.name === "nachtragen") return nachtragen(env, ctx, i, opts);
  if (sub.name === "akte") return akteLink(env, ctx, i, opts.nutzer);

  const typ = sub.name === "downrank" ? "downrank" : "uprank";
  const target: string = opts.nutzer;
  const vorher: string | undefined = opts.vorher;
  const nachher: string | undefined = opts.nachher;
  const zusatz = ["zusatz1", "zusatz2", "zusatz3"].map((k) => opts[k]).filter(Boolean) as string[];
  const weg = ["entfernen1", "entfernen2", "entfernen3"].map((k) => opts[k]).filter(Boolean) as string[];
  const grund: string | undefined = opts.grund;

  const add = [...new Set([nachher, ...zusatz].filter(Boolean) as string[])];
  const remove = [...new Set([vorher, ...weg].filter(Boolean) as string[])].filter((r) => !add.includes(r));
  if (!add.length && !remove.length) return reply("❌ Bitte mindestens einen Rang angeben, der vergeben oder entfernt werden soll.");
  if (target === userId(i) && !hasPerm(i, Perm.ADMINISTRATOR)) return reply("⛔ Du kannst deinen eigenen Rang nicht ändern.");

  return deferred(env, ctx, i, async () => {
    // Darf der Ausführende diese Rollen überhaupt vergeben? (nur Rollen unter seiner höchsten Rolle)
    const roles = await discord<Role[]>(env, "GET", `/guilds/${guildId}/roles`);
    const pos = new Map(roles.map((r) => [r.id, r]));
    const myTop = Math.max(0, ...(i.member?.roles ?? []).map((r) => pos.get(r)?.position ?? 0));
    const guild = await discord<{ owner_id: string }>(env, "GET", `/guilds/${guildId}`);
    const isOwner = guild.owner_id === userId(i);
    const admin = isOwner || hasPerm(i, Perm.ADMINISTRATOR);
    if (!admin) {
      const g = grenzPos(roles);
      if ([...add, ...remove].some((r) => (pos.get(r)?.position ?? 0) > g)) return GRENZ_TEXT;
      const m = await discord<{ roles: string[] }>(env, "GET", `/guilds/${guildId}/members/${target}`);
      const lv = warnRoles(env);
      if (Math.max(0, ...m.roles.filter((r) => !lv.includes(r)).map((r) => pos.get(r)?.position ?? 0)) > g) return GRENZ_TEXT;
    }
    // Nur Personen, deren höchste Rolle (ohne Warn-Rollen) unter der eigenen liegt
    if (!isOwner && !hasPerm(i, Perm.ADMINISTRATOR)) {
      const levels = warnRoles(env);
      const member = await discord<{ roles: string[] }>(env, "GET", `/guilds/${guildId}/members/${target}`);
      const theirTop = Math.max(0, ...member.roles.filter((r) => !levels.includes(r)).map((r) => pos.get(r)?.position ?? 0));
      if (theirTop >= myTop) return `⛔ Du kannst nur Personen ${typ === "uprank" ? "befördern" : "zurückstufen"}, deren höchste Rolle unter deiner liegt.`;
    }
    for (const r of [...add, ...remove]) {
      const role = pos.get(r);
      if (!role) return `❌ Rolle ${mention(r)} gibt es nicht.`;
      if (role.managed || r === guildId) return `❌ ${mention(r)} kann nicht vergeben werden (Bot-/Systemrolle).`;
      if (!isOwner && role.position >= myTop) return `⛔ ${mention(r)} steht gleich hoch oder über deiner höchsten Rolle.`;
    }

    const reason = `${typ} von ${userId(i)}${grund ? `: ${grund}` : ""}`.slice(0, 400);
    const failed: string[] = [];
    for (const r of remove) {
      await discord(env, "DELETE", `/guilds/${guildId}/members/${target}/roles/${r}`, undefined, reason).catch(() => failed.push(r));
    }
    for (const r of add) {
      await discord(env, "PUT", `/guilds/${guildId}/members/${target}/roles/${r}`, undefined, reason).catch(() => failed.push(r));
    }
    if (failed.length === add.length + remove.length) {
      return `❌ Keine Rolle konnte geändert werden. Die Bot-Rolle muss in den Server-Einstellungen **über** ${list(failed)} stehen.`;
    }

    await env.DB.prepare(
      "INSERT INTO rank_changes (guild_id, user_id, typ, vorher, nachher, hinzugefuegt, entfernt, grund, von, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(guildId, target, typ, vorher ?? null, nachher ?? null, JSON.stringify(zusatz), JSON.stringify(weg), grund ?? null, userId(i), Date.now())
      .run();

    const up = typ === "uprank";
    const fields = [
      { name: "Vorher", value: vorher ? mention(vorher) : "–", inline: true },
      { name: "Nachher", value: nachher ? mention(nachher) : "–", inline: true },
      { name: "Durchgeführt von", value: `<@${userId(i)}>`, inline: true },
    ];
    if (zusatz.length) fields.push({ name: "➕ Zusätzliche Ränge", value: list(zusatz), inline: false });
    if (weg.length) fields.push({ name: "➖ Entfernte Ränge", value: list(weg), inline: false });
    if (grund) fields.push({ name: "Grund", value: grund.slice(0, 1024), inline: false });
    const embed = {
      title: up ? "📈┃Uprank" : "📉┃Downrank",
      description: up ? `Herzlichen Glückwunsch <@${target}> zur Beförderung! 🎉` : `<@${target}> wurde zurückgestuft.`,
      color: up ? Colors.GREEN : Colors.RED,
      fields,
      footer: { text: "Neustadt RP • Teamverwaltung" },
      timestamp: new Date().toISOString(),
    };

    const cfg = await getConfig(env, guildId);
    const channel = cfg.uprank_kanal || i.channel_id!;
    await discord(env, "POST", `/channels/${channel}/messages`, {
      content: `<@${target}>`,
      allowed_mentions: { users: [target] },
      embeds: [embed],
    });
    ctx.waitUntil(log(env, cfg, { ...embed, title: `${embed.title} (Log)` }));
    ctx.waitUntil(akteEintrag(env, guildId, target, embed));

    const warn = failed.length ? `\n⚠️ Nicht geändert (Bot-Rolle zu niedrig?): ${list(failed)}` : "";
    return `✅ ${up ? "Uprank" : "Downrank"} für <@${target}> durchgeführt und in <#${channel}> angekündigt.${warn}`;
  });
}

/** Ränge über dieser Rolle dürfen nur Admins (oder der Owner) vergeben, nehmen oder ändern. */
const ADMIN_GRENZE = "1579205378543984690";
const grenzPos = (roles: { id: string; position: number }[]) => roles.find((r) => r.id === ADMIN_GRENZE)?.position ?? Infinity;
const GRENZ_TEXT = `⛔ Ränge über ${mention(ADMIN_GRENZE)} können nur Personen mit Administrator-Rechten ändern.`;

/** /rang einstellen: Team-Rolle + Rang vergeben, Akte anlegen */
async function einstellen(env: Env, ctx: ExecutionContext, i: Interaction, opts: Record<string, any>): Promise<Response> {
  const guildId = i.guild_id!;
  const target: string = opts.nutzer;
  const rang: string = opts.rang;
  const grund: string | undefined = opts.grund;
  if (target === userId(i)) return reply("⛔ Du kannst dich nicht selbst einstellen.");
  return deferred(env, ctx, i, async () => {
    const [roles, guild, member, cfg] = await Promise.all([
      discord<Role[]>(env, "GET", `/guilds/${guildId}/roles`),
      discord<{ owner_id: string }>(env, "GET", `/guilds/${guildId}`),
      discord<{ roles: string[] }>(env, "GET", `/guilds/${guildId}/members/${target}`),
      getConfig(env, guildId),
    ]);
    if (!cfg.team_rolle) return "⚙️ Keine Team-Rolle eingestellt (`/einstellungen team-rolle`).";
    const levels = warnRoles(env);
    const pos = new Map(roles.map((r) => [r.id, r]));
    const myTop = Math.max(0, ...(i.member?.roles ?? []).map((r) => pos.get(r)?.position ?? 0));
    const theirTop = Math.max(0, ...member.roles.filter((r) => !levels.includes(r)).map((r) => pos.get(r)?.position ?? 0));
    const boss = guild.owner_id === userId(i) || hasPerm(i, Perm.ADMINISTRATOR);
    const role = pos.get(rang);
    if (!role || role.managed || rang === guildId) return `❌ ${mention(rang)} kann nicht vergeben werden.`;
    if (!boss && role.position >= myTop) return `⛔ ${mention(rang)} steht gleich hoch oder über deiner höchsten Rolle.`;
    if (!boss && theirTop >= myTop) return "⛔ Diese Person steht gleich hoch oder über dir.";
    if (!boss && (role.position > grenzPos(roles) || theirTop > grenzPos(roles))) return GRENZ_TEXT;
    const reason = `Einstellung von ${userId(i)}${grund ? `: ${grund}` : ""}`.slice(0, 400);
    const failed: string[] = [];
    for (const r of [...new Set([cfg.team_rolle, rang])]) {
      if (!member.roles.includes(r)) await discord(env, "PUT", `/guilds/${guildId}/members/${target}/roles/${r}`, undefined, reason).catch(() => failed.push(r));
    }
    if (failed.includes(rang)) return `❌ ${mention(rang)} konnte nicht vergeben werden (Bot-Rolle zu niedrig?).`;
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO rank_changes (guild_id, user_id, typ, vorher, nachher, hinzugefuegt, entfernt, grund, von, created_at) VALUES (?, ?, 'einstellung', NULL, ?, ?, '[]', ?, ?, ?)",
    )
      .bind(guildId, target, rang, JSON.stringify([cfg.team_rolle]), grund ?? null, userId(i), now)
      .run();
    const embed = {
      title: "🎉┃Einstellung",
      description: `Willkommen im Team, <@${target}>! 🎉`,
      color: Colors.GREEN,
      fields: [
        { name: "Rang", value: mention(rang), inline: true },
        { name: "Eingestellt von", value: `<@${userId(i)}>`, inline: true },
        ...(grund ? [{ name: "Notiz", value: grund.slice(0, 1024), inline: false }] : []),
      ],
      footer: { text: "Neustadt RP • Teamverwaltung" },
      timestamp: new Date(now).toISOString(),
    };
    const channel = cfg.uprank_kanal || i.channel_id!;
    await discord(env, "POST", `/channels/${channel}/messages`, { content: `<@${target}>`, allowed_mentions: { users: [target] }, embeds: [embed] });
    ctx.waitUntil(log(env, cfg, { ...embed, title: "🎉┃Einstellung (Log)" }));
    ctx.waitUntil(akteEintrag(env, guildId, target, embed, { seit: now, neuSeit: true }));
    ctx.waitUntil(setPrefix(env, guildId, target, "auto"));
    return `✅ <@${target}> wurde als ${mention(rang)} eingestellt und in <#${channel}> begrüßt.${failed.length ? `\n⚠️ Nicht vergeben: ${list(failed)}` : ""}`;
  });
}

const NACHTRAG_ARTEN: Record<string, string> = {
  einstellung: "🎉 Einstellung", uprank: "📈 Uprank", downrank: "📉 Downrank", warn: "⚠️ Teamwarn",
  unwarn: "✅ Warn entfernt", teamkick: "🚪 Teamkick", sonstiges: "📝 Sonstiges",
};

/** TT.MM.JJJJ (oder TT.MM.JJ) → Zeitstempel 12:00 Uhr; undefined bei Fehler */
function parseDatum(s: string): number | undefined {
  const m = s.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/);
  if (!m) return undefined;
  const jahr = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const t = Date.UTC(jahr, Number(m[2]) - 1, Number(m[1]), 11);
  const d = new Date(t);
  if (d.getUTCDate() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1) return undefined;
  return t;
}

/** /rang nachtragen: älteren Vorgang in die Personalakte eintragen, ohne Rollen zu ändern */
async function nachtragen(env: Env, ctx: ExecutionContext, i: Interaction, opts: Record<string, any>): Promise<Response> {
  const guildId = i.guild_id!;
  const target: string = opts.nutzer;
  const art: string = opts.art;
  const rang: string | undefined = opts.rang;
  const grund: string | undefined = opts.grund;
  if (!NACHTRAG_ARTEN[art]) return reply("❌ Unbekannte Art.");
  const datum = parseDatum(String(opts.datum ?? ""));
  if (!datum) return reply("❌ Datum bitte als TT.MM.JJJJ angeben, z. B. 03.11.2026.");
  if (datum > Date.now() + 86_400_000) return reply("❌ Das Datum liegt in der Zukunft.");
  const cfg = await getConfig(env, guildId);
  if (!cfg.personalakten_forum) return reply("⚙️ Personalakten sind noch nicht eingerichtet (`/einstellungen personalakten-forum`).");
  return deferred(env, ctx, i, async () => {
    await env.DB.prepare(
      "INSERT INTO rank_changes (guild_id, user_id, typ, vorher, nachher, hinzugefuegt, entfernt, grund, von, created_at) VALUES (?, ?, 'nachtrag', ?, ?, '[]', '[]', ?, ?, ?)",
    )
      .bind(guildId, target, art, rang ?? null, grund ?? null, userId(i), datum)
      .run();
    const embed = {
      title: `🗂️┃Nachtrag: ${NACHTRAG_ARTEN[art]}`,
      description: `Nachträglich eingetragen für <@${target}>.`,
      color: Colors.GREY,
      fields: [
        { name: "Datum", value: `<t:${Math.floor(datum / 1000)}:D>`, inline: true },
        ...(rang ? [{ name: "Rang", value: mention(rang), inline: true }] : []),
        { name: "Eingetragen von", value: `<@${userId(i)}>`, inline: true },
        ...(grund ? [{ name: "Grund / Notiz", value: grund.slice(0, 1024), inline: false }] : []),
      ],
      footer: { text: "Neustadt RP • Nachtrag (keine Rollen geändert)" },
      timestamp: new Date(datum).toISOString(),
    };
    const einstellung = art === "einstellung";
    await akteEintrag(env, guildId, target, embed, { seit: datum, neuSeit: einstellung });
    ctx.waitUntil(log(env, cfg, { ...embed, title: `${embed.title} (Log)` }));
    const akte = await env.DB.prepare("SELECT thread_id FROM personal_files WHERE guild_id = ? AND user_id = ?").bind(guildId, target).first<string>("thread_id");
    return `✅ ${NACHTRAG_ARTEN[art]} vom <t:${Math.floor(datum / 1000)}:D> für <@${target}> nachgetragen${akte ? ` in <#${akte}>` : ""}. Rollen wurden nicht geändert.`;
  });
}

/** /rang akte: Link zur Personalakte (legt sie an, falls nötig) */
async function akteLink(env: Env, ctx: ExecutionContext, i: Interaction, target: string): Promise<Response> {
  const cfg = await getConfig(env, i.guild_id!);
  if (!cfg.personalakten_forum) return reply("⚙️ Personalakten sind noch nicht eingerichtet (`/einstellungen personalakten-forum`).");
  return deferred(env, ctx, i, async () => {
    const first = await env.DB.prepare("SELECT MIN(created_at) AS t FROM rank_changes WHERE guild_id = ? AND user_id = ?").bind(i.guild_id, target).first<number>("t");
    const akte = await akteHolen(env, i.guild_id!, target, first ?? undefined);
    return akte ? `🗂️ Personalakte von <@${target}>: <#${akte.thread_id}>` : "❌ Akte konnte nicht angelegt werden.";
  });
}

/** /rang teamkick: alle Teamrollen (ab Team-Rolle aufwärts) und Warn-Rollen entfernen */
async function teamkick(env: Env, ctx: ExecutionContext, i: Interaction, opts: Record<string, any>): Promise<Response> {
  const guildId = i.guild_id!;
  const target: string = opts.nutzer;
  const grund: string | undefined = opts.grund;
  if (target === userId(i)) return reply("⛔ Du kannst dich nicht selbst aus dem Team entfernen.");
  if (!grund) return reply("❌ Bitte einen Grund angeben.");

  return deferred(env, ctx, i, async () => {
    const [roles, guild, member, cfg] = await Promise.all([
      discord<Role[]>(env, "GET", `/guilds/${guildId}/roles`),
      discord<{ owner_id: string }>(env, "GET", `/guilds/${guildId}`),
      discord<{ roles: string[] }>(env, "GET", `/guilds/${guildId}/members/${target}`),
      getConfig(env, guildId),
    ]);
    const levels = warnRoles(env);
    const pos = new Map(roles.map((r) => [r.id, r.position]));
    const top = (ids: string[]) => Math.max(0, ...ids.filter((r) => !levels.includes(r)).map((r) => pos.get(r) ?? 0));
    if (guild.owner_id !== userId(i) && !hasPerm(i, Perm.ADMINISTRATOR) && top(member.roles) >= top(i.member?.roles ?? [])) {
      return "⛔ Du kannst nur Personen aus dem Team entfernen, deren höchste Rolle unter deiner liegt.";
    }
    if (guild.owner_id !== userId(i) && !hasPerm(i, Perm.ADMINISTRATOR) && top(member.roles) > grenzPos(roles)) return GRENZ_TEXT;
    const teamPos = cfg.team_rolle ? pos.get(cfg.team_rolle) : undefined;
    if (teamPos === undefined) return "⚙️ Keine Team-Rolle eingestellt (`/einstellungen team-rolle`).";
    const managed = new Set(roles.filter((r) => r.managed).map((r) => r.id));
    const toRemove = member.roles.filter((r) => !managed.has(r) && ((pos.get(r) ?? -1) >= teamPos || levels.includes(r)));
    if (!toRemove.length) return `ℹ️ <@${target}> hat keine Teamrollen.`;
    const reason = `Teamkick von ${userId(i)}: ${grund}`.slice(0, 400);
    const removed: string[] = [];
    const failed: string[] = [];
    for (const r of toRemove) {
      await discord(env, "DELETE", `/guilds/${guildId}/members/${target}/roles/${r}`, undefined, reason)
        .then(() => removed.push(r))
        .catch(() => failed.push(r));
    }
    await env.DB.prepare(
      "INSERT INTO rank_changes (guild_id, user_id, typ, vorher, nachher, hinzugefuegt, entfernt, grund, von, created_at) VALUES (?, ?, 'teamkick', NULL, NULL, '[]', ?, ?, ?, ?)",
    )
      .bind(guildId, target, JSON.stringify(removed), grund, userId(i), Date.now())
      .run();
    const embed = {
      title: "🚪┃Teamkick",
      description: `<@${target}> wurde **aus dem Team entfernt**.`,
      color: Colors.RED,
      fields: [
        { name: "Durchgeführt von", value: `<@${userId(i)}>`, inline: true },
        { name: "Grund", value: grund.slice(0, 1024), inline: false },
        ...(removed.length ? [{ name: "➖ Entfernte Rollen", value: list(removed).slice(0, 1024), inline: false }] : []),
      ],
      footer: { text: "Neustadt RP • Teamverwaltung" },
      timestamp: new Date().toISOString(),
    };
    const channel = cfg.uprank_kanal || i.channel_id!;
    await discord(env, "POST", `/channels/${channel}/messages`, { content: `<@${target}>`, allowed_mentions: { users: [target] }, embeds: [embed] });
    ctx.waitUntil(log(env, cfg, { ...embed, title: "🚪┃Teamkick (Log)" }));
    ctx.waitUntil(setPrefix(env, guildId, target, null));
    ctx.waitUntil(akteEintrag(env, guildId, target, embed));
    return `✅ <@${target}> wurde aus dem Team entfernt und in <#${channel}> angekündigt.${failed.length ? `\n⚠️ Nicht entfernt (Bot-Rolle zu niedrig?): ${list(failed)}` : ""}`;
  });
}

/** /rang zusatzrolle nutzer rolle [aktion] [grund] */
async function zusatzrolle(env: Env, ctx: ExecutionContext, i: Interaction, opts: Record<string, any>): Promise<Response> {
  const guildId = i.guild_id!;
  const target: string = opts.nutzer;
  const rolle: string = opts.rolle;
  const entfernen = opts.aktion === "entfernen";
  const grund: string | undefined = opts.grund;
  if (target === userId(i) && !hasPerm(i, Perm.ADMINISTRATOR)) return reply("⛔ Du kannst dir selbst keine Rollen geben oder nehmen.");

  return deferred(env, ctx, i, async () => {
    const [roles, guild] = await Promise.all([
      discord<Role[]>(env, "GET", `/guilds/${guildId}/roles`),
      discord<{ owner_id: string }>(env, "GET", `/guilds/${guildId}`),
    ]);
    const pos = new Map(roles.map((r) => [r.id, r]));
    const role = pos.get(rolle);
    if (!role) return `❌ Rolle ${mention(rolle)} gibt es nicht.`;
    if (role.managed || rolle === guildId) return `❌ ${mention(rolle)} kann nicht vergeben werden (Bot-/Systemrolle).`;
    const myTop = Math.max(0, ...(i.member?.roles ?? []).map((r) => pos.get(r)?.position ?? 0));
    if (guild.owner_id !== userId(i) && !hasPerm(i, Perm.ADMINISTRATOR) && role.position >= myTop) {
      return `⛔ ${mention(rolle)} steht gleich hoch oder über deiner höchsten Rolle.`;
    }
    if (guild.owner_id !== userId(i) && !hasPerm(i, Perm.ADMINISTRATOR) && role.position > grenzPos(roles)) return GRENZ_TEXT;
    const reason = `Zusatzrolle ${entfernen ? "entfernt" : "vergeben"} von ${userId(i)}${grund ? `: ${grund}` : ""}`.slice(0, 400);
    try {
      await discord(env, entfernen ? "DELETE" : "PUT", `/guilds/${guildId}/members/${target}/roles/${rolle}`, undefined, reason);
    } catch {
      return `❌ Das ging nicht. Die Bot-Rolle muss in den Server-Einstellungen **über** ${mention(rolle)} stehen.`;
    }
    await env.DB.prepare(
      "INSERT INTO rank_changes (guild_id, user_id, typ, vorher, nachher, hinzugefuegt, entfernt, grund, von, created_at) VALUES (?, ?, 'zusatzrolle', NULL, NULL, ?, ?, ?, ?, ?)",
    )
      .bind(guildId, target, JSON.stringify(entfernen ? [] : [rolle]), JSON.stringify(entfernen ? [rolle] : []), grund ?? null, userId(i), Date.now())
      .run();
    const cfg = await getConfig(env, guildId);
    const zEmbed = {
      title: entfernen ? "➖ Zusatzrolle entfernt" : "➕ Zusatzrolle vergeben",
      description: `${mention(rolle)} ${entfernen ? "von" : "an"} <@${target}> • durch <@${userId(i)}>${grund ? `\n**Grund:** ${grund}` : ""}`,
      color: entfernen ? Colors.ORANGE : Colors.GREEN,
    };
    ctx.waitUntil(log(env, cfg, zEmbed));
    ctx.waitUntil(akteEintrag(env, guildId, target, zEmbed));
    return `✅ <@${target}> ${entfernen ? "wurde" : "hat"} ${mention(rolle)} ${entfernen ? "entfernt" : "bekommen"}.`;
  });
}

async function verlauf(env: Env, guildId: string, target: string): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT typ, vorher, nachher, hinzugefuegt, entfernt, grund, von, created_at FROM rank_changes WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT 15",
  )
    .bind(guildId, target)
    .all<{ typ: string; vorher: string | null; nachher: string | null; hinzugefuegt: string; entfernt: string; grund: string | null; von: string; created_at: number }>();
  if (!results.length) return reply(`ℹ️ Für <@${target}> gibt es noch keine Rangänderungen.`);
  const lines = results.map((r) => {
    const extra = [
      JSON.parse(r.hinzugefuegt).length ? `➕ ${list(JSON.parse(r.hinzugefuegt))}` : "",
      JSON.parse(r.entfernt).length ? `➖ ${list(JSON.parse(r.entfernt))}` : "",
    ].filter(Boolean).join(" ");
    if (r.typ === "warn" || r.typ === "unwarn") {
      return `${r.typ === "warn" ? "⚠️" : "✅"} <t:${Math.floor(r.created_at / 1000)}:d> ${r.typ === "warn" ? "Warn" : "Warn entfernt"}: ${r.vorher ? mention(r.vorher) : "–"} ➜ ${r.nachher ? mention(r.nachher) : "–"} • von <@${r.von}>${r.grund ? `\n  *${r.grund.slice(0, 100)}*` : ""}`;
    }
    if (r.typ === "nachtrag") {
      return `🗂️ <t:${Math.floor(r.created_at / 1000)}:d> Nachtrag: ${NACHTRAG_ARTEN[r.vorher ?? ""] ?? r.vorher}${r.nachher ? ` ${mention(r.nachher)}` : ""}${r.grund ? ` – ${r.grund.slice(0, 80)}` : ""} • von <@${r.von}>`;
    }
    if (r.typ === "einstellung") {
      return `🎉 <t:${Math.floor(r.created_at / 1000)}:d> Eingestellt als ${r.nachher ? mention(r.nachher) : "–"} • von <@${r.von}>`;
    }
    if (r.typ === "teamkick") {
      return `🚪 <t:${Math.floor(r.created_at / 1000)}:d> Teamkick ${extra} • von <@${r.von}>${r.grund ? `\n  *${r.grund.slice(0, 100)}*` : ""}`;
    }
    if (r.typ === "zusatzrolle") {
      return `🏷️ <t:${Math.floor(r.created_at / 1000)}:d> Zusatzrolle ${extra} • von <@${r.von}>${r.grund ? `\n  *${r.grund.slice(0, 100)}*` : ""}`;
    }
    return `${r.typ === "uprank" ? "📈" : "📉"} <t:${Math.floor(r.created_at / 1000)}:d> ${r.vorher ? mention(r.vorher) : "–"} ➜ ${r.nachher ? mention(r.nachher) : "–"} ${extra} • von <@${r.von}>${r.grund ? `\n  *${r.grund.slice(0, 100)}*` : ""}`;
  });
  return reply({ embeds: [{ title: "📜 Rangverlauf", description: `<@${target}>\n\n${lines.join("\n")}`.slice(0, 4000), color: Colors.BLUE }] });
}

// ---------- Warns ----------

/** Warn-Rollen (Stufe 1, 2, 3 = Teamsperre) aus wrangler.toml */
export function warnRoles(env: Env): string[] {
  return (env.WARN_ROLLEN ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

async function warnCommand(env: Env, ctx: ExecutionContext, i: Interaction, action: "warn" | "unwarn", opts: Record<string, any>): Promise<Response> {
  const guildId = i.guild_id!;
  const target: string = opts.nutzer;
  const grund: string | undefined = opts.grund;
  const levels = warnRoles(env);
  if (levels.length < 3) return reply("⚙️ Die Warn-Rollen sind nicht eingerichtet (WARN_ROLLEN in wrangler.toml).");
  if (target === userId(i)) return reply("⛔ Du kannst dich nicht selbst verwarnen.");
  if (action === "warn" && !grund) return reply("❌ Bitte einen Grund angeben.");

  return deferred(env, ctx, i, async () => {
    const [roles, guild, member] = await Promise.all([
      discord<Role[]>(env, "GET", `/guilds/${guildId}/roles`),
      discord<{ owner_id: string }>(env, "GET", `/guilds/${guildId}`),
      discord<{ roles: string[] }>(env, "GET", `/guilds/${guildId}/members/${target}`),
    ]);
    const pos = new Map(roles.map((r) => [r.id, r.position]));
    const top = (ids: string[]) => Math.max(0, ...ids.filter((r) => !levels.includes(r)).map((r) => pos.get(r) ?? 0));
    const isOwner = guild.owner_id === userId(i);
    if (!isOwner && top(member.roles) >= top(i.member?.roles ?? [])) {
      return "⛔ Du kannst nur Personen verwarnen, deren höchste Rolle unter deiner liegt.";
    }

    // Aktuelle Stufe = höchste Warn-Rolle, die die Person hat (0 = keine)
    const current = levels.reduce((lvl, r, idx) => (member.roles.includes(r) ? idx + 1 : lvl), 0);
    let next: number;
    if (action === "warn") {
      if (current >= 3) return `ℹ️ <@${target}> hat bereits die höchste Stufe (${mention(levels[2])}).`;
      next = current + 1;
      if (next === 3 && (opts.sperre_tage === undefined || opts.sperre_tage === null)) {
        return `❌ Das wäre der **3. Warn (Teamsperre)**. Bitte gib mit \`sperre_tage\` an, wie lange die Sperre läuft (0 = unbefristet).`;
      }
    } else {
      if (current === 0) return `ℹ️ <@${target}> hat keinen Warn.`;
      next = opts.alle ? 0 : current - 1;
    }

    const reason = `${action} von ${userId(i)}${grund ? `: ${grund}` : ""}`.slice(0, 400);
    // Alle Warn-Rollen entfernen, die nicht zur neuen Stufe passen, dann die neue vergeben
    for (const r of levels) {
      if (member.roles.includes(r) && r !== levels[next - 1]) {
        await discord(env, "DELETE", `/guilds/${guildId}/members/${target}/roles/${r}`, undefined, reason);
      }
    }
    if (next > 0) await discord(env, "PUT", `/guilds/${guildId}/members/${target}/roles/${levels[next - 1]}`, undefined, reason);

    const cfg = await getConfig(env, guildId);
    const sperre = action === "warn" && next === 3;
    const sperreTage = sperre ? Math.max(0, Math.trunc(Number(opts.sperre_tage))) : 0;
    const now = Date.now();
    let ablauf: number | null;
    if (action === "warn") {
      // Teamsperre: Sperr-Ende (null = unbefristet). Warn 1/2: eigene Laufzeit oder Standard 30 Tage.
      const tage = opts.ablauf_tage ? Math.max(1, Math.trunc(Number(opts.ablauf_tage))) : 30;
      ablauf = sperre ? (sperreTage > 0 ? now + sperreTage * 86_400_000 : null) : now + tage * 86_400_000;
    } else {
      // Unwarn: die darunterliegende Stufe behält ihr eigenes Ablaufdatum
      ablauf = next > 0 ? await warnExpiry(env, guildId, target, levels, next) : null;
    }
    let removedTeam: string[] = [];
    let restored: string[] = [];
    let teamNote = "";
    if (sperre) {
      // Teamsperre: alle Rollen ab der Team-Rolle aufwärts entfernen (werden beim Unwarn zurückgegeben)
      const teamPos = cfg.team_rolle ? pos.get(cfg.team_rolle) : undefined;
      if (teamPos === undefined) {
        teamNote = "\n⚠️ Keine Team-Rolle eingestellt (`/einstellungen team-rolle`), deshalb wurden keine Teamrollen entfernt.";
      } else {
        const managed = new Set(roles.filter((r) => r.managed).map((r) => r.id));
        const toRemove = member.roles.filter((r) => !levels.includes(r) && !managed.has(r) && (pos.get(r) ?? -1) >= teamPos);
        const failed: string[] = [];
        for (const r of toRemove) {
          await discord(env, "DELETE", `/guilds/${guildId}/members/${target}/roles/${r}`, undefined, `Teamsperre: ${reason}`)
            .then(() => removedTeam.push(r))
            .catch(() => failed.push(r));
        }
        if (failed.length) teamNote = `\n⚠️ Nicht entfernt (Bot-Rolle zu niedrig?): ${list(failed)}`;
      }
    } else if (action === "unwarn" && current === 3) {
      // Teamsperre aufgehoben: Rollen von der letzten Sperre zurückgeben
      const last = await env.DB.prepare(
        "SELECT entfernt FROM rank_changes WHERE guild_id = ? AND user_id = ? AND typ = 'warn' AND nachher = ? ORDER BY id DESC LIMIT 1",
      )
        .bind(guildId, target, levels[2])
        .first<{ entfernt: string }>();
      for (const r of JSON.parse(last?.entfernt ?? "[]") as string[]) {
        await discord(env, "PUT", `/guilds/${guildId}/members/${target}/roles/${r}`, undefined, `Teamsperre aufgehoben: ${reason}`)
          .then(() => restored.push(r))
          .catch(() => {});
      }
    }

    const before = current ? levels[current - 1] : null;
    const after = next ? levels[next - 1] : null;
    await env.DB.prepare(
      "INSERT INTO rank_changes (guild_id, user_id, typ, vorher, nachher, hinzugefuegt, entfernt, grund, von, created_at, ablauf) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(guildId, target, action, before, after, JSON.stringify(restored), JSON.stringify(removedTeam), grund ?? null, userId(i), Date.now(), ablauf)
      .run();

    const embed =
      action === "warn"
        ? {
            title: sperre ? "⛔┃Teamsperre" : `⚠️┃Teamwarn (${next}/3)`,
            description: sperre
              ? `<@${target}> hat den **3. Warn** erhalten und ist damit **für das Team gesperrt**.${removedTeam.length ? " Die Teamrollen wurden entfernt." : ""}`
              : `<@${target}> hat einen Warn erhalten.${next === 2 ? " Beim nächsten Warn folgt die **Teamsperre**." : ""}\nDieser Warn läuft <t:${Math.floor(ablauf! / 1000)}:R> ab (<t:${Math.floor(ablauf! / 1000)}:d>).`,
            color: sperre ? Colors.RED : Colors.ORANGE,
            fields: [
              { name: "Stufe", value: mention(after!), inline: true },
              ...(sperre
                ? [{ name: "Dauer", value: ablauf ? `${sperreTage} Tag${sperreTage === 1 ? "" : "e"} • endet <t:${Math.floor(ablauf / 1000)}:f> (<t:${Math.floor(ablauf / 1000)}:R>)` : "**unbefristet**", inline: false }]
                : []),
              { name: "Durchgeführt von", value: `<@${userId(i)}>`, inline: true },
              { name: "Grund", value: grund!.slice(0, 1024), inline: false },
              ...(removedTeam.length ? [{ name: "➖ Entfernte Teamrollen", value: list(removedTeam).slice(0, 1024), inline: false }] : []),
            ],
          }
        : {
            title: "✅┃Warn entfernt",
            description: `Bei <@${target}> wurde ${opts.alle ? "**jeder Warn**" : "ein Warn"} entfernt.`,
            color: Colors.GREEN,
            fields: [
              { name: "Vorher", value: before ? mention(before) : "–", inline: true },
              { name: "Jetzt", value: after ? mention(after) : "kein Warn", inline: true },
              { name: "Durchgeführt von", value: `<@${userId(i)}>`, inline: true },
              ...(grund ? [{ name: "Grund", value: grund.slice(0, 1024), inline: false }] : []),
              ...(restored.length ? [{ name: "➕ Zurückgegebene Teamrollen", value: list(restored).slice(0, 1024), inline: false }] : []),
            ],
          };
    const full = { ...embed, footer: { text: "Neustadt RP • Teamverwaltung" }, timestamp: new Date().toISOString() };

    const channel = cfg.uprank_kanal || i.channel_id!;
    await discord(env, "POST", `/channels/${channel}/messages`, {
      content: `<@${target}>`,
      allowed_mentions: { users: [target] },
      embeds: [full],
    });
    ctx.waitUntil(log(env, cfg, { ...full, title: `${full.title} (Log)` }));
    ctx.waitUntil(akteEintrag(env, guildId, target, embed));
    return `✅ ${action === "warn" ? `Warn ${next}/3` : "Warn entfernt"} für <@${target}> und in <#${channel}> angekündigt.${teamNote}`;
  });
}

// ---------- Ablauf nach 30 Tagen ----------

export const WARN_ABLAUF_MS = 30 * 86_400_000;

/** Ablauf eines Warns: eigenes Datum, sonst 30 Tage ab Vergabe. */
export const effektiverAblauf = (r: { created_at: number; ablauf: number | null }) => r.ablauf ?? r.created_at + WARN_ABLAUF_MS;

/** Ablaufdatum der Warn-Stufe 1 oder 2 (aus dem letzten Warn, der diese Stufe vergeben hat). */
async function warnExpiry(env: Env, guildId: string, user: string, levels: string[], level: number): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT created_at, ablauf FROM rank_changes WHERE guild_id = ? AND user_id = ? AND typ = 'warn' AND nachher = ? ORDER BY id DESC LIMIT 1",
  )
    .bind(guildId, user, levels[level - 1])
    .first<{ created_at: number; ablauf: number | null }>();
  return row ? effektiverAblauf(row) : Date.now() + WARN_ABLAUF_MS;
}

/**
 * Cron (stündlich):
 * - Jeder Warn hat ein eigenes Ablaufdatum (ablauf_tage, Standard 30 Tage). Läuft die
 *   aktuelle Stufe ab, fällt man auf die nächste noch gültige Stufe darunter.
 * - Die Teamsperre (3. Warn) endet zum angegebenen Datum: zurück auf den 2. Warn (noch 30 Tage),
 *   die entfernten Teamrollen werden zurückgegeben. Unbefristete Sperren laufen nicht ab.
 */
export async function expireWarns(env: Env) {
  const levels = warnRoles(env);
  if (levels.length < 3) return;
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT rc.guild_id, rc.user_id, rc.nachher, rc.entfernt FROM rank_changes rc
     WHERE rc.typ IN ('warn', 'unwarn') AND rc.nachher IS NOT NULL
       AND ((rc.nachher != ? AND COALESCE(rc.ablauf, rc.created_at + ?) < ?) OR (rc.nachher = ? AND rc.ablauf IS NOT NULL AND rc.ablauf < ?))
       AND rc.id = (SELECT MAX(r2.id) FROM rank_changes r2 WHERE r2.guild_id = rc.guild_id AND r2.user_id = rc.user_id AND r2.typ IN ('warn', 'unwarn'))
     LIMIT 3`,
  )
    .bind(levels[2], WARN_ABLAUF_MS, now, levels[2], now)
    .all<{ guild_id: string; user_id: string; nachher: string; entfernt: string }>();

  for (const r of results) {
    const level = levels.indexOf(r.nachher) + 1;
    const sperreEnde = level === 3;
    // Jede Stufe hat ihr eigenes Ablaufdatum: alle schon abgelaufenen Stufen darunter gleich mit entfernen.
    // Nach einer Teamsperre bleibt der 2. Warn noch 30 Tage.
    let next = level - 1;
    let nextAblauf: number | null = null;
    if (sperreEnde) nextAblauf = now + WARN_ABLAUF_MS;
    else {
      while (next > 0) {
        nextAblauf = await warnExpiry(env, r.guild_id, r.user_id, levels, next);
        if (nextAblauf > now) break;
        next--;
        nextAblauf = null;
      }
    }
    const text = sperreEnde ? "Teamsperre abgelaufen" : "Warn automatisch abgelaufen (30 Tage)";
    try {
      let roles: string[] | null = null;
      try {
        roles = (await discord<{ roles: string[] }>(env, "GET", `/guilds/${r.guild_id}/members/${r.user_id}`)).roles;
      } catch {
        roles = null; // nicht mehr auf dem Server
      }
      const restored: string[] = [];
      if (roles) {
        if (roles.includes(r.nachher)) await discord(env, "DELETE", `/guilds/${r.guild_id}/members/${r.user_id}/roles/${r.nachher}`, undefined, text);
        if (next > 0) await discord(env, "PUT", `/guilds/${r.guild_id}/members/${r.user_id}/roles/${levels[next - 1]}`, undefined, text);
        if (sperreEnde) {
          for (const role of JSON.parse(r.entfernt || "[]") as string[]) {
            await discord(env, "PUT", `/guilds/${r.guild_id}/members/${r.user_id}/roles/${role}`, undefined, text)
              .then(() => restored.push(role))
              .catch(() => {});
          }
        }
      }
      await env.DB.prepare(
        "INSERT INTO rank_changes (guild_id, user_id, typ, vorher, nachher, hinzugefuegt, grund, von, created_at, ablauf) VALUES (?, ?, 'unwarn', ?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(r.guild_id, r.user_id, r.nachher, next ? levels[next - 1] : null, JSON.stringify(restored), sperreEnde ? "Teamsperre abgelaufen" : "Automatisch abgelaufen", env.DISCORD_APPLICATION_ID, Date.now(), next ? nextAblauf : null)
        .run();
      const cfg = await getConfig(env, r.guild_id);
      const embed = {
        title: sperreEnde ? "🔓┃Teamsperre beendet" : "⌛ Warn abgelaufen",
        description: `<@${r.user_id}>: ${mention(r.nachher)} ➜ ${next ? mention(levels[next - 1]) : "kein Warn"}${sperreEnde ? "" : " (Laufzeit abgelaufen)"}${restored.length ? `\n➕ Zurückgegebene Teamrollen: ${list(restored)}` : ""}${roles ? "" : "\n*Person ist nicht mehr auf dem Server.*"}`,
        color: Colors.GREEN,
      };
      await log(env, cfg, embed);
      await akteEintrag(env, r.guild_id, r.user_id, embed);
      if (sperreEnde && roles && cfg.uprank_kanal) {
        await discord(env, "POST", `/channels/${cfg.uprank_kanal}/messages`, {
          content: `<@${r.user_id}>`, allowed_mentions: { users: [r.user_id] },
          embeds: [{ ...embed, footer: { text: "Neustadt RP • Teamverwaltung" }, timestamp: new Date().toISOString() }],
        }).catch(() => {});
      }
    } catch (err) {
      console.error("Warn-Ablauf fehlgeschlagen", err);
    }
  }
}
