import type { Env } from "../env";
import {
  button, ButtonStyle, Colors, deferred, discord, displayName, modal, modalValues, reply, row, sendDM, userId,
  type Interaction,
} from "../discord";
import { getConfig, isTeam } from "../config";
import { BEREICHE, findBereich, type Bereich } from "../content";
import { log } from "./log";

export interface Antwort {
  id: string;
  frage: string;
  antwort: string;
}
export interface Application {
  id: number;
  guild_id: string;
  user_id: string | null;
  user_name: string | null;
  source: string;
  position: string;
  answers: string;
  status: string;
  reviewer_id: string | null;
  review_note: string | null;
  review_channel_id: string | null;
  review_message_id: string | null;
  created_at: string;
  reviewed_at: string | null;
}

export const STATUS_LABEL: Record<string, string> = {
  offen: "⏳ Offen",
  angenommen: "✅ Angenommen",
  abgelehnt: "❌ Abgelehnt",
};

/** Prüft Antworten gegen die Fragen eines Bereichs (für Discord und Webseite gleich). */
export function validateAnswers(bereich: Bereich, raw: Record<string, unknown>): { ok: true; answers: Antwort[] } | { ok: false; error: string } {
  const answers: Antwort[] = [];
  for (const f of bereich.fragen) {
    const v = typeof raw[f.id] === "string" ? (raw[f.id] as string).trim() : "";
    if (!v) return { ok: false, error: `Antwort fehlt: ${f.id}` };
    const max = f.max ?? (f.typ === "kurz" ? 200 : 1000);
    if (v.length > max) return { ok: false, error: `Antwort zu lang: ${f.id} (max. ${max} Zeichen)` };
    answers.push({ id: f.id, frage: f.frage, antwort: v });
  }
  return { ok: true, answers };
}

export async function openApplicationCount(env: Env, guildId: string, uid: string, bereich: string) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM applications WHERE guild_id = ? AND user_id = ? AND position = ? AND status = 'offen'")
    .bind(guildId, uid, bereich)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

function reviewEmbed(app: Application) {
  const b = findBereich(app.position);
  const answers = JSON.parse(app.answers) as Antwort[];
  let desc = answers.map((a) => `**${a.frage}**\n${a.antwort}`).join("\n\n");
  if (desc.length > 4000) desc = desc.slice(0, 3990) + " …";
  const color = app.status === "angenommen" ? Colors.GREEN : app.status === "abgelehnt" ? Colors.RED : Colors.ORANGE;
  const fields = [
    { name: "Bewerber", value: app.user_id ? `<@${app.user_id}> (${app.user_name ?? "?"})` : app.user_name ?? "?", inline: true },
    { name: "Bereich", value: `${b?.emoji ?? ""} ${b?.name ?? app.position}`, inline: true },
    { name: "Status", value: STATUS_LABEL[app.status] ?? app.status, inline: true },
    { name: "Quelle", value: app.source === "web" ? "🌐 Webseite" : "💬 Discord", inline: true },
  ];
  if (app.reviewer_id) fields.push({ name: "Bearbeitet von", value: `<@${app.reviewer_id}>`, inline: true });
  if (app.review_note) fields.push({ name: "Begründung", value: app.review_note.slice(0, 1024), inline: false });
  return {
    title: `📝 Bewerbung #${app.id}`,
    description: desc,
    color,
    fields,
    footer: { text: "Neustadt RP • Bewerbungen" },
    timestamp: new Date(app.created_at + "Z").toISOString(),
  };
}

/** Legt eine Bewerbung an und postet sie in den Bewerbungs-Kanal. */
export async function createApplication(
  env: Env,
  input: { guildId: string; userId: string | null; userName: string | null; source: "discord" | "web"; bereich: string; answers: Antwort[] },
): Promise<Application> {
  const app = await env.DB.prepare(
    "INSERT INTO applications (guild_id, user_id, user_name, source, position, answers) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
  )
    .bind(input.guildId, input.userId, input.userName, input.source, input.bereich, JSON.stringify(input.answers))
    .first<Application>();
  const cfg = await getConfig(env, input.guildId);
  if (cfg.bewerbung_kanal) {
    try {
      const msg = await discord<{ id: string }>(env, "POST", `/channels/${cfg.bewerbung_kanal}/messages`, {
        allowed_mentions: { parse: [] },
        embeds: [reviewEmbed(app!)],
        components: [
          row(
            button(`bewerbung:accept:${app!.id}`, "Annehmen", ButtonStyle.SUCCESS, "✅"),
            button(`bewerbung:reject:${app!.id}`, "Ablehnen", ButtonStyle.DANGER, "❌"),
          ),
        ],
      });
      await env.DB.prepare("UPDATE applications SET review_channel_id = ?, review_message_id = ? WHERE id = ?")
        .bind(cfg.bewerbung_kanal, msg.id, app!.id)
        .run();
    } catch (err) {
      console.error("Bewerbung konnte nicht gepostet werden", err);
    }
  }
  return app!;
}

/** Bereich gewählt (Panel-Auswahl oder /bewerbung starten) → Formular zeigen. */
export async function showApplicationForm(env: Env, i: Interaction, bereichId: string): Promise<Response> {
  const b = findBereich(bereichId);
  if (!b) return reply("❌ Diesen Bewerbungsbereich gibt es nicht.");
  const cfg = await getConfig(env, i.guild_id!);
  if (!cfg.bewerbung_kanal) return reply("⚙️ Bewerbungen sind noch nicht eingerichtet. Bitte melde dich beim Team.");
  if ((await openApplicationCount(env, i.guild_id!, userId(i), b.id)) > 0) {
    return reply(`ℹ️ Du hast schon eine offene Bewerbung für **${b.name}**. Bitte warte auf die Antwort.`);
  }
  return modal(
    `bewerbung:modal:${b.id}`,
    `Bewerbung: ${b.name}`,
    b.fragen.slice(0, 5).map((f) => ({
      custom_id: f.id,
      label: f.frage.slice(0, 45),
      style: f.typ === "kurz" ? 1 : 2,
      required: true,
      max_length: Math.min(f.max ?? (f.typ === "kurz" ? 200 : 1000), 4000),
    })),
  );
}

export function submitApplicationModal(env: Env, ctx: ExecutionContext, i: Interaction, bereichId: string): Response {
  const values = modalValues(i);
  return deferred(env, ctx, i, async () => {
    const b = findBereich(bereichId);
    if (!b) return "❌ Diesen Bewerbungsbereich gibt es nicht mehr.";
    if ((await openApplicationCount(env, i.guild_id!, userId(i), b.id)) > 0) return `ℹ️ Du hast schon eine offene Bewerbung für **${b.name}**.`;
    const v = validateAnswers(b, values);
    if (!v.ok) return `❌ ${v.error}`;
    const app = await createApplication(env, {
      guildId: i.guild_id!, userId: userId(i), userName: displayName(i), source: "discord", bereich: b.id, answers: v.answers,
    });
    return `✅ Deine Bewerbung **#${app.id}** für **${b.name}** ist eingegangen! Du bekommst eine Nachricht, sobald sie bearbeitet wurde.`;
  });
}

export async function acceptButton(env: Env, ctx: ExecutionContext, i: Interaction, id: number): Promise<Response> {
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTeam(i, cfg)) return reply("⛔ Nur das Team kann Bewerbungen bearbeiten.");
  return deferred(env, ctx, i, () => decide(env, i.guild_id!, id, "angenommen", userId(i), null));
}

export async function rejectButton(env: Env, i: Interaction, id: number): Promise<Response> {
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTeam(i, cfg)) return reply("⛔ Nur das Team kann Bewerbungen bearbeiten.");
  return modal(`bewerbung:rejectmodal:${id}`, `Bewerbung #${id} ablehnen`, [
    { custom_id: "grund", label: "Begründung (bekommt der Bewerber)", style: 2, required: false, max_length: 1000 },
  ]);
}

export async function rejectModal(env: Env, ctx: ExecutionContext, i: Interaction, id: number): Promise<Response> {
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTeam(i, cfg)) return reply("⛔ Nur das Team kann Bewerbungen bearbeiten.");
  const grund = modalValues(i).grund?.trim() || null;
  return deferred(env, ctx, i, () => decide(env, i.guild_id!, id, "abgelehnt", userId(i), grund));
}

/** Annehmen/Ablehnen: DB, Prüf-Nachricht, Rolle, DM, Log. */
export async function decide(
  env: Env, guildId: string, id: number, status: "angenommen" | "abgelehnt", reviewer: string, note: string | null,
): Promise<string> {
  const app = await env.DB.prepare(
    "UPDATE applications SET status = ?, reviewer_id = ?, review_note = ?, reviewed_at = datetime('now') WHERE id = ? AND guild_id = ? AND status = 'offen' RETURNING *",
  )
    .bind(status, reviewer, note, id, guildId)
    .first<Application>();
  if (!app) return "ℹ️ Diese Bewerbung wurde schon bearbeitet (oder existiert nicht).";
  const cfg = await getConfig(env, guildId);
  const b = findBereich(app.position);
  const notes: string[] = [];

  if (app.review_channel_id && app.review_message_id) {
    await discord(env, "PATCH", `/channels/${app.review_channel_id}/messages/${app.review_message_id}`, {
      embeds: [reviewEmbed(app)], components: [],
    }).catch(() => {});
  }

  const role = cfg[`bewerbung_rolle_${app.position}`];
  if (status === "angenommen" && role && app.user_id) {
    try {
      await discord(env, "PUT", `/guilds/${guildId}/members/${app.user_id}/roles/${role}`, undefined, `Bewerbung #${id} angenommen`);
      notes.push(`Rolle <@&${role}> vergeben.`);
    } catch {
      notes.push("⚠️ Rolle konnte nicht vergeben werden (Bot-Rolle muss über der Rolle stehen).");
    }
  }

  if (app.user_id) {
    const dmOk = await sendDM(env, app.user_id, {
      embeds: [
        {
          title: status === "angenommen" ? "✅ Bewerbung angenommen!" : "❌ Bewerbung abgelehnt",
          description:
            status === "angenommen"
              ? `Glückwunsch! Deine Bewerbung **#${id}** für **${b?.name ?? app.position}** bei Neustadt RP wurde angenommen. Willkommen! 🎉`
              : `Deine Bewerbung **#${id}** für **${b?.name ?? app.position}** bei Neustadt RP wurde leider abgelehnt.${note ? `\n\n**Begründung:** ${note}` : ""}\n\nDu kannst dich später erneut bewerben.`,
          color: status === "angenommen" ? Colors.GREEN : Colors.RED,
        },
      ],
    });
    if (!dmOk) notes.push("⚠️ Bewerber hat DMs geschlossen, keine Nachricht verschickt.");
  }

  await log(env, cfg, {
    title: `📝 Bewerbung #${id} ${status}`,
    description: `${app.user_id ? `<@${app.user_id}>` : app.user_name} • ${b?.name ?? app.position} • von <@${reviewer}>${note ? `\n**Begründung:** ${note}` : ""}`,
    color: status === "angenommen" ? Colors.GREEN : Colors.RED,
  });
  return `${status === "angenommen" ? "✅ Angenommen" : "❌ Abgelehnt"}: Bewerbung #${id}. ${notes.join(" ")}`.trim();
}

export async function statusCommand(env: Env, i: Interaction): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT id, position, status, created_at FROM applications WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT 10",
  )
    .bind(i.guild_id, userId(i))
    .all<{ id: number; position: string; status: string; created_at: string }>();
  if (!results.length) return reply("Du hast noch keine Bewerbungen. Starte eine mit `/bewerbung starten`.");
  const lines = results.map(
    (a) => `**#${a.id}** ${findBereich(a.position)?.name ?? a.position}: ${STATUS_LABEL[a.status] ?? a.status} (<t:${Math.floor(Date.parse(a.created_at + "Z") / 1000)}:d>)`,
  );
  return reply({ embeds: [{ title: "📝 Deine Bewerbungen", description: lines.join("\n"), color: Colors.BLUE }] });
}

export { BEREICHE };
