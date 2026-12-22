import type { Env } from "../env";
import { Colors, deferred, discord, hasPerm, reply, userId, type Interaction } from "../discord";
import { getConfig } from "../config";
import { log } from "./log";
import { allMembers } from "./teamliste";

const DAY = 86_400_000;
interface Sperre { user_id: string; bis: number | null; grund: string | null; von: string; created_at: number }

/** Aktive Sperre einer Person (oder null). Abgelaufene zählen nicht. */
export async function aktiveSperre(env: Env, guildId: string, uid: string): Promise<Sperre | null> {
  return env.DB.prepare("SELECT * FROM application_bans WHERE guild_id = ? AND user_id = ? AND (bis IS NULL OR bis > ?)")
    .bind(guildId, uid, Date.now())
    .first<Sperre>();
}

/** Prüft Sperre per Datenbank und per Sperr-Rolle. Gibt eine Fehlermeldung zurück oder null. */
export async function sperreText(env: Env, i: Interaction, cfg: Record<string, string>): Promise<string | null> {
  const rolle = cfg.bewerbungssperre_rolle;
  const s = await aktiveSperre(env, i.guild_id!, userId(i));
  if (!s && !(rolle && (i.member?.roles ?? []).includes(rolle))) return null;
  const bis = s?.bis ? ` bis <t:${Math.floor(s.bis / 1000)}:f> (<t:${Math.floor(s.bis / 1000)}:R>)` : s ? " (unbefristet)" : "";
  return `⛔ Du hast eine **Bewerbungssperre**${bis} und kannst dich gerade nicht bewerben.${s?.grund ? `\n**Grund:** ${s.grund}` : ""}`;
}

export async function bewerbungssperreCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const guildId = i.guild_id!;
  const sub = i.data.options?.[0];
  const opts: Record<string, any> = Object.fromEntries((sub?.options ?? []).map((o: any) => [o.name, o.value]));
  const target: string = opts.nutzer;
  const cfg = await getConfig(env, guildId);
  // Fallback, falls die Mindest-Rolle aus berechtigungen.json fehlt: Rollen verwalten nötig
  if (!hasPerm(i, 1n << 28n)) return reply("⛔ Dafür fehlt dir die nötige Rolle.");

  if (sub?.name === "aufheben") {
    const res = await env.DB.prepare("DELETE FROM application_bans WHERE guild_id = ? AND user_id = ?").bind(guildId, target).run();
    if (cfg.bewerbungssperre_rolle) {
      ctx.waitUntil(discord(env, "DELETE", `/guilds/${guildId}/members/${target}/roles/${cfg.bewerbungssperre_rolle}`, undefined, "Bewerbungssperre aufgehoben").catch(() => {}));
    }
    if (!res.meta.changes) return reply(`ℹ️ <@${target}> hatte keine Bewerbungssperre (eine evtl. vorhandene Sperr-Rolle wurde entfernt).`);
    ctx.waitUntil(log(env, cfg, { title: "✅ Bewerbungssperre aufgehoben", description: `<@${target}> • von <@${userId(i)}>`, color: Colors.GREEN }));
    ctx.waitUntil(updateSperrListe(env, guildId));
    return reply(`✅ Bewerbungssperre von <@${target}> aufgehoben.`);
  }

  // setzen
  if (target === userId(i)) return reply("⛔ Du kannst dich nicht selbst sperren.");
  const tage = Math.max(0, Math.trunc(Number(opts.tage ?? 0)));
  const now = Date.now();
  const bis = tage > 0 ? now + tage * DAY : null;
  const grund: string | null = opts.grund?.trim() || null;
  return deferred(env, ctx, i, async () => {
    await env.DB.prepare(
      "INSERT INTO application_bans (guild_id, user_id, bis, grund, von, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(guild_id, user_id) DO UPDATE SET bis = excluded.bis, grund = excluded.grund, von = excluded.von, created_at = excluded.created_at",
    )
      .bind(guildId, target, bis, grund, userId(i), now)
      .run();
    let note = "";
    if (cfg.bewerbungssperre_rolle) {
      await discord(env, "PUT", `/guilds/${guildId}/members/${target}/roles/${cfg.bewerbungssperre_rolle}`, undefined, "Bewerbungssperre")
        .catch(() => (note = "\n⚠️ Sperr-Rolle konnte nicht vergeben werden (Bot-Rolle zu niedrig?)."));
    }
    // offene Entwürfe verwerfen
    await env.DB.prepare("DELETE FROM application_drafts WHERE guild_id = ? AND user_id = ?").bind(guildId, target).run();
    const dauer = bis ? `${tage} Tag${tage === 1 ? "" : "e"} • endet <t:${Math.floor(bis / 1000)}:f>` : "unbefristet";
    await log(env, cfg, {
      title: "⛔ Bewerbungssperre",
      description: `<@${target}> • ${dauer} • von <@${userId(i)}>${grund ? `\n**Grund:** ${grund}` : ""}`,
      color: Colors.RED,
    });
    await updateSperrListe(env, guildId);
    return `⛔ <@${target}> hat jetzt eine Bewerbungssperre (${dauer}).${note}`;
  });
}

export async function buildSperrListe(env: Env, guildId: string): Promise<Record<string, unknown>[]> {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    "SELECT * FROM application_bans WHERE guild_id = ? AND (bis IS NULL OR bis > ?) ORDER BY (bis IS NULL) DESC, bis DESC",
  )
    .bind(guildId, now)
    .all<Sperre>();
  // Auch Personen mit der Sperr-Rolle, die (noch) keinen Eintrag haben, z. B. von Hand vergeben
  const cfg = await getConfig(env, guildId);
  const extra: string[] = [];
  if (cfg.bewerbungssperre_rolle) {
    const known = new Set(results.map((r) => r.user_id));
    try {
      for (const m of await allMembers(env, guildId)) {
        if (!m.user.bot && m.roles.includes(cfg.bewerbungssperre_rolle) && !known.has(m.user.id)) extra.push(m.user.id);
      }
    } catch {
      /* Mitgliederliste nicht lesbar */
    }
  }
  const lines = results.map((s) => {
    const rest = s.bis ? `noch ${Math.max(1, Math.ceil((s.bis - now) / DAY))} Tag${Math.ceil((s.bis - now) / DAY) === 1 ? "" : "e"} (bis <t:${Math.floor(s.bis / 1000)}:d>)` : "unbefristet";
    return `⛔ <@${s.user_id}> – ${rest}${s.grund ? `\n> ${s.grund.replace(/\n/g, " ").slice(0, 150)}` : ""}`;
  });
  for (const id of extra) lines.push(`⛔ <@${id}> – Sperr-Rolle (ohne Dauer, von Hand vergeben)`);
  let description = lines.length ? "" : "*Aktuell hat niemand eine Bewerbungssperre.* ✅";
  for (const l of lines) {
    if (description.length + l.length > 3900) {
      description += "*… weitere ausgeblendet*";
      break;
    }
    description += `${l}\n`;
  }
  return [
    {
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: "⛔┃Bewerbungssperren – Neustadt RP",
          description,
          color: lines.length ? Colors.RED : Colors.GREEN,
          footer: { text: `Neustadt RP • ${lines.length} gesperrt • wird automatisch aktualisiert` },
          timestamp: new Date(now).toISOString(),
        },
      ],
    },
  ];
}

/** Gepostete Liste aktualisieren (nach Änderungen und per Cron). */
export async function updateSperrListe(env: Env, guildId?: string) {
  const { results } = await env.DB.prepare(
    `SELECT guild_id, channel_id, message_ids FROM posted_messages WHERE key = 'bewerbungssperren'${guildId ? " AND guild_id = ?" : ""}`,
  )
    .bind(...(guildId ? [guildId] : []))
    .all<{ guild_id: string; channel_id: string; message_ids: string }>();
  for (const row of results) {
    try {
      const [id] = JSON.parse(row.message_ids) as string[];
      const [msg] = await buildSperrListe(env, row.guild_id);
      await discord(env, "PATCH", `/channels/${row.channel_id}/messages/${id}`, msg);
    } catch (err) {
      console.error("Sperrliste-Update fehlgeschlagen", err);
    }
  }
}

/** Cron (stündlich): abgelaufene Sperren entfernen (inkl. Sperr-Rolle). */
export async function expireSperren(env: Env) {
  const { results } = await env.DB.prepare("SELECT guild_id, user_id FROM application_bans WHERE bis IS NOT NULL AND bis <= ? LIMIT 25")
    .bind(Date.now())
    .all<{ guild_id: string; user_id: string }>();
  if (!results.length) return;
  for (const r of results) {
    const cfg = await getConfig(env, r.guild_id);
    if (cfg.bewerbungssperre_rolle) {
      await discord(env, "DELETE", `/guilds/${r.guild_id}/members/${r.user_id}/roles/${cfg.bewerbungssperre_rolle}`, undefined, "Bewerbungssperre abgelaufen").catch(() => {});
    }
    await env.DB.prepare("DELETE FROM application_bans WHERE guild_id = ? AND user_id = ?").bind(r.guild_id, r.user_id).run();
    await log(env, cfg, { title: "⌛ Bewerbungssperre abgelaufen", description: `<@${r.user_id}>`, color: Colors.GREEN });
  }
  await updateSperrListe(env);
}
