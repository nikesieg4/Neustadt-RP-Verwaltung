import type { Env } from "../env";
import {
  button, ButtonStyle, Colors, deferred, discord, modal, modalValues, reply, row, userId, type Interaction,
} from "../discord";
import { getConfig, isTeam } from "../config";

interface Spieler { id?: string; name: string; anzeige?: string }
interface LogRow { id: number; art: string; roblox_id: string | null; roblox_name: string; grund: string; dauer: string | null; beweise: string | null; moderator_id: string; created_at: number }

const ART = {
  warn: { titel: "Verwarnung", emoji: "⚠️", farbe: 0xd29922 },
  kick: { titel: "Kick", emoji: "👢", farbe: Colors.ORANGE },
  bann: { titel: "Bann", emoji: "🔨", farbe: Colors.RED },
} as const;
type Art = keyof typeof ART;

export function spielerlogPanelMessage() {
  return {
    embeds: [
      {
        title: "🛡️ Ingame-Moderation",
        description:
          "Hier trägt das Team Verwarnungen, Kicks und Banns von Roblox-Spielern ein.\n\n" +
          "⚠️ **Verwarnen**: Spieler wurde verwarnt\n" +
          "👢 **Kick eintragen**: Spieler wurde vom Server gekickt\n" +
          "🔨 **Bann eintragen**: Spieler wurde gebannt\n" +
          "📜 **Logs ansehen**: Alle Einträge zu einem Spieler anzeigen\n\n" +
          "Den Spieler kannst du als `@Name` oder als Roblox-ID angeben.",
        color: Colors.BLUE,
        footer: { text: "Neustadt RP • Ingame-Moderation" },
      },
    ],
    components: [
      row(
        button("spielerlog:warn", "Verwarnen", ButtonStyle.SECONDARY, "⚠️"),
        button("spielerlog:kick", "Kick eintragen", ButtonStyle.SECONDARY, "👢"),
        button("spielerlog:bann", "Bann eintragen", ButtonStyle.DANGER, "🔨"),
        button("spielerlog:suche", "Logs ansehen", ButtonStyle.PRIMARY, "📜"),
      ),
    ],
  };
}

/** "@Name", "Name" oder "123456" → Roblox-Spieler (mit ID, wenn Roblox sie kennt). */
export async function resolveSpieler(eingabe: string): Promise<Spieler> {
  const raw = eingabe.trim().replace(/^@/, "").trim();
  const signal = AbortSignal.timeout(2500);
  try {
    if (/^\d{3,20}$/.test(raw)) {
      const r = await fetch(`https://users.roblox.com/v1/users/${raw}`, { signal });
      if (r.ok) {
        const u = (await r.json()) as { id: number; name: string; displayName: string };
        return { id: String(u.id), name: u.name, anzeige: u.displayName };
      }
      return { id: raw, name: raw };
    }
    const r = await fetch("https://users.roblox.com/v1/usernames/users", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ usernames: [raw], excludeBannedUsers: false }),
      signal,
    });
    if (r.ok) {
      const u = ((await r.json()) as { data: { id: number; name: string; displayName: string }[] }).data?.[0];
      if (u) return { id: String(u.id), name: u.name, anzeige: u.displayName };
    }
  } catch {
    /* Roblox nicht erreichbar: mit Eingabe weitermachen */
  }
  return { name: raw };
}

function spielerText(s: { id?: string | null; name: string; anzeige?: string }) {
  const profil = s.id ? `[${s.name}](https://www.roblox.com/users/${s.id}/profile)` : `**${s.name}**`;
  return `${profil}${s.anzeige && s.anzeige !== s.name ? ` (${s.anzeige})` : ""}${s.id ? ` • ID \`${s.id}\`` : ""}`;
}

async function findLogs(env: Env, guildId: string, s: Spieler): Promise<LogRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM player_logs WHERE guild_id = ?1 AND (roblox_id = ?2 OR roblox_name = ?3 COLLATE NOCASE)
     ORDER BY created_at DESC LIMIT 25`,
  )
    .bind(guildId, s.id ?? "-", s.name)
    .all<LogRow>();
  return results;
}

function logsEmbed(s: Spieler, logs: LogRow[]) {
  const warns = logs.filter((l) => l.art === "warn").length;
  const kicks = logs.filter((l) => l.art === "kick").length;
  const banns = logs.filter((l) => l.art === "bann").length;
  const lines = logs.map((l) => {
    const a = ART[l.art as Art] ?? { emoji: "•", titel: l.art };
    return (
      `${a.emoji} **${a.titel}** <t:${Math.floor(l.created_at / 1000)}:d> von <@${l.moderator_id}>` +
      `${l.dauer ? ` • Dauer: ${l.dauer}` : ""}\n> ${l.grund.replace(/\n/g, " ").slice(0, 200)}` +
      `${l.beweise ? `\n> 📎 ${l.beweise.replace(/\n/g, " ").slice(0, 150)}` : ""}`
    );
  });
  let description = `${spielerText(s)}\n⚠️ ${warns} Verwarnung(en) • 👢 ${kicks} Kick(s) • 🔨 ${banns} Bann(s)\n\n`;
  for (const l of lines) {
    if (description.length + l.length > 3900) {
      description += "*… ältere Einträge ausgeblendet*";
      break;
    }
    description += `${l}\n\n`;
  }
  return {
    title: `📜 Logs: ${s.name}`,
    description: logs.length ? description : `${spielerText(s)}\n\nKeine Einträge vorhanden. ✅`,
    color: banns ? Colors.RED : kicks ? Colors.ORANGE : warns ? 0xd29922 : Colors.GREEN,
  };
}

export async function handleSpielerlog(env: Env, ctx: ExecutionContext, i: Interaction, action: string, arg?: string): Promise<Response> {
  const guildId = i.guild_id!;
  const cfg = await getConfig(env, guildId);
  if (!isTeam(i, cfg)) return reply("⛔ Nur das Team kann Ingame-Strafen eintragen und ansehen.");

  if (action === "warn" || action === "kick" || action === "bann") {
    return modal(`spielerlog:modal:${action}`, `${ART[action].emoji} ${ART[action].titel} eintragen`, [
      { custom_id: "spieler", label: "Roblox-Spieler (@Name oder ID)", style: 1, required: true, max_length: 60, placeholder: "@Spielername oder 123456789" },
      { custom_id: "grund", label: "Grund", style: 2, required: true, max_length: 1000 },
      ...(action === "bann"
        ? [{ custom_id: "dauer", label: "Dauer", style: 1 as const, required: true, max_length: 50, placeholder: "z. B. 3 Tage oder permanent" }]
        : []),
      { custom_id: "beweise", label: "Beweise (Links, optional)", style: 2, required: false, max_length: 500 },
    ]);
  }

  if (action === "suche") {
    return modal("spielerlog:sucheModal", "📜 Logs ansehen", [
      { custom_id: "spieler", label: "Roblox-Spieler (@Name oder ID)", style: 1, required: true, max_length: 60 },
    ]);
  }

  if (action === "sucheModal") {
    const eingabe = modalValues(i).spieler ?? "";
    return deferred(env, ctx, i, async () => {
      const s = await resolveSpieler(eingabe);
      return { embeds: [logsEmbed(s, await findLogs(env, guildId, s))] };
    });
  }

  if (action === "liste" && arg) {
    return deferred(env, ctx, i, async () => {
      const s: Spieler = /^\d+$/.test(arg) ? await resolveSpieler(arg) : { name: decodeURIComponent(arg) };
      return { embeds: [logsEmbed(s, await findLogs(env, guildId, s))] };
    });
  }

  if (action === "modal" && (arg === "warn" || arg === "kick" || arg === "bann")) {
    const v = modalValues(i);
    const art: Art = arg;
    return deferred(env, ctx, i, async () => {
      const s = await resolveSpieler(v.spieler ?? "");
      if (!s.name) return "❌ Bitte einen Spieler angeben.";
      const now = Date.now();
      await env.DB.prepare(
        "INSERT INTO player_logs (guild_id, art, roblox_id, roblox_name, grund, dauer, beweise, moderator_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(guildId, art, s.id ?? null, s.name, v.grund.trim(), v.dauer?.trim() || null, v.beweise?.trim() || null, userId(i), now)
        .run();
      const anzahl = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM player_logs WHERE guild_id = ?1 AND (roblox_id = ?2 OR roblox_name = ?3 COLLATE NOCASE)",
      )
        .bind(guildId, s.id ?? "-", s.name)
        .first<number>("n");

      const kanal = cfg.spielerlog_kanal || cfg.log_kanal;
      if (!kanal) return "⚠️ Eingetragen, aber es ist kein Log-Kanal gesetzt. Bitte `/einstellungen spielerlog-kanal` nutzen.";
      const a = ART[art];
      const key = s.id ?? encodeURIComponent(s.name).slice(0, 60);
      await discord(env, "POST", `/channels/${kanal}/messages`, {
        allowed_mentions: { parse: [] },
        embeds: [
          {
            title: `${a.emoji} ${a.titel}: ${s.name}`,
            color: a.farbe,
            fields: [
              { name: "Spieler", value: spielerText(s), inline: false },
              { name: "Grund", value: v.grund.slice(0, 1024) },
              ...(v.dauer ? [{ name: "Dauer", value: v.dauer.slice(0, 1024), inline: true }] : []),
              { name: "Eingetragen von", value: `<@${userId(i)}>`, inline: true },
              { name: "Einträge gesamt", value: String(anzahl ?? 1), inline: true },
              ...(v.beweise ? [{ name: "Beweise", value: v.beweise.slice(0, 1024) }] : []),
            ],
            timestamp: new Date(now).toISOString(),
            footer: { text: "Neustadt RP • Ingame-Moderation" },
          },
        ],
        components: [row(button(`spielerlog:liste:${key}`, `Logs von ${s.name}`.slice(0, 80), ButtonStyle.SECONDARY, "📜"))],
      });
      return `✅ ${a.titel} für **${s.name}** eingetragen${s.id ? "" : " (Roblox-ID nicht gefunden, Name wie eingegeben gespeichert)"}. Das ist Eintrag Nr. ${anzahl ?? 1} zu diesem Spieler.`;
    });
  }

  return reply("Diese Aktion kenne ich nicht (mehr).");
}
