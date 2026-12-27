import type { Env } from "../env";
import { button, ButtonStyle, Colors, deferred, discord, displayName, hasPerm, modal, modalValues, Perm, reply, row, userId, type Interaction } from "../discord";
import { getConfig, isTeam } from "../config";
import { setPrefix } from "./nickname";

interface Abmeldung { id: number; guild_id: string; user_id: string; user_name: string; von: number; bis: number; grund: string; thread_id: string | null; message_id: string | null; status: string }

export function abmeldungPanelMessage() {
  return {
    embeds: [
      {
        title: "🏖️┃Abmeldung – Neustadt RP",
        description:
          "Du bist eine Zeit lang nicht oder kaum aktiv? Melde dich hier ab, damit die Leitung Bescheid weiß.\n\n" +
          "🏖️ **Abmelden**: Zeitraum und Grund angeben. Die Abmeldung erscheint als eigener Beitrag im Abmelde-Forum.\n" +
          "✅ **Zurückmelden**: Falls du früher wieder da bist.\n\n" +
          "Nach dem Enddatum wird die Abmeldung automatisch beendet.",
        color: Colors.BLUE,
        footer: { text: "Neustadt RP • Abmeldungen" },
      },
    ],
    components: [
      row(
        button("abmeldung:neu", "Abmelden", ButtonStyle.PRIMARY, "🏖️"),
        button("abmeldung:zurueck", "Zurückmelden", ButtonStyle.SUCCESS, "✅"),
      ),
    ],
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
const fmtDate = (ms: number) => {
  const d = new Date(ms + 3600_000); // grob Europe/Berlin
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
};

/** "24.12.2026", "24.12.26", "24.12." oder "heute" → Zeitstempel (Tagesanfang bzw. -ende, Berlin). */
export function parseDatum(text: string, ende: boolean): number | null {
  const t = text.trim().toLowerCase();
  const now = new Date(Date.now() + 3600_000);
  let d: number, m: number, y: number;
  if (!t || t === "heute") [d, m, y] = [now.getUTCDate(), now.getUTCMonth() + 1, now.getUTCFullYear()];
  else if (t === "morgen") {
    const x = new Date(now.getTime() + 86_400_000);
    [d, m, y] = [x.getUTCDate(), x.getUTCMonth() + 1, x.getUTCFullYear()];
  } else {
    const mm = t.match(/^(\d{1,2})\.(\d{1,2})\.?(\d{2,4})?$/);
    if (!mm) return null;
    d = Number(mm[1]);
    m = Number(mm[2]);
    y = mm[3] ? Number(mm[3].length === 2 ? `20${mm[3]}` : mm[3]) : now.getUTCFullYear();
    if (!mm[3] && Date.UTC(y, m - 1, d) < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) y++; // ohne Jahr: nächstes Vorkommen
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, m - 1, d, ende ? 23 : 0, ende ? 59 : 0) - 3600_000;
  if (new Date(ms + 3600_000).getUTCDate() !== d) return null; // z. B. 31.02.
  return ms;
}

function postEmbed(a: Abmeldung, name: string) {
  const status =
    a.status === "aktiv" ? "🟡 Abgemeldet" : a.status === "zurueck" ? "✅ Vorzeitig zurückgemeldet" : "⌛ Abgelaufen (wieder da)";
  return {
    title: `🏖️ Abmeldung: ${name}`,
    color: a.status === "aktiv" ? Colors.ORANGE : Colors.GREEN,
    fields: [
      { name: "Teammitglied", value: `<@${a.user_id}>`, inline: true },
      { name: "Zeitraum", value: `${fmtDate(a.von)} – ${fmtDate(a.bis)}`, inline: true },
      { name: "Status", value: status, inline: true },
      { name: "Grund", value: a.grund.slice(0, 1024), inline: false },
    ],
    footer: { text: `Neustadt RP • Abmeldung #${a.id}` },
    timestamp: new Date().toISOString(),
  };
}

async function beenden(env: Env, a: Abmeldung, status: "zurueck" | "abgelaufen") {
  const name = a.user_name || "Teammitglied";
  await env.DB.prepare("UPDATE absences SET status = ? WHERE id = ?").bind(status, a.id).run();
  a.status = status;
  if (a.thread_id && a.message_id) {
    await discord(env, "PATCH", `/channels/${a.thread_id}/messages/${a.message_id}`, { embeds: [postEmbed(a, name)], components: [] }).catch(() => {});
    await discord(env, "POST", `/channels/${a.thread_id}/messages`, {
      content: status === "zurueck" ? `✅ <@${a.user_id}> hat sich zurückgemeldet.` : `⌛ Die Abmeldung von <@${a.user_id}> ist abgelaufen.`,
      allowed_mentions: { parse: [] },
    }).catch(() => {});
    await discord(env, "PATCH", `/channels/${a.thread_id}`, { archived: true }).catch(() => {});
  }
  await setPrefix(env, a.guild_id, a.user_id, "auto"); // wieder "N | …"
}

export async function handleAbmeldung(env: Env, ctx: ExecutionContext, i: Interaction, action: string, arg?: string): Promise<Response> {
  const guildId = i.guild_id!;
  const cfg = await getConfig(env, guildId);
  if (!isTeam(i, cfg)) return reply("⛔ Abmelden können sich nur Teammitglieder.");

  if (action === "neu") {
    if (!cfg.abmeldung_forum) return reply("⚙️ Abmeldungen sind noch nicht eingerichtet (`/einstellungen abmeldung-forum`).");
    return modal("abmeldung:modal", "🏖️ Abmeldung", [
      { custom_id: "von", label: "Von (TT.MM.JJJJ, leer = heute)", style: 1, required: false, max_length: 10, placeholder: fmtDate(Date.now()) },
      { custom_id: "bis", label: "Bis einschließlich (TT.MM.JJJJ)", style: 1, required: true, max_length: 10, placeholder: "z. B. 06.01.2027" },
      { custom_id: "grund", label: "Grund", style: 2, required: true, max_length: 500, placeholder: "z. B. Urlaub, Prüfungen, Krankheit …" },
    ]);
  }

  if (action === "modal") {
    const v = modalValues(i);
    const von = parseDatum(v.von ?? "", false);
    const bis = parseDatum(v.bis ?? "", true);
    if (von === null) return reply("❌ Das Startdatum verstehe ich nicht. Bitte so: `24.12.2026`.");
    if (bis === null) return reply("❌ Das Enddatum verstehe ich nicht. Bitte so: `06.01.2027`.");
    if (bis < von) return reply("❌ Das Enddatum liegt vor dem Startdatum.");
    if (bis < Date.now()) return reply("❌ Das Enddatum liegt in der Vergangenheit.");
    if (bis - von > 366 * 86_400_000) return reply("❌ Eine Abmeldung kann höchstens ein Jahr dauern.");
    const name = displayName(i);
    return deferred(env, ctx, i, () => abmeldungAnlegen(env, cfg, guildId, userId(i), name, von, bis, v.grund.trim()));
  }

  if (action === "zurueck") {
    return deferred(env, ctx, i, async () => {
      const a = arg
        ? await env.DB.prepare("SELECT * FROM absences WHERE id = ? AND guild_id = ?").bind(Number(arg), guildId).first<Abmeldung>()
        : await env.DB.prepare("SELECT * FROM absences WHERE guild_id = ? AND user_id = ? AND status = 'aktiv' ORDER BY id DESC LIMIT 1")
            .bind(guildId, userId(i))
            .first<Abmeldung>();
      if (!a || a.status !== "aktiv") return "ℹ️ Es gibt keine aktive Abmeldung" + (arg ? " (mehr)." : " von dir.");
      if (a.user_id !== userId(i) && !hasPerm(i, Perm.MANAGE_GUILD)) return "⛔ Nur die Person selbst oder die Leitung kann diese Abmeldung beenden.";
      await beenden(env, a, "zurueck");
      return `✅ Abmeldung beendet. Willkommen zurück${a.user_id === userId(i) ? "" : ` (für <@${a.user_id}>)`}!`;
    });
  }

  return reply("Diese Aktion kenne ich nicht (mehr).");
}

/** Abmeldung eintragen: DB, Forum-Beitrag, ABM-Kürzel. `durch` = wer sie für jemand anderen einträgt. */
async function abmeldungAnlegen(
  env: Env, cfg: Record<string, string>, guildId: string, uid: string, name: string, von: number, bis: number, grund: string, durch?: string,
): Promise<string> {
  const selbst = !durch;
  const offen = await env.DB.prepare("SELECT id FROM absences WHERE guild_id = ? AND user_id = ? AND status = 'aktiv' LIMIT 1").bind(guildId, uid).first();
  if (offen) return selbst
    ? "ℹ️ Du bist schon abgemeldet. Melde dich zuerst zurück, bevor du eine neue Abmeldung einträgst."
    : `ℹ️ <@${uid}> ist schon abgemeldet. Beende die Abmeldung zuerst mit \`/abmeldung beenden\`.`;
  const a = await env.DB.prepare("INSERT INTO absences (guild_id, user_id, user_name, von, bis, grund, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *")
    .bind(guildId, uid, name, von, bis, grund, Date.now())
    .first<Abmeldung>();
  const thread = await discord<{ id: string; message?: { id: string } }>(env, "POST", `/channels/${cfg.abmeldung_forum}/threads`, {
    name: `${name} • ${fmtDate(von)} – ${fmtDate(bis)}`.slice(0, 100),
    message: {
      ...(durch ? { content: `📝 Eingetragen von <@${durch}>` } : {}),
      embeds: [postEmbed(a!, name)],
      components: [row(button(`abmeldung:zurueck:${a!.id}`, "Zurückmelden", ButtonStyle.SUCCESS, "✅"))],
      allowed_mentions: { parse: [] },
    },
  });
  await env.DB.prepare("UPDATE absences SET thread_id = ?, message_id = ? WHERE id = ?").bind(thread.id, thread.message?.id ?? thread.id, a!.id).run();
  if (von <= Date.now()) {
    await setPrefix(env, guildId, uid, "ABM");
    await env.DB.prepare("UPDATE absences SET nick_gesetzt = 1 WHERE id = ?").bind(a!.id).run();
  }
  return selbst
    ? `✅ Du bist vom **${fmtDate(von)}** bis **${fmtDate(bis)}** abgemeldet: <#${thread.id}>`
    : `✅ <@${uid}> ist vom **${fmtDate(von)}** bis **${fmtDate(bis)}** abgemeldet: <#${thread.id}>`;
}

/** /abmeldung eintragen|beenden – nur für Administratoren */
export async function abmeldungCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!hasPerm(i, Perm.ADMINISTRATOR)) return reply("⛔ Andere abmelden können nur Personen mit Administrator-Rechten.");
  const guildId = i.guild_id!;
  const cfg = await getConfig(env, guildId);
  const sub = i.data!.options![0];
  const opts = Object.fromEntries((sub.options ?? []).map((o: any) => [o.name, o.value]));
  const target: string = opts.nutzer;
  if (sub.name === "beenden") {
    return deferred(env, ctx, i, async () => {
      const a = await env.DB.prepare("SELECT * FROM absences WHERE guild_id = ? AND user_id = ? AND status = 'aktiv' ORDER BY id DESC LIMIT 1").bind(guildId, target).first<Abmeldung>();
      if (!a) return `ℹ️ <@${target}> ist nicht abgemeldet.`;
      await beenden(env, a, "zurueck");
      return `✅ Abmeldung von <@${target}> beendet.`;
    });
  }
  if (!cfg.abmeldung_forum) return reply("⚙️ Abmeldungen sind noch nicht eingerichtet (`/einstellungen abmeldung-forum`).");
  const von = parseDatum(opts.von ?? "", false);
  const bis = parseDatum(opts.bis ?? "", true);
  if (von === null) return reply("❌ Das Startdatum verstehe ich nicht. Bitte so: `24.12.2026`.");
  if (bis === null) return reply("❌ Das Enddatum verstehe ich nicht. Bitte so: `06.01.2027`.");
  if (bis < von) return reply("❌ Das Enddatum liegt vor dem Startdatum.");
  if (bis < Date.now()) return reply("❌ Das Enddatum liegt in der Vergangenheit.");
  if (bis - von > 366 * 86_400_000) return reply("❌ Eine Abmeldung kann höchstens ein Jahr dauern.");
  const u = i.data?.resolved?.users?.[target];
  const m = i.data?.resolved?.members?.[target];
  if (u?.bot) return reply("❌ Bots kann man nicht abmelden.");
  const name = (m?.nick || u?.global_name || u?.username || "Unbekannt") as string;
  return deferred(env, ctx, i, () => abmeldungAnlegen(env, cfg, guildId, target, name, von, bis, String(opts.grund).trim(), userId(i)));
}

/** Cron (stündlich): abgelaufene Abmeldungen beenden. */
export async function expireAbmeldungen(env: Env) {
  // Abmeldungen mit Startdatum in der Zukunft: Kürzel setzen, sobald sie beginnen
  const { results: start } = await env.DB.prepare("SELECT id, guild_id, user_id FROM absences WHERE status = 'aktiv' AND nick_gesetzt = 0 AND von <= ? LIMIT 10")
    .bind(Date.now())
    .all<{ id: number; guild_id: string; user_id: string }>();
  for (const a of start) {
    await setPrefix(env, a.guild_id, a.user_id, "ABM");
    await env.DB.prepare("UPDATE absences SET nick_gesetzt = 1 WHERE id = ?").bind(a.id).run();
  }
  const { results } = await env.DB.prepare("SELECT * FROM absences WHERE status = 'aktiv' AND bis < ? LIMIT 20").bind(Date.now()).all<Abmeldung>();
  for (const a of results) {
    await beenden(env, a, "abgelaufen");
  }
}
