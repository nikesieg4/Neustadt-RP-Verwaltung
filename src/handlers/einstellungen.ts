import type { Env } from "../env";
import { Colors, reply, type Interaction } from "../discord";
import { CONFIG_KEYS, getConfig, serverCode, setConfig, type ConfigKey } from "../config";
import { BEREICHE, TICKET_ARTEN } from "../content";

const SUB_TO_KEY: Record<string, ConfigKey> = {
  "team-rolle": "team_rolle",
  "ticket-kategorie": "ticket_kategorie",
  "log-kanal": "log_kanal",
  "bewerbungs-kanal": "bewerbung_kanal",
  "rp-kanal": "rp_kanal",
  "rp-ping-rolle": "rp_ping_rolle",
  "server-code": "server_code",
  "schicht-rolle": "schicht_rolle",
  "uprank-kanal": "uprank_kanal",
  "spielerlog-kanal": "spielerlog_kanal",
};

function fmt(key: string, value: string | undefined, guildId: string): string {
  if (!value) return "*nicht gesetzt*";
  if (key.includes("rolle")) return value === guildId ? "@everyone" : `<@&${value}>`;
  if (key.includes("kanal") || key.includes("kategorie") || key.includes("leaderboard")) return `<#${value}>`;
  return `\`${value}\``;
}

export async function handleEinstellungen(env: Env, i: Interaction): Promise<Response> {
  const guildId = i.guild_id!;
  const sub = i.data.options[0];
  const opts = Object.fromEntries((sub.options ?? []).map((o: any) => [o.name, o.value]));

  if (sub.name === "anzeigen") {
    const cfg = await getConfig(env, guildId);
    const lines = Object.entries(CONFIG_KEYS).map(([k, label]) =>
      `**${label}**\n${k === "server_code" ? `\`${serverCode(env, cfg)}\`` : fmt(k, cfg[k], guildId)}`,
    );
    const roles = BEREICHE.map((b) => `${b.emoji ?? ""} ${b.name}: ${fmt("rolle", cfg[`bewerbung_rolle_${b.id}`], guildId)}`);
    const cats = TICKET_ARTEN.map((t) => `${t.emoji ?? ""} ${t.name}: ${cfg[`ticket_kategorie_${t.id}`] ? `<#${cfg[`ticket_kategorie_${t.id}`]}>` : "*Standard*"}`);
    return reply({
      embeds: [
        {
          title: "⚙️ Einstellungen – Neustadt RP",
          description: `${lines.join("\n\n")}\n\n**Ticket-Kategorien pro Art**\n${cats.join("\n")}\n\n**Rollen bei angenommener Bewerbung**\n${roles.join("\n")}`.slice(0, 4000),
          color: Colors.GREY,
        },
      ],
    });
  }

  if (sub.name === "bewerbungs-rolle") {
    await setConfig(env, guildId, `bewerbung_rolle_${opts.bereich}`, opts.rolle);
    const b = BEREICHE.find((x) => x.id === opts.bereich);
    return reply(`✅ Wer für **${b?.name ?? opts.bereich}** angenommen wird, bekommt jetzt ${fmt("rolle", opts.rolle, guildId)}.`);
  }

  if (sub.name === "ticket-kategorie" && opts.art) {
    await setConfig(env, guildId, `ticket_kategorie_${opts.art}`, opts.kategorie);
    const t = TICKET_ARTEN.find((x) => x.id === opts.art);
    return reply(`✅ Tickets der Art **${t?.name ?? opts.art}** werden jetzt in <#${opts.kategorie}> erstellt.`);
  }

  const key = SUB_TO_KEY[sub.name];
  if (!key) return reply("❌ Unbekannte Einstellung.");
  const value = String(opts.rolle ?? opts.kanal ?? opts.kategorie ?? opts.code).trim();
  await setConfig(env, guildId, key, value);
  return reply(`✅ ${CONFIG_KEYS[key as keyof typeof CONFIG_KEYS]}: ${fmt(key, value, guildId)}`);
}
