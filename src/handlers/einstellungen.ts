import type { Env } from "../env";
import { Colors, reply, type Interaction } from "../discord";
import { CONFIG_KEYS, getConfig, serverCode, setConfig, type ConfigKey } from "../config";
import { BEREICHE, TICKET_ARTEN } from "../content";
import { applyTicketZugriff, artRollen, staffRoles } from "./tickets";

const SUB_TO_KEY: Record<string, ConfigKey> = {
  "team-rolle": "team_rolle",
  "ticket-kategorie": "ticket_kategorie",
  "log-kanal": "log_kanal",
  "bewerbungs-kanal": "bewerbung_kanal",
  "bewerbungs-log-kanal": "bewerbung_log_kanal",
  "bewerbungssperre-rolle": "bewerbungssperre_rolle",
  "rp-kanal": "rp_kanal",
  "rp-ping-rolle": "rp_ping_rolle",
  "server-code": "server_code",
  "schicht-rolle": "schicht_rolle",
  "schicht-log-kanal": "schicht_log_kanal",
  "abmeldung-forum": "abmeldung_forum",
  "personalakten-forum": "personalakten_forum",
  "uprank-kanal": "uprank_kanal",
  "spielerlog-kanal": "spielerlog_kanal",
  "teamzaehler-kanal": "teamzaehler_kanal",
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
    const roles = BEREICHE.map((b) => `${b.emoji ?? ""} ${b.name}: ${fmt("rolle", cfg[`bewerbung_rolle_${b.id}`], guildId)} • Kanal: ${cfg[`bewerbung_kanal_${b.id}`] ? `<#${cfg[`bewerbung_kanal_${b.id}`]}>` : "*Standard*"} • Log: ${cfg[`bewerbung_log_kanal_${b.id}`] ? `<#${cfg[`bewerbung_log_kanal_${b.id}`]}>` : "*Standard*"}`);
    const ping = (id: string) => {
      const v = cfg[`ticket_ping_${id}`];
      if (!v) return "";
      return v === "-" ? " • 🔕 kein Ping" : ` • 🔔 ${v.split(",").map((r) => fmt("rolle", r, guildId)).join(" ")}`;
    };
    const zugriff = (id: string) => {
      const r = artRollen(cfg, id);
      return ` • 👥 ${r.length ? r.map((x) => fmt("rolle", x, guildId)).join(" ") : "Team"}`;
    };
    const cats = TICKET_ARTEN.map((t) => `${t.emoji ?? ""} ${t.name}: ${cfg[`ticket_kategorie_${t.id}`] ? `<#${cfg[`ticket_kategorie_${t.id}`]}>` : "*Standard*"}${zugriff(t.id)}${ping(t.id)}`);
    return reply({
      embeds: [
        {
          title: "⚙️ Einstellungen – Neustadt RP",
          description: `${lines.join("\n\n")}\n\n**Ticket-Kategorien und Pings pro Art**\n${cats.join("\n")}\n\n**Bewerbungen: Rolle bei Annahme und Prüf-Kanal**\n${roles.join("\n")}`.slice(0, 4000),
          color: Colors.GREY,
        },
      ],
    });
  }

  if (sub.name === "bewerbungs-log-kanal" && opts.bereich) {
    await setConfig(env, guildId, `bewerbung_log_kanal_${opts.bereich}`, opts.kanal);
    const b = BEREICHE.find((x) => x.id === opts.bereich);
    return reply(`✅ Annahmen und Ablehnungen für **${b?.name ?? opts.bereich}** werden jetzt in <#${opts.kanal}> geloggt.`);
  }

  if (sub.name === "bewerbungs-kanal" && opts.bereich) {
    await setConfig(env, guildId, `bewerbung_kanal_${opts.bereich}`, opts.kanal);
    const b = BEREICHE.find((x) => x.id === opts.bereich);
    return reply(`✅ Bewerbungen für **${b?.name ?? opts.bereich}** landen jetzt in <#${opts.kanal}>.`);
  }

  if (sub.name === "bewerbungs-rolle") {
    await setConfig(env, guildId, `bewerbung_rolle_${opts.bereich}`, opts.rolle);
    const b = BEREICHE.find((x) => x.id === opts.bereich);
    return reply(`✅ Wer für **${b?.name ?? opts.bereich}** angenommen wird, bekommt jetzt ${fmt("rolle", opts.rolle, guildId)}.`);
  }

  if (sub.name === "ticket-zugriff") {
    const t = TICKET_ARTEN.find((x) => x.id === opts.art);
    const cfg = await getConfig(env, guildId);
    const alt = staffRoles(cfg, opts.art);
    const rollen = [...new Set([opts.rolle1, opts.rolle2, opts.rolle3, opts.rolle4, opts.rolle5, opts.rolle6, opts.rolle7].filter(Boolean) as string[])];
    if (opts.standard || !rollen.length) await setConfig(env, guildId, `ticket_rollen_${opts.art}`, null);
    else await setConfig(env, guildId, `ticket_rollen_${opts.art}`, rollen.join(","));
    cfg[`ticket_rollen_${opts.art}`] = opts.standard || !rollen.length ? "" : rollen.join(",");
    if (!cfg[`ticket_rollen_${opts.art}`]) delete cfg[`ticket_rollen_${opts.art}`];
    const neu = staffRoles(cfg, opts.art);
    const res = await applyTicketZugriff(env, guildId, opts.art, alt, neu);
    const wer = artRollen(cfg, opts.art).length ? neu.map((r) => fmt("rolle", r, guildId)).join(", ") : `das ganze Team (${fmt("rolle", cfg.team_rolle, guildId)})`;
    return reply(`🎫 Tickets der Art **${t?.name ?? opts.art}** sehen und bearbeiten jetzt: ${wer}${opts.standard ? " *(Standard)*" : ""}.${res.total ? `\n${res.ok} von ${res.total} offenen Tickets wurden umgestellt.` : ""}\n*Admins haben immer Zugriff.*`);
  }

  if (sub.name === "ticket-ping") {
    const t = TICKET_ARTEN.find((x) => x.id === opts.art);
    const rollen = [opts.rolle1, opts.rolle2, opts.rolle3, opts.rolle4, opts.rolle5].filter(Boolean) as string[];
    if (opts.aus) {
      await setConfig(env, guildId, `ticket_ping_${opts.art}`, "-");
      return reply(`🔕 Bei **${t?.name ?? opts.art}** wird jetzt niemand mehr gepingt.`);
    }
    if (!rollen.length) {
      await setConfig(env, guildId, `ticket_ping_${opts.art}`, null);
      return reply(`🔔 Bei **${t?.name ?? opts.art}** werden wieder die zuständigen Rollen gepingt (Standard).`);
    }
    await setConfig(env, guildId, `ticket_ping_${opts.art}`, [...new Set(rollen)].join(","));
    return reply(`🔔 Bei **${t?.name ?? opts.art}** werden jetzt gepingt: ${[...new Set(rollen)].map((r) => fmt("rolle", r, guildId)).join(", ")}`);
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
