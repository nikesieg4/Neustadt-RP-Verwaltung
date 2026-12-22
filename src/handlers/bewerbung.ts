import type { Env } from "../env";
import {
  button, ButtonStyle, Colors, deferred, discord, displayName, hasPerm, modal, modalValues, Perm, reply, row, sendDM, userId,
  type Interaction,
} from "../discord";
import { getConfig, isTeam } from "../config";
import { json, ResponseType } from "../discord";
import { BEREICHE, findBereich, type Bereich } from "../content";
import { log } from "./log";
import { sperreText } from "./bewerbungssperre";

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
    if (!v && !f.optional) return { ok: false, error: `Antwort fehlt: ${f.id}` };
    const max = f.max ?? (f.typ === "kurz" ? 200 : 1000);
    if (v.length > max) return { ok: false, error: `Antwort zu lang: ${f.id} (max. ${max} Zeichen)` };
    answers.push({ id: f.id, frage: f.frage, antwort: v || "–" });
  }
  return { ok: true, answers };
}

export async function openApplicationCount(env: Env, guildId: string, uid: string, bereich: string) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM applications WHERE guild_id = ? AND user_id = ? AND position = ? AND status = 'offen'")
    .bind(guildId, uid, bereich)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

const PER_PART = 5;
export const partCount = (b: Bereich) => Math.max(1, Math.ceil(b.fragen.length / PER_PART));

/** Kopf-Embed der Prüf-Nachricht (Bewerber, Status …). */
function reviewEmbed(app: Application) {
  const b = findBereich(app.position);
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
    description: "Antworten stehen darunter.",
    color,
    fields,
    footer: { text: "Neustadt RP • Bewerbungen" },
    timestamp: new Date(app.created_at + "Z").toISOString(),
  };
}

/** Antworten als Embeds, aufgeteilt auf Nachrichten (Discord: max. 6000 Zeichen pro Nachricht). */
function answerMessages(app: Application): Record<string, unknown>[][] {
  const answers = JSON.parse(app.answers) as Antwort[];
  const blocks = answers.map((a, n) => `**${n + 1}. ${a.frage}**\n${a.antwort}`);
  const embeds: Record<string, unknown>[] = [];
  let cur = "";
  for (const block of blocks) {
    if (cur && cur.length + block.length + 2 > 3800) {
      embeds.push({ description: cur, color: Colors.GREY });
      cur = "";
    }
    cur = cur ? `${cur}\n\n${block}` : block.slice(0, 3800);
  }
  if (cur) embeds.push({ description: cur, color: Colors.GREY });
  const messages: Record<string, unknown>[][] = [];
  let msg: Record<string, unknown>[] = [];
  let size = 0;
  for (const e of embeds) {
    const len = String(e.description).length;
    if (msg.length && size + len > 5500) {
      messages.push(msg);
      msg = [];
      size = 0;
    }
    msg.push(e);
    size += len;
  }
  if (msg.length) messages.push(msg);
  return messages;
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
  const kanal = cfg[`bewerbung_kanal_${input.bereich}`] || cfg.bewerbung_kanal;
  if (kanal) {
    try {
      const parts = answerMessages(app!);
      const firstAnswers = parts.shift() ?? [];
      const msg = await discord<{ id: string }>(env, "POST", `/channels/${kanal}/messages`, {
        allowed_mentions: { parse: [] },
        embeds: [reviewEmbed(app!), ...firstAnswers].slice(0, 10),
        components: [
          row(
            button(`bewerbung:accept:${app!.id}`, "Annehmen", ButtonStyle.SUCCESS, "✅"),
            button(`bewerbung:reject:${app!.id}`, "Ablehnen", ButtonStyle.DANGER, "❌"),
          ),
        ],
      });
      for (const embeds of parts) {
        await discord(env, "POST", `/channels/${kanal}/messages`, { allowed_mentions: { parse: [] }, embeds });
      }
      await env.DB.prepare("UPDATE applications SET review_channel_id = ?, review_message_id = ? WHERE id = ?")
        .bind(kanal, msg.id, app!.id)
        .run();
    } catch (err) {
      console.error("Bewerbung konnte nicht gepostet werden", err);
    }
  }
  return app!;
}

/** Bereich gewählt (Panel, /bewerbung starten oder "Weiter") → Formular-Teil zeigen. */
export async function showApplicationForm(env: Env, i: Interaction, bereichId: string, step = 0): Promise<Response> {
  const b = findBereich(bereichId);
  if (!b) return reply("❌ Diesen Bewerbungsbereich gibt es nicht.");
  const cfg = await getConfig(env, i.guild_id!);
  if (!cfg[`bewerbung_kanal_${b.id}`] && !cfg.bewerbung_kanal) return reply("⚙️ Bewerbungen sind noch nicht eingerichtet. Bitte melde dich beim Team.");
  const gesperrt = await sperreText(env, i, cfg);
  if (gesperrt) return reply(gesperrt);
  if ((await openApplicationCount(env, i.guild_id!, userId(i), b.id)) > 0) {
    return reply(`ℹ️ Du hast schon eine offene Bewerbung für **${b.name}**. Bitte warte auf die Antwort.`);
  }
  const total = partCount(b);
  if (!Number.isInteger(step) || step < 0 || step >= total) step = 0;
  if (step > 0) {
    const draft = await getDraft(env, i, b.id);
    if (!draft || draft.step < step) return reply("⌛ Deine angefangene Bewerbung ist abgelaufen. Bitte starte neu.");
  }
  const fragen = b.fragen.slice(step * PER_PART, step * PER_PART + PER_PART);
  const title = (total > 1 ? `${b.name} – Teil ${step + 1} von ${total}` : `Bewerbung: ${b.name}`).slice(0, 45);
  if (fragen.some((f) => f.frage.length > 45)) {
    // Lange Fragen: Label-Komponente mit Überschrift + Beschreibung
    return json({
      type: ResponseType.MODAL,
      data: {
        custom_id: `bewerbung:modal:${b.id}:${step}`,
        title,
        components: fragen.map((f, n) => {
          const nr = step * PER_PART + n + 1;
          const [label, description] = splitFrage(f.frage, nr);
          return {
            type: 18,
            label,
            ...(description ? { description } : {}),
            component: {
              type: 4, custom_id: f.id, style: f.typ === "kurz" ? 1 : 2, required: !f.optional,
              max_length: Math.min(f.max ?? (f.typ === "kurz" ? 200 : 1000), 4000),
            },
          };
        }),
      },
    });
  }
  return modal(
    `bewerbung:modal:${b.id}:${step}`,
    total > 1 ? `${b.name} – Teil ${step + 1} von ${total}` : `Bewerbung: ${b.name}`,
    fragen.map((f) => ({
      custom_id: f.id,
      label: f.frage.slice(0, 45),
      style: f.typ === "kurz" ? 1 : 2,
      required: !f.optional,
      max_length: Math.min(f.max ?? (f.typ === "kurz" ? 200 : 1000), 4000),
    })),
  );
}

/** Frage auf Überschrift (max. 45) und Beschreibung (Rest, max. 100) verteilen, ohne „Frage N“. */
function splitFrage(frage: string, nr: number): [string, string | undefined] {
  if (frage.length <= 45) return [frage, undefined];
  let cut = frage.lastIndexOf(" ", 44);
  if (cut < 20) cut = 44;
  return [`${frage.slice(0, cut)} …`.slice(0, 45), `… ${frage.slice(cut).trim()}`.slice(0, 100)];
}

async function getDraft(env: Env, i: Interaction, bereich: string) {
  return env.DB.prepare(
    "SELECT answers, step FROM application_drafts WHERE guild_id = ? AND user_id = ? AND position = ? AND updated_at > datetime('now', '-2 hours')",
  )
    .bind(i.guild_id, userId(i), bereich)
    .first<{ answers: string; step: number }>();
}

export async function submitApplicationModal(env: Env, ctx: ExecutionContext, i: Interaction, bereichId: string, step = 0): Promise<Response> {
  const b = findBereich(bereichId);
  if (!b) return reply("❌ Diesen Bewerbungsbereich gibt es nicht mehr.");
  const total = partCount(b);
  const values = modalValues(i);

  // Antworten dieses Teils mit den bisherigen zusammenführen
  let answers: Record<string, string> = {};
  if (step > 0) {
    const draft = await getDraft(env, i, b.id);
    if (!draft || draft.step < step) return reply("⌛ Deine angefangene Bewerbung ist abgelaufen. Bitte starte neu.");
    answers = JSON.parse(draft.answers);
  }
  Object.assign(answers, values);

  if (step + 1 < total || (b.erklaerung || b.bestaetigung)) {
    await env.DB.prepare(
      "INSERT INTO application_drafts (guild_id, user_id, position, answers, step, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now')) ON CONFLICT(guild_id, user_id, position) DO UPDATE SET answers = excluded.answers, step = excluded.step, updated_at = excluded.updated_at",
    )
      .bind(i.guild_id, userId(i), b.id, JSON.stringify(answers), step + 1)
      .run();
    if (step + 1 >= total) return erklaerungMessage(b);
    return reply({
      content: `✅ Teil ${step + 1} von ${total} gespeichert. Klick auf **Weiter**, um fortzufahren.`,
      components: [row(button(`bewerbung:weiter:${b.id}:${step + 1}`, `Weiter zu Teil ${step + 2}`, ButtonStyle.PRIMARY, "➡️"))],
    });
  }

  return finishApplication(env, ctx, i, b, answers);
}

/** Abschlusserklärung mit Knopf zum Akzeptieren. */
function erklaerungMessage(b: Bereich): Response {
  return reply({
    embeds: [
      {
        title: "📜 Abschließende Erklärung",
        description: `${b.erklaerung ?? ""}\n\n☑️ **${b.bestaetigung ?? "Ich bestätige meine Angaben."}**\n\nKlick auf **Ich akzeptiere**, um deine Bewerbung abzusenden.`,
        color: Colors.ORANGE,
      },
    ],
    components: [row(button(`bewerbung:akzept:${b.id}`, "Ich akzeptiere & absenden", ButtonStyle.SUCCESS, "✅"))],
  });
}

/** Knopf "Ich akzeptiere" → Bewerbung aus dem Entwurf absenden. */
export async function acceptDeclaration(env: Env, ctx: ExecutionContext, i: Interaction, bereichId: string): Promise<Response> {
  const b = findBereich(bereichId);
  if (!b) return reply("❌ Diesen Bewerbungsbereich gibt es nicht mehr.");
  const draft = await getDraft(env, i, b.id);
  if (!draft || draft.step < partCount(b)) return reply("⌛ Deine angefangene Bewerbung ist abgelaufen. Bitte starte neu.");
  return finishApplication(env, ctx, i, b, JSON.parse(draft.answers));
}

function finishApplication(env: Env, ctx: ExecutionContext, i: Interaction, b: Bereich, answers: Record<string, string>): Response {
  return deferred(env, ctx, i, async () => {
    const gesperrt = await sperreText(env, i, await getConfig(env, i.guild_id!));
    if (gesperrt) return gesperrt;
    if ((await openApplicationCount(env, i.guild_id!, userId(i), b.id)) > 0) return `ℹ️ Du hast schon eine offene Bewerbung für **${b.name}**.`;
    const v = validateAnswers(b, answers);
    if (!v.ok) return `❌ ${v.error}. Bitte starte die Bewerbung neu.`;
    const app = await createApplication(env, {
      guildId: i.guild_id!, userId: userId(i), userName: displayName(i), source: "discord", bereich: b.id, answers: v.answers,
    });
    await env.DB.prepare("DELETE FROM application_drafts WHERE guild_id = ? AND user_id = ? AND position = ?")
      .bind(i.guild_id, userId(i), b.id)
      .run();
    if (b.danke) return `✅ ${b.danke} (Bewerbung **#${app.id}** für **${b.name}**)`;
    return `✅ Deine Bewerbung **#${app.id}** für **${b.name}** ist eingegangen! Du bekommst eine Nachricht, sobald sie bearbeitet wurde.`;
  });
}

/** Eigene Bewerbungen darf niemand selbst bearbeiten. */
async function ownApplication(env: Env, i: Interaction, id: number): Promise<boolean> {
  const row = await env.DB.prepare("SELECT user_id FROM applications WHERE id = ? AND guild_id = ?").bind(id, i.guild_id).first<string>("user_id");
  return !!row && row === userId(i);
}

export async function acceptButton(env: Env, ctx: ExecutionContext, i: Interaction, id: number): Promise<Response> {
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTeam(i, cfg)) return reply("⛔ Nur das Team kann Bewerbungen bearbeiten.");
  if (await ownApplication(env, i, id)) return reply("⛔ Deine eigene Bewerbung muss jemand anderes bearbeiten.");
  return deferred(env, ctx, i, async () => {
    // Die Rolle, die bei Annahme vergeben wird, muss unter der höchsten Rolle des Prüfers liegen
    const app = await env.DB.prepare("SELECT position FROM applications WHERE id = ? AND guild_id = ?").bind(id, i.guild_id).first<string>("position");
    const role = app ? cfg[`bewerbung_rolle_${app}`] : undefined;
    if (role && !hasPerm(i, Perm.ADMINISTRATOR)) {
      const [roles, guild] = await Promise.all([
        discord<{ id: string; position: number }[]>(env, "GET", `/guilds/${i.guild_id}/roles`),
        discord<{ owner_id: string }>(env, "GET", `/guilds/${i.guild_id}`),
      ]);
      const pos = new Map(roles.map((r) => [r.id, r.position]));
      const myTop = Math.max(0, ...(i.member?.roles ?? []).map((r) => pos.get(r) ?? 0));
      if (guild.owner_id !== userId(i) && (pos.get(role) ?? 0) >= myTop) {
        return `⛔ Bei Annahme wird <@&${role}> vergeben. Die Rolle steht gleich hoch oder über deiner höchsten Rolle, deshalb muss jemand Höheres annehmen.`;
      }
    }
    return decide(env, i.guild_id!, id, "angenommen", userId(i), null);
  });
}

export async function rejectButton(env: Env, i: Interaction, id: number): Promise<Response> {
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTeam(i, cfg)) return reply("⛔ Nur das Team kann Bewerbungen bearbeiten.");
  if (await ownApplication(env, i, id)) return reply("⛔ Deine eigene Bewerbung muss jemand anderes bearbeiten.");
  return modal(`bewerbung:rejectmodal:${id}`, `Bewerbung #${id} ablehnen`, [
    { custom_id: "grund", label: "Begründung (bekommt der Bewerber)", style: 2, required: false, max_length: 1000 },
  ]);
}

export async function rejectModal(env: Env, ctx: ExecutionContext, i: Interaction, id: number): Promise<Response> {
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTeam(i, cfg)) return reply("⛔ Nur das Team kann Bewerbungen bearbeiten.");
  if (await ownApplication(env, i, id)) return reply("⛔ Deine eigene Bewerbung muss jemand anderes bearbeiten.");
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
      embeds: [reviewEmbed(app), ...(answerMessages(app)[0] ?? [])].slice(0, 10), components: [],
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

  // Eigener Log-Kanal für Bewerbungsentscheidungen (/einstellungen bewerbungs-log-kanal), sonst der normale Log-Kanal
  await log(env, { ...cfg, log_kanal: cfg[`bewerbung_log_kanal_${app.position}`] || cfg.bewerbung_log_kanal || cfg.log_kanal }, {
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
