import type { Env } from "../env";
import {
  button, ButtonStyle, Colors, discord, displayName, hasPerm, Perm, reply, row, userId, type Interaction,
} from "../discord";
import { getConfig, isTeam, setConfig } from "../config";
import { log } from "./log";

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

function quotaMs(cfg: Record<string, string>): number {
  return Math.round(Number(cfg.schicht_quote || 0) * 60_000);
}

// ---------- Leaderboard ----------

function leaderboardEmbed(entries: WeekEntry[], cfg: Record<string, string>, from: number, final: boolean) {
  const quota = quotaMs(cfg);
  const medals = ["🥇", "🥈", "🥉"];
  const lines = entries.slice(0, 30).map((e, idx) => {
    const status = e.status === "aktiv" ? " 🟢" : e.status === "pausiert" ? " ⏸️" : "";
    const q = quota ? (e.ms >= quota ? " ✅" : ` ❌ (${Math.floor((e.ms / quota) * 100)} %)`) : "";
    return `${medals[idx] ?? `**${idx + 1}.**`} <@${e.userId}>: **${fmtDuration(e.ms)}**${q}${status}`;
  });
  const reached = quota ? entries.filter((e) => e.ms >= quota).length : 0;
  const now = Math.floor(Date.now() / 1000);
  const footer = [
    quota ? `🎯 Quote: **${fmtDuration(quota)}** pro Woche • erfüllt: **${reached}/${entries.length}**` : "🎯 Keine Quote gesetzt",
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
    const embed = leaderboardEmbed(await weekTotals(env, guildId, from, from + 7 * DAY), cfg, from, false);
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
        const embed = leaderboardEmbed(await weekTotals(env, guild_id, last, last + 7 * DAY), cfg, last, true);
        await discord(env, "PATCH", `/channels/${old.channel_id}/messages/${JSON.parse(old.message_ids)[0]}`, { embeds: [embed] }).catch(() => {});
      }
      await setConfig(env, guild_id, "schicht_woche", String(current));
      await updateLeaderboard(env, guild_id, cfg, cfg.schicht_leaderboard);
      continue;
    }
    if (!last) await setConfig(env, guild_id, "schicht_woche", String(current));
    await updateLeaderboard(env, guild_id, cfg);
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
  if (action === "view") return reply(await viewText(env, guildId, uid, cfg, true));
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
    msg = `🔴 Schicht beendet. Dauer: **${fmtDuration(final)}**.\n\n${await viewText(env, guildId, uid, cfg, false)}`;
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

async function viewText(env: Env, guildId: string, uid: string, cfg: Record<string, string>, withHeader: boolean): Promise<string> {
  const from = weekStart();
  const totals = await weekTotals(env, guildId, from, from + 7 * DAY);
  const idx = totals.findIndex((e) => e.userId === uid);
  const me = totals[idx];
  const ms = me?.ms ?? 0;
  const quota = quotaMs(cfg);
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
    return reply(await viewText(env, guildId, target, cfg, true));
  }

  if (sub.name === "quote") {
    if (!admin) return reply("⛔ Nur Admins (Server verwalten) können die Quote setzen.");
    const minutes = Math.round(Number(opts.stunden) * 60);
    await setConfig(env, guildId, "schicht_quote", minutes > 0 ? String(minutes) : null);
    ctx.waitUntil(updateLeaderboard(env, guildId));
    return reply(minutes > 0 ? `🎯 Quote gesetzt: **${fmtDuration(minutes * 60_000)}** pro Woche.` : "🎯 Quote entfernt.");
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
    ctx.waitUntil(log(env, cfg, {
      title: "⏱️ Schicht zwangsbeendet",
      description: `<@${opts.nutzer}> (${fmtDuration(dur)}) von <@${userId(i)}>`,
      color: Colors.ORANGE,
    }));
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
