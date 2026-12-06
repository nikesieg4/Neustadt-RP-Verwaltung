import type { Env } from "../env";
import { button, ButtonStyle, Colors, deferred, discord, displayName, reply, row, userId, type Interaction } from "../discord";
import { getConfig, isTeam, serverCode } from "../config";
import { log } from "./log";

export function rpPanelMessage() {
  return {
    embeds: [
      {
        title: "🚨 RP-Verwaltung",
        description:
          "Mit **RP starten** wird im RP-Kanal die Start-Ankündigung mit dem Server-Code gepostet (inkl. Ping).\nMit **RP beenden** wird die Ankündigung als beendet markiert.\n\nNur das Team kann diese Knöpfe benutzen.",
        color: Colors.RED,
        footer: { text: "Neustadt RP • Verwaltung" },
      },
    ],
    components: [
      row(button("rp:start", "RP starten", ButtonStyle.SUCCESS, "🟢"), button("rp:end", "RP beenden", ButtonStyle.DANGER, "🔴")),
    ],
  };
}

export async function handleRp(env: Env, ctx: ExecutionContext, i: Interaction, action: "start" | "end"): Promise<Response> {
  const guildId = i.guild_id!;
  const cfg = await getConfig(env, guildId);
  if (!isTeam(i, cfg)) return reply("⛔ Nur das Team darf das RP starten oder beenden.");
  if (!cfg.rp_kanal) return reply("⚙️ Es ist noch kein RP-Kanal eingestellt. Nutze `/einstellungen rp-kanal`.");

  const active = await env.DB.prepare(
    "SELECT * FROM rp_sessions WHERE guild_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1",
  )
    .bind(guildId)
    .first<{ id: number; channel_id: string; message_id: string; started_at: string; server_code: string; started_by: string }>();

  if (action === "start") {
    if (active) {
      const ts = Math.floor(Date.parse(active.started_at + "Z") / 1000);
      return reply(`ℹ️ Es läuft bereits ein RP (gestartet <t:${ts}:R> von <@${active.started_by}>). Beende es zuerst mit **RP beenden**.`);
    }
    return deferred(env, ctx, i, async () => {
      const code = serverCode(env, cfg);
      const now = Math.floor(Date.now() / 1000);
      const ping = cfg.rp_ping_rolle ? (cfg.rp_ping_rolle === guildId ? "@everyone" : `<@&${cfg.rp_ping_rolle}>`) : "";
      const msg = await discord<{ id: string }>(env, "POST", `/channels/${cfg.rp_kanal}/messages`, {
        content: ping ? `${ping} Das RP startet!` : undefined,
        allowed_mentions:
          cfg.rp_ping_rolle === guildId ? { parse: ["everyone"] } : { roles: cfg.rp_ping_rolle ? [cfg.rp_ping_rolle] : [] },
        embeds: [
          {
            title: "🚨 RP-Start – Neustadt RP",
            description: `Das Roleplay startet **jetzt**! Tritt dem Server mit diesem Code bei:\n\n# \`${code}\`\n\nBitte halte dich an das Regelwerk. Viel Spaß im Einsatz! 🚓🚒🚑`,
            color: Colors.GREEN,
            fields: [
              { name: "Server-Code", value: `\`${code}\``, inline: true },
              { name: "Start", value: `<t:${now}:t> (<t:${now}:R>)`, inline: true },
              { name: "Gestartet von", value: `<@${userId(i)}>`, inline: true },
            ],
            footer: { text: "Neustadt RP • Notruf Hamburg" },
            timestamp: new Date().toISOString(),
          },
        ],
      });
      await env.DB.prepare(
        "INSERT INTO rp_sessions (guild_id, started_by, channel_id, message_id, server_code) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(guildId, userId(i), cfg.rp_kanal, msg.id, code)
        .run();
      await log(env, cfg, { title: "🟢 RP gestartet", description: `von <@${userId(i)}> (${displayName(i)}), Code \`${code}\``, color: Colors.GREEN });
      return `✅ RP-Start wurde in <#${cfg.rp_kanal}> angekündigt (Code \`${code}\`).`;
    });
  }

  // Ende
  if (!active) return reply("ℹ️ Es läuft gerade kein RP.");
  return deferred(env, ctx, i, async () => {
    const now = Math.floor(Date.now() / 1000);
    const startTs = Math.floor(Date.parse(active.started_at + "Z") / 1000);
    try {
      await discord(env, "PATCH", `/channels/${active.channel_id}/messages/${active.message_id}`, {
        content: "",
        embeds: [
          {
            title: "🔴 RP beendet – Neustadt RP",
            description: `Das Roleplay ist beendet. Danke fürs Mitspielen!\n\nGestartet <t:${startTs}:t>, beendet <t:${now}:t>.`,
            color: Colors.GREY,
            footer: { text: "Neustadt RP • Notruf Hamburg" },
          },
        ],
      });
    } catch {
      /* Ankündigung wurde gelöscht – egal */
    }
    await env.DB.prepare("UPDATE rp_sessions SET ended_at = datetime('now'), ended_by = ? WHERE id = ?")
      .bind(userId(i), active.id)
      .run();
    await log(env, cfg, { title: "🔴 RP beendet", description: `von <@${userId(i)}> (${displayName(i)})`, color: Colors.GREY });
    return "✅ RP wurde als beendet markiert.";
  });
}
