import type { Env } from "../env";
import {
  button, ButtonStyle, Colors, discord, displayName, hasPerm, Perm, reply, row, userId, type Interaction,
} from "../discord";
import { getConfig, isTeam, setConfig } from "../config";
import { log } from "./log";

/** Schicht-Logs (Start/Ende) in den eigenen Kanal (/einstellungen schicht-log-kanal); ohne Kanal kein Log. */
function schichtLog(env: Env, cfg: Record<string, string>, embed: Record<string, unknown>) {
  if (!cfg.schicht_log_kanal) return Promise.resolve();
  return log(env, { ...cfg, log_kanal: cfg.schicht_log_kanal }, { footer: { text: "Neustadt RP • Schichten" }, ...embed });
}

// ---------- Zeit-Helfer (Woche = Montag 00:00 bis Montag 00:00, deutsche Zeit) ----------

const TZ = "Europe/Berlin";
const DAY = 86_400_000;

/** Versatz von Berlin zu UTC in ms zum Zeitpunkt t. */
function berlinOffset(t: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(t)).map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** Beginn der Woche (Montag 00:00 Berlin) als UTC-ms. */
export function weekStart(t = Date.now()): number {
  const local = t + berlinOffset(t);
  const d = new Date(local);
  const weekday = (d.getUTCDay() + 6) % 7; // Mo = 0
  const localMidnightMonday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - weekday * DAY;
  return localMidnightMonday - berlinOffset(localMidnightMonday);
}

/** ISO-Kalenderwoche für Anzeige. */
export function weekNumber(t = Date.now()): number {
  const local = new Date(t + berlinOffset(t));
  const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d.getTime() - firstThursday.getTime()) / DAY - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}

export function fmtDuration(ms: number): string {
  const totalMin = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? `${h} Std ${m} Min` : `${m} Min`;
}

// ---------- Daten ----------

interface Shift {
  id: number;
  guild_id: string;
  user_id: string;
  user_name: string | null;
  started_at: number;
  ended_at: number | null;
  paused_ms: number;
  pause_started_at: number | null;
  status: "aktiv" | "pausiert" | "beendet";
}

/** Reine Arbeitszeit einer Schicht (ohne Pausen). */
export function shiftDuration(s: Pick<Shift, "started_at" | "ended_at" | "paused_ms" | "pause_started_at">, now = Date.now()): number {
  const end = s.ended_at ?? now;
  const runningPause = s.pause_started_at ? end - s.pause_started_at : 0;
  return Math.max(0, end - s.started_at - s.paused_ms - runningPause);
}

async function openShift(env: Env, guildId: string, uid: string) {
  return env.DB.prepare("SELECT * FROM shifts WHERE guild_id = ? AND user_id = ? AND status != 'beendet' ORDER BY id DESC LIMIT 1")
    .bind(guildId, uid)
    .first<Shift>();
}

interface WeekEntry {
  userId: string;
  name: string;
  ms: number;
  status: "aktiv" | "pausiert" | null;
  shifts: number;
}

/** Summen pro Person für die Woche ab `from`. */
async function weekTotals(env: Env, guildId: string, from: number, to: number, now = Date.now()): Promise<WeekEntry[]> {
  const [shifts, adjustments] = await Promise.all([
    env.DB.prepare("SELECT * FROM shifts WHERE guild_id = ? AND started_at >= ? AND started_at < ?").bind(guildId, from, to).all<Shift>(),
    env.DB.prepare("SELECT user_id, SUM(minutes) AS minutes FROM shift_adjustments WHERE guild_id = ? AND created_at >= ? AND created_at < ? GROUP BY user_id")
      .bind(guildId, from, to)
      .all<{ user_id: string; minutes: number }>(),
  ]);
  const map = new Map<string, WeekEntry>();
  const get = (id: string, name?: string | null) => {
    let e = map.get(id);
    if (!e) map.set(id, (e = { userId: id, name: name ?? id, ms: 0, status: null, shifts: 0 }));
    if (name) e.name = name;
    return e;
  };
  for (const s of shifts.results) {
    const e = get(s.user_id, s.user_name);
    e.ms += shiftDuration(s, Math.min(now, to));
    e.shifts++;
    if (s.status !== "beendet") e.status = s.status;
  }
  for (const a of adjustments.results) get(a.user_id).ms += a.minutes * 60_000;
  // Laufende Schichten aus der Vorwoche trotzdem als "im Dienst" anzeigen
  if (to > now) {
    const running = await env.DB.prepare("SELECT user_id, user_name, status FROM shifts WHERE guild_id = ? AND status != 'beendet' AND started_at < ?")
      .bind(guildId, from)
      .all<{ user_id: string; user_name: string; status: "aktiv" | "pausiert" }>();
    for (const r of running.results) get(r.user_id, r.user_name).status = r.status;
  }
  return [...map.values()].sort((a, b) => b.ms - a.ms);
}

// ---------- Quoten (Person > Rolle > Standard) ----------

/** Quote in ms für eine Person: eigene Quote > höchste Rollen-Quote > Standard-Quote. */
export function quotaFor(cfg: Record<string, string>, uid: string, roles: string[]): number {
  const own = cfg[`schicht_quote_nutzer_${uid}`];
  if (own !== undefined) return Math.round(Number(own) * 60_000);
  const roleQuotas = roles.map((r) => cfg[`schicht_quote_rolle_${r}`]).filter((v) => v !== undefined).map(Number);
  if (roleQuotas.length) return Math.round(Math.max(...roleQuotas) * 60_000);
  return Math.round(Number(cfg.schicht_quote || 0) * 60_000);
}

export async function rememberRoles(env: Env, guildId: string, uid: string, roles: string[] | undefined) {
  if (!roles) return;
  await env.DB.prepare(
    "INSERT INTO member_roles (guild_id, user_id, roles, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(guild_id, user_id) DO UPDATE SET roles = excluded.roles, updated_at = excluded.updated_at WHERE member_roles.roles != excluded.roles OR member_roles.updated_at < excluded.updated_at - 43200000",
  )
    .bind(guildId, uid, JSON.stringify(roles), Date.now())
    .run();
}

/** Rollen aus dem Zwischenspeicher; fehlende (oder > 1 Tag alte) werden bei Discord nachgeladen. */
async function rolesFor(env: Env, guildId: string, uids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!uids.length) return out;
  const { results } = await env.DB.prepare(
    `SELECT user_id, roles, updated_at FROM member_roles WHERE guild_id = ? AND user_id IN (${uids.map(() => "?").join(",")})`,
  )
    .bind(guildId, ...uids)
    .all<{ user_id: string; roles: string; updated_at: number }>();
  const stale: string[] = [];
  for (const r of results) {
    out.set(r.user_id, JSON.parse(r.roles));
    if (Date.now() - r.updated_at > DAY) stale.push(r.user_id);
  }
  for (const uid of [...uids.filter((u) => !out.has(u)), ...stale].slice(0, 25)) {
    try {
      const m = await discord<{ roles: string[] }>(env, "GET", `/guilds/${guildId}/members/${uid}`);
      out.set(uid, m.roles);
      await rememberRoles(env, guildId, uid, m.roles);
    } catch {
      if (!out.has(uid)) out.set(uid, []); // nicht mehr auf dem Server
    }
  }
  return out;
}

function quotaSummary(cfg: Record<string, string>, guildId: string): string[] {
  const lines: string[] = [];
  const std = Number(cfg.schicht_quote || 0);
  lines.push(`**Standard:** ${std ? fmtDuration(std * 60_000) : "keine"}`);
  for (const [k, v] of Object.entries(cfg)) {
    const m = k.match(/^schicht_quote_(rolle|nutzer)_(\d+)$/);
    if (!m) continue;
    const who = m[1] === "rolle" ? (m[2] === guildId ? "@everyone" : `<@&${m[2]}>`) : `<@${m[2]}>`;
    lines.push(`${m[1] === "rolle" ? "👥" : "👤"} ${who}: ${Number(v) ? fmtDuration(Number(v) * 60_000) : "keine Quote"}`);
  }
  return lines;
}

// ---------- Leaderboard ----------

function leaderboardEmbed(entries: WeekEntry[], cfg: Record<string, string>, from: number, final: boolean, roles: Map<string, string[]>) {
  const quotaOf = (e: WeekEntry) => quotaFor(cfg, e.userId, roles.get(e.userId) ?? []);
  const medals = ["🥇", "🥈", "🥉"];
  const lines = entries.slice(0, 30).map((e, idx) => {
    const status = e.status === "aktiv" ? " 🟢" : e.status === "pausiert" ? " ⏸️" : "";
    const quota = quotaOf(e);
    const q = quota ? (e.ms >= quota ? ` ✅ (${fmtDuration(quota)})` : ` ❌ ${Math.floor((e.ms / quota) * 100)} % von ${fmtDuration(quota)}`) : "";
    return `${medals[idx] ?? `**${idx + 1}.**`} <@${e.userId}>: **${fmtDuration(e.ms)}**${q}${status}`;
  });
  const withQuota = entries.filter((e) => quotaOf(e) > 0);
  const reached = withQuota.filter((e) => e.ms >= quotaOf(e)).length;
  const now = Math.floor(Date.now() / 1000);
  const footer = [
    withQuota.length ? `🎯 Quote erfüllt: **${reached}/${withQuota.length}**` : "🎯 Keine Quote gesetzt",
    final ? "🏁 Endstand dieser Woche" : `🔄 Aktualisiert <t:${now}:R> • 🟢 im Dienst • ⏸️ Pause`,
  ].join("\n");
  return {
    title: `📊 Schicht-Leaderboard – KW ${weekNumber(from + DAY)}${final ? " (Endstand)" : ""}`,
    description: `${lines.length ? lines.join("\n") : "*Diese Woche wurde noch keine Schicht gestartet.*"}\n\n${footer}`.slice(0, 4000),
    color: final ? Colors.GREY : Colors.BLUE,
    footer: { text: "Neustadt RP • Schichtzeiten" },
  };
}

/** Aktualisiert (oder erstellt) die Leaderboard-Nachricht. Fehler werden nur geloggt. */
export async function updateLeaderboard(env: Env, guildId: string, cfgIn?: Record<string, string>, forceNewIn?: string) {
  try {
    const cfg = cfgIn ?? (await getConfig(env, guildId));
    const channel = forceNewIn ?? cfg.schicht_leaderboard;
    if (!channel) return;
    const from = weekStart();
    const totals = await weekTotals(env, guildId, from, from + 7 * DAY);
    const embed = leaderboardEmbed(totals, cfg, from, false, await rolesFor(env, guildId, totals.slice(0, 30).map((e) => e.userId)));
    const old = await env.DB.prepare("SELECT channel_id, message_ids FROM posted_messages WHERE guild_id = ? AND key = 'schicht-leaderboard'")
      .bind(guildId)
      .first<{ channel_id: string; message_ids: string }>();
    if (old && !forceNewIn && old.channel_id === channel) {
      const [id] = JSON.parse(old.message_ids) as string[];
      try {
        await discord(env, "PATCH", `/channels/${channel}/messages/${id}`, { embeds: [embed] });
        return;
      } catch {
        /* Nachricht gelöscht → neu posten */
      }
    }
    const msg = await discord<{ id: string }>(env, "POST", `/channels/${channel}/messages`, { embeds: [embed], allowed_mentions: { parse: [] } });
    await env.DB.prepare(
      "INSERT INTO posted_messages (guild_id, key, channel_id, message_ids) VALUES (?, 'schicht-leaderboard', ?, ?) ON CONFLICT(guild_id, key) DO UPDATE SET channel_id = excluded.channel_id, message_ids = excluded.message_ids",
    )
      .bind(guildId, channel, JSON.stringify([msg.id]))
      .run();
  } catch (err) {
    console.error("Leaderboard-Update fehlgeschlagen", err);
  }
}

/** Cron: Leaderboard auffrischen und bei Wochenwechsel den Endstand festhalten. */
export async function scheduledLeaderboards(env: Env) {
  const { results } = await env.DB.prepare("SELECT guild_id FROM config WHERE key = 'schicht_leaderboard'").all<{ guild_id: string }>();
  for (const { guild_id } of results) {
    const cfg = await getConfig(env, guild_id);
    const current = weekStart();
    const last = Number(cfg.schicht_woche || 0);
    if (last && last < current) {
      // Alte Nachricht als Endstand der Vorwoche einfrieren, dann neue Nachricht für die neue Woche
      const old = await env.DB.prepare("SELECT channel_id, message_ids FROM posted_messages WHERE guild_id = ? AND key = 'schicht-leaderboard'")
        .bind(guild_id)
        .first<{ channel_id: string; message_ids: string }>();
      if (old) {
        const totals = await weekTotals(env, guild_id, last, last + 7 * DAY);
        const embed = leaderboardEmbed(totals, cfg, last, true, await rolesFor(env, guild_id, totals.slice(0, 30).map((e) => e.userId)));
        await discord(env, "PATCH", `/channels/${old.channel_id}/messages/${JSON.parse(old.message_ids)[0]}`, { embeds: [embed] }).catch(() => {});
      }
      await setConfig(env, guild_id, "schicht_woche", String(current));
      await updateLeaderboard(env, guild_id, cfg, cfg.schicht_leaderboard);
      continue;
    }
    if (!last) await setConfig(env, guild_id, "schicht_woche", String(current));
    // Nur auffrischen, wenn gerade jemand im Dienst ist (sonst ändert sich nichts).
    // Start/Pause/Ende aktualisieren das Leaderboard ohnehin sofort.
    const running = await env.DB.prepare("SELECT 1 FROM shifts WHERE guild_id = ? AND status != 'beendet' LIMIT 1").bind(guild_id).first();
    if (running) await updateLeaderboard(env, guild_id, cfg);
  }
}

// ---------- Panel & Knöpfe ----------

export function schichtPanelMessage() {
  return {
    embeds: [
      {
        title: "⏱️┃Schichtzeit-System",
        description:
          "Hier erfasst du deine Dienstzeit.\n\n🟢 **Schicht starten**: Dienst beginnt\n⏸️ **Pause / Fortsetzen**: Schicht pausieren oder weitermachen\n🔴 **Schicht beenden**: Dienst endet, Zeit wird gespeichert\n📋 **Schicht sehen**: deine Zeit diese Woche und deine Quote\n\nPausen zählen nicht zur Schichtzeit. Die Woche beginnt montags um 00:00 Uhr.",
        color: Colors.BLUE,
        footer: { text: "Neustadt RP • Schichtzeiten" },
      },
    ],
    components: [
      row(
        button("schicht:start", "Schicht starten", ButtonStyle.SUCCESS, "🟢"),
        button("schicht:pause", "Pause / Fortsetzen", ButtonStyle.SECONDARY, "⏸️"),
        button("schicht:end", "Schicht beenden", ButtonStyle.DANGER, "🔴"),
        button("schicht:view", "Schicht sehen", ButtonStyle.PRIMARY, "📋"),
      ),
    ],
  };
}

function mayUseShifts(i: Interaction, cfg: Record<string, string>): boolean {
  if (!cfg.schicht_rolle) return true;
  return isTeam(i, cfg) || (i.member?.roles ?? []).includes(cfg.schicht_rolle);
}

export async function handleSchichtButton(env: Env, ctx: ExecutionContext, i: Interaction, action: string): Promise<Response> {
  const guildId = i.guild_id!;
  const uid = userId(i);
  const cfg = await getConfig(env, guildId);
  const myRoles = i.member?.roles ?? [];
  ctx.waitUntil(rememberRoles(env, guildId, uid, myRoles));
  if (action === "view") return reply(await viewText(env, guildId, uid, cfg, true, myRoles));
  if (!mayUseShifts(i, cfg)) return reply(`⛔ Nur Mitglieder mit <@&${cfg.schicht_rolle}> können Schichten erfassen.`);

  const now = Date.now();
  const shift = await openShift(env, guildId, uid);
  let msg: string;

  if (action === "start") {
    if (shift) return reply(`ℹ️ Du bist schon im Dienst (seit <t:${Math.floor(shift.started_at / 1000)}:t>${shift.status === "pausiert" ? ", gerade pausiert" : ""}).`);
    await env.DB.prepare("INSERT INTO shifts (guild_id, user_id, user_name, started_at) VALUES (?, ?, ?, ?)")
      .bind(guildId, uid, displayName(i), now)
      .run();
    msg = `🟢 Schicht gestartet um <t:${Math.floor(now / 1000)}:t>. Guten Dienst!`;
    ctx.waitUntil(schichtLog(env, cfg, {
      title: "🟢 Schicht gestartet",
      description: `<@${uid}> hat seine Schicht gestartet.\n🕒 <t:${Math.floor(now / 1000)}:f>`,
      color: Colors.GREEN,
    }));
  } else if (action === "pause") {
    if (!shift) return reply("ℹ️ Du hast gerade keine Schicht. Starte zuerst eine.");
    if (shift.status === "aktiv") {
      await env.DB.prepare("UPDATE shifts SET status = 'pausiert', pause_started_at = ? WHERE id = ?").bind(now, shift.id).run();
      msg = `⏸️ Schicht pausiert. Bisher: **${fmtDuration(shiftDuration(shift, now))}**. Drück nochmal, um weiterzumachen.`;
    } else {
      const paused = now - (shift.pause_started_at ?? now);
      await env.DB.prepare("UPDATE shifts SET status = 'aktiv', paused_ms = paused_ms + ?, pause_started_at = NULL WHERE id = ?")
        .bind(paused, shift.id)
        .run();
      msg = `▶️ Schicht fortgesetzt (Pause: ${fmtDuration(paused)}).`;
    }
  } else {
    if (!shift) return reply("ℹ️ Du hast gerade keine Schicht.");
    const final = await endShift(env, shift, now, uid);
    ctx.waitUntil(schichtLog(env, cfg, {
      title: "🔴 Schicht beendet",
      description: `<@${uid}> hat seine Schicht beendet.\n🕒 <t:${Math.floor(shift.started_at / 1000)}:t> – <t:${Math.floor(now / 1000)}:t> • Dauer: **${fmtDuration(final)}**`,
      color: Colors.RED,
    }));
    msg = `🔴 Schicht beendet. Dauer: **${fmtDuration(final)}**.\n\n${await viewText(env, guildId, uid, cfg, false, myRoles)}`;
  }
  ctx.waitUntil(updateLeaderboard(env, guildId, cfg));
  return reply(msg);
}

async function endShift(env: Env, shift: Shift, now: number, by: string): Promise<number> {
  const paused = shift.pause_started_at ? now - shift.pause_started_at : 0;
  await env.DB.prepare(
    "UPDATE shifts SET status = 'beendet', ended_at = ?, paused_ms = paused_ms + ?, pause_started_at = NULL, ended_by = ? WHERE id = ?",
  )
    .bind(now, paused, by, shift.id)
    .run();
  return shiftDuration({ ...shift, ended_at: now, paused_ms: shift.paused_ms + paused, pause_started_at: null }, now);
}

async function viewText(env: Env, guildId: string, uid: string, cfg: Record<string, string>, withHeader: boolean, roles?: string[]): Promise<string> {
  const from = weekStart();
  const totals = await weekTotals(env, guildId, from, from + 7 * DAY);
  const idx = totals.findIndex((e) => e.userId === uid);
  const me = totals[idx];
  const ms = me?.ms ?? 0;
  const quota = quotaFor(cfg, uid, roles ?? (await rolesFor(env, guildId, [uid])).get(uid) ?? []);
  const current = await openShift(env, guildId, uid);
  const lines: string[] = [];
  if (withHeader) lines.push(`📋 **Schichtzeit von <@${uid}> – KW ${weekNumber()}**`);
  lines.push(`⏱️ Diese Woche: **${fmtDuration(ms)}** in ${me?.shifts ?? 0} Schicht(en)`);
  if (quota) {
    const pct = Math.min(100, Math.floor((ms / quota) * 100));
    const bar = "▰".repeat(Math.round(pct / 10)) + "▱".repeat(10 - Math.round(pct / 10));
    lines.push(`🎯 Quote: ${fmtDuration(quota)} • ${bar} ${pct} %${ms >= quota ? " ✅ erfüllt" : ` • noch ${fmtDuration(quota - ms)}`}`);
  }
  if (idx >= 0) lines.push(`🏆 Platz ${idx + 1} von ${totals.length}`);
  if (current) {
    lines.push(
      `${current.status === "aktiv" ? "🟢 Im Dienst" : "⏸️ Pausiert"} seit <t:${Math.floor(current.started_at / 1000)}:t> • aktuelle Schicht: ${fmtDuration(shiftDuration(current))}`,
    );
  } else if (withHeader) lines.push("⚪ Nicht im Dienst");
  return lines.join("\n");
}

// ---------- /schicht ----------

export async function schichtCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const guildId = i.guild_id!;
  const sub = i.data.options[0];
  const opts = Object.fromEntries((sub.options ?? []).map((o: any) => [o.name, o.value]));
  const cfg = await getConfig(env, guildId);
  const admin = hasPerm(i, Perm.MANAGE_GUILD);
  const team = isTeam(i, cfg);

  if (sub.name === "ansehen") {
    const target: string = opts.nutzer ?? userId(i);
    if (target !== userId(i) && !team) return reply("⛔ Nur das Team kann die Zeiten anderer sehen.");
    const targetRoles: string[] | undefined =
      target === userId(i) ? i.member?.roles : i.data.resolved?.members?.[target]?.roles;
    if (targetRoles) ctx.waitUntil(rememberRoles(env, guildId, target, targetRoles));
    return reply(await viewText(env, guildId, target, cfg, true, targetRoles));
  }

  if (sub.name === "quote") {
    if (!admin) return reply("⛔ Nur Admins (Server verwalten) können Quoten setzen.");
    if (opts.rolle && opts.nutzer) return reply("❌ Bitte entweder eine Rolle **oder** eine Person angeben, nicht beides.");
    const minutes = Math.round(Number(opts.stunden) * 60);
    const nice = minutes > 0 ? `**${fmtDuration(minutes * 60_000)}** pro Woche` : "**keine Quote**";
    if (opts.nutzer) {
      if (opts.entfernen) await setConfig(env, guildId, `schicht_quote_nutzer_${opts.nutzer}`, null);
      else await setConfig(env, guildId, `schicht_quote_nutzer_${opts.nutzer}`, String(Math.max(0, minutes)));
      ctx.waitUntil(updateLeaderboard(env, guildId));
      return reply(opts.entfernen ? `🎯 Eigene Quote von <@${opts.nutzer}> entfernt (es gilt wieder Rolle/Standard).` : `🎯 Quote für <@${opts.nutzer}>: ${nice}.`);
    }
    if (opts.rolle) {
      if (opts.entfernen) await setConfig(env, guildId, `schicht_quote_rolle_${opts.rolle}`, null);
      else await setConfig(env, guildId, `schicht_quote_rolle_${opts.rolle}`, String(Math.max(0, minutes)));
      ctx.waitUntil(updateLeaderboard(env, guildId));
      return reply(opts.entfernen ? `🎯 Quote der Rolle <@&${opts.rolle}> entfernt.` : `🎯 Quote für Rolle <@&${opts.rolle}>: ${nice}.`);
    }
    await setConfig(env, guildId, "schicht_quote", minutes > 0 ? String(minutes) : null);
    ctx.waitUntil(updateLeaderboard(env, guildId));
    return reply(minutes > 0 ? `🎯 Standard-Quote: ${nice}.` : "🎯 Standard-Quote entfernt.");
  }

  if (sub.name === "quoten") {
    return reply({
      embeds: [
        {
          title: "🎯 Schicht-Quoten",
          description: `${quotaSummary(cfg, guildId).join("\n")}\n\n*Reihenfolge: eigene Quote einer Person > höchste Quote ihrer Rollen > Standard.*`.slice(0, 4000),
          color: Colors.BLUE,
        },
      ],
    });
  }

  if (sub.name === "anpassen") {
    if (!admin) return reply("⛔ Nur Admins (Server verwalten) können Zeiten anpassen.");
    const minutes = Math.trunc(Number(opts.minuten));
    if (!minutes) return reply("❌ Bitte eine Minutenzahl ungleich 0 angeben (z. B. 30 oder -15).");
    await env.DB.prepare("INSERT INTO shift_adjustments (guild_id, user_id, minutes, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(guildId, opts.nutzer, minutes, opts.grund ?? null, userId(i), Date.now())
      .run();
    ctx.waitUntil(updateLeaderboard(env, guildId, cfg));
    ctx.waitUntil(log(env, cfg, {
      title: "⏱️ Schichtzeit angepasst",
      description: `<@${opts.nutzer}>: ${minutes > 0 ? "+" : ""}${minutes} Min von <@${userId(i)}>${opts.grund ? `\n**Grund:** ${opts.grund}` : ""}`,
      color: Colors.ORANGE,
    }));
    return reply(`✅ ${minutes > 0 ? "+" : ""}${minutes} Min für <@${opts.nutzer}> (zählt für diese Woche).`);
  }

  if (sub.name === "beenden") {
    if (!team) return reply("⛔ Nur das Team kann Schichten anderer beenden.");
    const shift = await openShift(env, guildId, opts.nutzer);
    if (!shift) return reply(`ℹ️ <@${opts.nutzer}> ist gerade nicht im Dienst.`);
    const dur = await endShift(env, shift, Date.now(), userId(i));
    ctx.waitUntil(updateLeaderboard(env, guildId, cfg));
    const zwang = {
      title: "⏱️ Schicht zwangsbeendet",
      description: `<@${opts.nutzer}> (${fmtDuration(dur)}) von <@${userId(i)}>`,
      color: Colors.ORANGE,
    };
    ctx.waitUntil(cfg.schicht_log_kanal ? schichtLog(env, cfg, zwang) : log(env, cfg, zwang));
    return reply(`🔴 Schicht von <@${opts.nutzer}> beendet (${fmtDuration(dur)}).`);
  }

  if (sub.name === "leaderboard") {
    if (!admin) return reply("⛔ Nur Admins (Server verwalten) können das Leaderboard posten.");
    await setConfig(env, guildId, "schicht_leaderboard", i.channel_id!);
    if (!cfg.schicht_woche) await setConfig(env, guildId, "schicht_woche", String(weekStart()));
    cfg.schicht_leaderboard = i.channel_id!;
    ctx.waitUntil(updateLeaderboard(env, guildId, cfg, i.channel_id!));
    return reply("📊 Leaderboard wird in diesem Kanal gepostet und ab jetzt automatisch aktualisiert.");
  }

  return reply("Unbekannter Befehl.");
}
