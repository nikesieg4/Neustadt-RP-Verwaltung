import type { Env } from "../env";
import {
  hasPerm, DiscordError, button, ButtonStyle, Colors, deferred, discord, displayName, json, modal, modalValues, Perm, reply, ResponseType, row,
  userId, type Interaction,
} from "../discord";
import { getConfig, isTeam } from "../config";
import { findTicketArt } from "../content";
import { log } from "./log";

const USER_ALLOW = Perm.VIEW_CHANNEL | Perm.SEND_MESSAGES | Perm.READ_MESSAGE_HISTORY | Perm.ATTACH_FILES | Perm.EMBED_LINKS;
const TEAM_ALLOW = USER_ALLOW | Perm.MANAGE_MESSAGES;
const MAX_OPEN_PER_USER = 2;

interface Ticket {
  id: number;
  guild_id: string;
  channel_id: string;
  user_id: string;
  user_name: string;
  category: string;
  subject: string;
  description: string;
  status: string;
  claimed_by: string | null;
  created_at: string;
}

const pad = (n: number) => String(n).padStart(4, "0");
const slug = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20) || "user";

const channelName = (art: string, id: number, user: string) => `${slug(art).slice(0, 15)}-${pad(id)}-${slug(user)}`;

/** Darf diese Person Tickets der Art bearbeiten? Feste Rollen je Art, sonst das ganze Team. Admins immer. */
/** Zuständige Rollen einer Ticket-Art: Einstellung (/einstellungen ticket-zugriff), sonst tickets.json. Leer = ganzes Team. */
export function artRollen(cfg: Record<string, string>, art: string): string[] {
  const eigen = cfg[`ticket_rollen_${art}`];
  if (eigen) return eigen.split(",").filter(Boolean);
  return findTicketArt(art)?.rollen ?? [];
}

function isTicketStaff(i: Interaction, cfg: Record<string, string>, art: string): boolean {
  if (hasPerm(i, Perm.ADMINISTRATOR)) return true;
  const rollen = artRollen(cfg, art);
  if (rollen.length) return (i.member?.roles ?? []).some((r) => rollen.includes(r));
  return isTeam(i, cfg);
}

export function staffRoles(cfg: Record<string, string>, art: string): string[] {
  const rollen = artRollen(cfg, art);
  if (rollen.length) return rollen;
  return cfg.team_rolle ? [cfg.team_rolle] : [];
}

/** Offene Tickets einer Art auf neue Zuständige umstellen. */
export async function applyTicketZugriff(env: Env, guildId: string, art: string, alt: string[], neu: string[]) {
  const { results } = await env.DB.prepare("SELECT channel_id FROM tickets WHERE guild_id = ? AND category = ? AND status != 'geloescht' AND channel_id IS NOT NULL LIMIT 15")
    .bind(guildId, art)
    .all<{ channel_id: string }>();
  let ok = 0;
  for (const t of results) {
    try {
      for (const r of alt.filter((x) => !neu.includes(x))) await discord(env, "DELETE", `/channels/${t.channel_id}/permissions/${r}`).catch(() => {});
      for (const r of neu) await discord(env, "PUT", `/channels/${t.channel_id}/permissions/${r}`, { type: 0, allow: TEAM_ALLOW.toString() });
      ok++;
    } catch {
      /* Kanal weg */
    }
  }
  return { ok, total: results.length };
}

async function ticketByChannel(env: Env, channelId?: string) {
  if (!channelId) return null;
  return env.DB.prepare("SELECT * FROM tickets WHERE channel_id = ? AND status != 'geloescht'").bind(channelId).first<Ticket>();
}

/** Knopf "Ticket öffnen" → Formular anzeigen. */
export async function openTicketButton(env: Env, i: Interaction, art: string): Promise<Response> {
  const t = findTicketArt(art);
  if (!t) return reply("❌ Diese Ticket-Art gibt es nicht mehr. Bitte das Panel neu posten.");
  const open = await env.DB.prepare("SELECT channel_id FROM tickets WHERE guild_id = ? AND user_id = ? AND status = 'offen'")
    .bind(i.guild_id, userId(i))
    .all<{ channel_id: string }>();
  if (open.results.length >= MAX_OPEN_PER_USER) {
    return reply(`ℹ️ Du hast schon ${open.results.length} offene Tickets: ${open.results.map((r) => `<#${r.channel_id}>`).join(", ")}`);
  }
  if (t.felder?.length) {
    return modal(
      `ticket:modal:${art}`,
      `${t.emoji ?? "🎫"} ${t.name}`,
      t.felder.slice(0, 5).map((f) => ({
        custom_id: f.id, label: f.label.slice(0, 45), style: f.typ === "kurz" ? 1 : 2, required: !f.optional,
        max_length: Math.min(f.max ?? 1000, 4000),
      })),
    );
  }
  return modal(`ticket:modal:${art}`, `${t.emoji ?? "🎫"} ${t.name}`, [
    { custom_id: "betreff", label: "Betreff", style: 1, required: true, max_length: 100, placeholder: "Kurz: Worum geht es?" },
    {
      custom_id: "beschreibung", label: "Beschreibung", style: 2, required: true, max_length: 1500,
      placeholder: "Beschreibe dein Anliegen so genau wie möglich (Namen, Zeit, Beweise …).",
    },
  ]);
}

/** Formular abgeschickt → Ticket-Kanal erstellen. */
export function submitTicketModal(env: Env, ctx: ExecutionContext, i: Interaction, art: string): Response {
  const values = modalValues(i);
  const felder = findTicketArt(art)?.felder;
  if (felder?.length) {
    // Eigene Felder → als Betreff/Beschreibung zusammenfassen
    values.betreff = `${findTicketArt(art)!.name} von ${displayName(i)}`;
    values.beschreibung = felder.map((f) => `**${f.label}**\n${values[f.id]?.trim() || "–"}`).join("\n\n");
  }
  return deferred(env, ctx, i, async () => {
    const t = findTicketArt(art);
    const guildId = i.guild_id!;
    const uid = userId(i);
    const cfg = await getConfig(env, guildId);

    const row1 = await env.DB.prepare(
      "INSERT INTO tickets (guild_id, user_id, user_name, category, subject, description) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
    )
      .bind(guildId, uid, displayName(i), art, values.betreff, values.beschreibung)
      .first<{ id: number }>();
    const id = row1!.id;

    const overwrites: unknown[] = [
      { id: guildId, type: 0, deny: Perm.VIEW_CHANNEL.toString() },
      { id: uid, type: 1, allow: USER_ALLOW.toString() },
      { id: env.DISCORD_APPLICATION_ID, type: 1, allow: TEAM_ALLOW.toString() },
    ];
    const staff = staffRoles(cfg, art);
    for (const r of staff) overwrites.push({ id: r, type: 0, allow: TEAM_ALLOW.toString() });
    // Ping-Rollen: eigene Einstellung (/einstellungen ticket-ping), "-" = niemand, sonst die Zuständigen
    const pingCfg = cfg[`ticket_ping_${art}`];
    const pings = pingCfg === "-" ? [] : pingCfg ? pingCfg.split(",").filter(Boolean) : staff;

    let channel: { id: string };
    try {
      channel = await discord(env, "POST", `/guilds/${guildId}/channels`, {
        name: channelName(art, id, displayName(i)),
        type: 0,
        parent_id: cfg[`ticket_kategorie_${art}`] || cfg.ticket_kategorie || undefined,
        topic: `${t?.name ?? art} • ${values.betreff} • Ersteller: ${displayName(i)} (${uid})`.slice(0, 1024),
        permission_overwrites: overwrites,
      }, `Ticket #${id} von ${displayName(i)}`);
    } catch (err) {
      await env.DB.prepare("DELETE FROM tickets WHERE id = ?").bind(id).run();
      throw err;
    }
    await env.DB.prepare("UPDATE tickets SET channel_id = ? WHERE id = ?").bind(channel.id, id).run();

    await discord(env, "POST", `/channels/${channel.id}/messages`, {
      content: `<@${uid}>${pings.map((r) => ` <@&${r}>`).join("")}`,
      allowed_mentions: { users: [uid], roles: pings },
      embeds: [
        {
          title: `${t?.emoji ?? "🎫"} Ticket #${pad(id)}: ${t?.name ?? art}`,
          description: `Hallo <@${uid}>, danke für dein Ticket! Das Team meldet sich so schnell wie möglich.\n\n**Betreff:** ${values.betreff}\n\n**Beschreibung:**\n${values.beschreibung}`.slice(0, 4000),
          color: Colors.BLUE,
          footer: { text: "Neustadt RP • Support" },
          timestamp: new Date().toISOString(),
        },
      ],
      components: [
        row(
          button("ticket:claim", "Übernehmen", ButtonStyle.PRIMARY, "📌"),
          button("ticket:close", "Schließen", ButtonStyle.DANGER, "🔒"),
        ),
      ],
    });
    await log(env, cfg, {
      title: `🎫 Ticket #${pad(id)} eröffnet`,
      description: `<@${uid}> • ${t?.name ?? art} • <#${channel.id}>\n**Betreff:** ${values.betreff}`,
      color: Colors.BLUE,
    });
    return `✅ Dein Ticket wurde erstellt: <#${channel.id}>`;
  });
}

export async function claimTicket(env: Env, i: Interaction): Promise<Response> {
  const ticket = await ticketByChannel(env, i.channel_id);
  if (!ticket) return reply("❌ Das ist kein Ticket-Kanal.");
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTicketStaff(i, cfg, ticket.category)) return reply("⛔ Für diese Ticket-Art bist du nicht zuständig.");
  if (ticket.claimed_by === userId(i)) return reply("ℹ️ Du hast dieses Ticket bereits übernommen.");
  // Nur übernehmen, wenn noch niemand es hat (atomar, falls zwei gleichzeitig klicken)
  const res = await env.DB.prepare("UPDATE tickets SET claimed_by = ? WHERE id = ? AND claimed_by IS NULL")
    .bind(userId(i), ticket.id)
    .run();
  if (!res.meta.changes) {
    const now = await env.DB.prepare("SELECT claimed_by FROM tickets WHERE id = ?").bind(ticket.id).first<string>("claimed_by");
    return reply(`⛔ Dieses Ticket wurde bereits von <@${now ?? ticket.claimed_by}> übernommen. Es kann erst wieder übernommen werden, wenn es freigegeben wird.`);
  }
  return reply(
    {
      content: `📌 <@${userId(i)}> kümmert sich jetzt um dieses Ticket.`,
      components: [row(button("ticket:release", "Freigeben", ButtonStyle.SECONDARY, "🔄"))],
    },
    false,
  );
}

export async function releaseTicket(env: Env, i: Interaction): Promise<Response> {
  const ticket = await ticketByChannel(env, i.channel_id);
  if (!ticket) return reply("❌ Das ist kein Ticket-Kanal.");
  if (!ticket.claimed_by) return reply("ℹ️ Dieses Ticket hat gerade niemand übernommen.");
  if (ticket.claimed_by !== userId(i) && !hasPerm(i, Perm.ADMINISTRATOR)) {
    return reply(`⛔ Nur <@${ticket.claimed_by}> kann dieses Ticket freigeben.`);
  }
  await env.DB.prepare("UPDATE tickets SET claimed_by = NULL WHERE id = ?").bind(ticket.id).run();
  return reply(
    {
      content: `🔄 Ticket wurde von <@${userId(i)}> freigegeben${ticket.claimed_by !== userId(i) ? ` (vorher <@${ticket.claimed_by}>)` : ""}. Ein anderes Teammitglied kann es jetzt übernehmen.`,
      components: [row(button("ticket:claim", "Übernehmen", ButtonStyle.PRIMARY, "📌"))],
    },
    false,
  );
}

export async function closeTicket(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const ticket = await ticketByChannel(env, i.channel_id);
  if (!ticket) return reply("❌ Das ist kein Ticket-Kanal.");
  if (ticket.status !== "offen") return reply("ℹ️ Dieses Ticket ist schon geschlossen.");
  const cfg = await getConfig(env, i.guild_id!);
  const team = isTicketStaff(i, cfg, ticket.category);
  if (!team && ticket.user_id !== userId(i)) return reply("⛔ Nur der Ersteller oder das Team kann das Ticket schließen.");

  return deferred(env, ctx, i, async () => {
    // Ersteller hat den Server verlassen → Discord meldet 404, das Ticket wird trotzdem geschlossen
    let weg = false;
    await discord(env, "PUT", `/channels/${ticket.channel_id}/permissions/${ticket.user_id}`, {
      type: 1, allow: (Perm.READ_MESSAGE_HISTORY).toString(), deny: Perm.SEND_MESSAGES.toString(),
    }).catch((err) => {
      if (err instanceof DiscordError && err.status === 404) weg = true;
      else throw err;
    });
    await env.DB.prepare("UPDATE tickets SET status = 'geschlossen', closed_at = datetime('now'), closed_by = ? WHERE id = ?")
      .bind(userId(i), ticket.id)
      .run();
    await discord(env, "PATCH", `/channels/${ticket.channel_id}`, { name: `geschlossen-${pad(ticket.id)}` }).catch(() => {});
    await log(env, cfg, {
      title: `🔒 Ticket #${pad(ticket.id)} geschlossen`,
      description: `von <@${userId(i)}> • Ersteller <@${ticket.user_id}> • <#${ticket.channel_id}>`,
      color: Colors.ORANGE,
    });
    return {
      embeds: [
        {
          title: "🔒 Ticket geschlossen",
          description: `Geschlossen von <@${userId(i)}>. ${weg ? "Der Ersteller ist nicht mehr auf dem Server." : "Der Ersteller kann nicht mehr schreiben."}\nDas Team kann das Ticket wieder öffnen oder löschen (mit Protokoll im Log-Kanal).`,
          color: Colors.ORANGE,
        },
      ],
      components: [
        row(
          button("ticket:reopen", "Wieder öffnen", ButtonStyle.SECONDARY, "🔓"),
          button("ticket:delete", "Löschen", ButtonStyle.DANGER, "🗑️"),
        ),
      ],
    };
  }, false);
}

export async function reopenTicket(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const ticket = await ticketByChannel(env, i.channel_id);
  if (!ticket) return reply("❌ Das ist kein Ticket-Kanal.");
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTicketStaff(i, cfg, ticket.category)) return reply("⛔ Für diese Ticket-Art bist du nicht zuständig.");
  if (ticket.status === "offen") return reply("ℹ️ Das Ticket ist schon offen.");
  return deferred(env, ctx, i, async () => {
    await discord(env, "PUT", `/channels/${ticket.channel_id}/permissions/${ticket.user_id}`, { type: 1, allow: USER_ALLOW.toString() }).catch((err) => {
      if (!(err instanceof DiscordError && err.status === 404)) throw err; // Ersteller nicht mehr auf dem Server
    });
    await env.DB.prepare("UPDATE tickets SET status = 'offen', closed_at = NULL, closed_by = NULL WHERE id = ?").bind(ticket.id).run();
    await discord(env, "PATCH", `/channels/${ticket.channel_id}`, { name: channelName(ticket.category, ticket.id, ticket.user_name ?? "") }).catch(() => {});
    return {
      content: `🔓 Ticket wieder geöffnet von <@${userId(i)}>. <@${ticket.user_id}> kann wieder schreiben.`,
      components: [row(button("ticket:close", "Schließen", ButtonStyle.DANGER, "🔒"))],
    };
  }, false);
}

export async function deleteTicket(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const ticket = await ticketByChannel(env, i.channel_id);
  if (!ticket) return reply("❌ Das ist kein Ticket-Kanal.");
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTicketStaff(i, cfg, ticket.category)) return reply("⛔ Für diese Ticket-Art bist du nicht zuständig.");

  ctx.waitUntil(
    (async () => {
      const transcript = await buildTranscript(env, ticket);
      await log(
        env,
        cfg,
        {
          title: `🗑️ Ticket #${pad(ticket.id)} gelöscht`,
          description: `von <@${userId(i)}> • Ersteller <@${ticket.user_id}> • ${findTicketArt(ticket.category)?.name ?? ticket.category}\n**Betreff:** ${ticket.subject}${ticket.claimed_by ? `\n**Bearbeitet von:** <@${ticket.claimed_by}>` : ""}`,
          color: Colors.RED,
        },
        [{ name: `ticket-${pad(ticket.id)}.txt`, content: transcript }],
      );
      await env.DB.prepare("UPDATE tickets SET status = 'geloescht' WHERE id = ?").bind(ticket.id).run();
      await new Promise((r) => setTimeout(r, 3000));
      await discord(env, "DELETE", `/channels/${ticket.channel_id}`, undefined, `Ticket #${ticket.id} gelöscht von ${displayName(i)}`);
    })().catch((err) => console.error(err)),
  );
  return json({
    type: ResponseType.CHANNEL_MESSAGE,
    data: { content: "🗑️ Ticket wird gelöscht. Das Protokoll landet im Log-Kanal." },
  });
}

async function buildTranscript(env: Env, ticket: Ticket): Promise<string> {
  const all: any[] = [];
  let before: string | undefined;
  for (let page = 0; page < 10; page++) {
    const batch = await discord<any[]>(
      env, "GET", `/channels/${ticket.channel_id}/messages?limit=100${before ? `&before=${before}` : ""}`,
    ).catch(() => []);
    all.push(...batch);
    if (batch.length < 100) break;
    before = batch[batch.length - 1].id;
  }
  all.reverse();
  const lines = [
    `Ticket #${pad(ticket.id)} – ${findTicketArt(ticket.category)?.name ?? ticket.category}`,
    `Ersteller: ${ticket.user_name} (${ticket.user_id})`,
    `Erstellt: ${ticket.created_at} UTC`,
    `Betreff: ${ticket.subject}`,
    "".padEnd(60, "="),
  ];
  for (const m of all) {
    const time = m.timestamp?.replace("T", " ").slice(0, 16);
    const name = m.author?.global_name || m.author?.username;
    let text = m.content ?? "";
    for (const e of m.embeds ?? []) text += `\n  [Embed] ${e.title ?? ""} ${e.description ?? ""}`.trimEnd();
    for (const a of m.attachments ?? []) text += `\n  [Anhang] ${a.url}`;
    lines.push(`[${time}] ${name}: ${text}`);
  }
  return lines.join("\n");
}

/** /ticket hinzufuegen|entfernen|schliessen */
export async function ticketCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const sub = i.data.options?.[0];
  if (sub?.name === "schliessen") return closeTicket(env, ctx, i);
  if (sub?.name === "freigeben") return releaseTicket(env, i);
  const ticket = await ticketByChannel(env, i.channel_id);
  if (!ticket) return reply("❌ Bitte im Ticket-Kanal benutzen.");
  const cfg = await getConfig(env, i.guild_id!);
  if (!isTicketStaff(i, cfg, ticket.category)) return reply("⛔ Für diese Ticket-Art bist du nicht zuständig.");
  const target: string = sub.options[0].value;
  if (sub.name === "hinzufuegen") {
    await discord(env, "PUT", `/channels/${ticket.channel_id}/permissions/${target}`, { type: 1, allow: USER_ALLOW.toString() });
    return reply({ content: `➕ <@${target}> wurde zum Ticket hinzugefügt.`, allowed_mentions: { users: [target] } }, false);
  }
  await discord(env, "DELETE", `/channels/${ticket.channel_id}/permissions/${target}`);
  return reply(`➖ <@${target}> wurde aus dem Ticket entfernt.`, false);
}
