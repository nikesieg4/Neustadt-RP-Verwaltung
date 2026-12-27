import type { Env } from "../env";
import { button, ButtonStyle, Colors, deferred, discord, row, type Interaction } from "../discord";
import { BEREICHE, ENTBANNUNG_PANEL_TEXT, INFO_TEXTS, TICKET_ARTEN, TICKET_PANEL_TEXT } from "../content";
import { markdownToMessages } from "../markdown";
import { rpPanelMessage } from "./rp";
import { schichtPanelMessage } from "./schicht";
import { buildTeamliste } from "./teamliste";
import { buildTeamwarnliste } from "./teamwarnliste";
import { buildSperrListe } from "./bewerbungssperre";
import { spielerlogPanelMessage } from "./spielerlog";
import { teampanelMessage } from "./teampanel";
import { abmeldungPanelMessage } from "./abmeldung";

/** Panel-Text aus Markdown: erste "# "-Zeile = Titel, Rest = Beschreibung. */
function panelEmbed(md: string, fallbackTitle: string, color: number) {
  const lines = md.replace(/\r\n/g, "\n").trim().split("\n");
  const title = lines[0].startsWith("# ") ? lines.shift()!.slice(2).trim() : fallbackTitle;
  return { title, description: lines.join("\n").trim().slice(0, 4000), color };
}

/** Baut die Nachricht(en) für ein Info-Text oder Panel. */
export function buildPost(key: string): Record<string, unknown>[] {
  if (INFO_TEXTS[key]) {
    return markdownToMessages(INFO_TEXTS[key].text, Colors.BLUE, "Neustadt RP • Verwaltung").map((embeds) => ({
      embeds,
    }));
  }
  if (key === "ticket-panel") {
    return [
      {
        embeds: [panelEmbed(TICKET_PANEL_TEXT, "🎫 Support", Colors.BLUE)],
        components: [
          row({
            type: 3,
            custom_id: "ticket:select",
            placeholder: "📂 Ticket-Kategorie auswählen …",
            options: TICKET_ARTEN.filter((t) => !t.eigenes_panel).slice(0, 25).map((t) => ({
              label: t.name.slice(0, 100),
              value: t.id,
              description: t.beschreibung?.slice(0, 100),
              ...(t.emoji ? { emoji: { name: t.emoji } } : {}),
            })),
          }),
        ],
      },
    ];
  }
  if (key === "entbannung-panel") {
    return [
      {
        embeds: [panelEmbed(ENTBANNUNG_PANEL_TEXT, "🔓 Entbannungsantrag", Colors.ORANGE)],
        components: [row(button("ticket:open:entbannung", "Entbannungsantrag stellen", ButtonStyle.PRIMARY, "🔓"))],
      },
    ];
  }
  if (key.startsWith("bewerbung-panel:")) {
    const b = BEREICHE.find((x) => x.id === key.slice("bewerbung-panel:".length));
    if (!b) throw new Error(`Unbekannter Bewerbungsbereich: ${key}`);
    return [
      {
        embeds: [
          {
            title: `${b.emoji ?? "📝"} Bewerbung: ${b.name}`,
            description: `${b.panel_text ?? b.beschreibung ?? ""}\n\nDu bekommst eine Nachricht, sobald deine Bewerbung bearbeitet wurde.`,
            color: Colors.GREEN,
            footer: { text: "Neustadt RP • Bewerbungen" },
          },
        ],
        components: [row(button(`bewerbung:start:${b.id}`, "Jetzt bewerben", ButtonStyle.SUCCESS, b.emoji ?? "📝"))],
      },
    ];
  }
  if (key === "bewerbung-panel") {
    const TEAM_BEREICHE = BEREICHE.filter((b) => !b.eigenes_panel);
    const lines = TEAM_BEREICHE.map((b) => `${b.emoji ?? "•"} **${b.name}**: ${b.beschreibung ?? ""}`).join("\n");
    return [
      {
        embeds: [
          {
            title: "📝 Bewerbung fürs Serverteam",
            description: `Du möchtest Teil des **Neustadt-RP-Serverteams** werden? Klick unten auf den Knopf und füll das Formular aus.\n\n${lines}\n\nDu bekommst eine Nachricht, sobald deine Bewerbung bearbeitet wurde.`,
            color: Colors.GREEN,
            footer: { text: "Neustadt RP • Bewerbungen" },
          },
        ],
        components: [
          TEAM_BEREICHE.length === 1
            ? row(button(`bewerbung:start:${TEAM_BEREICHE[0].id}`, "Jetzt bewerben", ButtonStyle.SUCCESS, TEAM_BEREICHE[0].emoji ?? "📝"))
            : row({
            type: 3,
            custom_id: "bewerbung:select",
            placeholder: "Bereich auswählen …",
            options: TEAM_BEREICHE.slice(0, 25).map((b) => ({
              label: b.name,
              value: b.id,
              description: b.beschreibung?.slice(0, 100),
              ...(b.emoji ? { emoji: { name: b.emoji } } : {}),
            })),
          }),
        ],
      },
    ];
  }
  if (key === "rp-panel") return [rpPanelMessage()];
  if (key === "schicht-panel") return [schichtPanelMessage()];
  if (key === "spielerlog-panel") return [spielerlogPanelMessage()];
  if (key === "team-panel") return [teampanelMessage()];
  if (key === "abmeldung-panel") return [abmeldungPanelMessage()];
  throw new Error(`Unbekannte Auswahl: ${key}`);
}

export function handlePosten(env: Env, ctx: ExecutionContext, i: Interaction): Response {
  const opts = Object.fromEntries((i.data.options ?? []).map((o: any) => [o.name, o.value]));
  const key: string = opts.was;
  const channelId: string = opts.kanal ?? i.channel_id!;
  const guildId = i.guild_id!;

  return deferred(env, ctx, i, async () => {
    const messages =
      key === "teamliste" ? await buildTeamliste(env, guildId) : key === "teamwarnliste" ? await buildTeamwarnliste(env, guildId) : key === "bewerbungssperren" ? await buildSperrListe(env, guildId) : buildPost(key);

    // Alte Version derselben Nachricht entfernen, damit nichts doppelt im Kanal steht.
    const old = await env.DB.prepare("SELECT channel_id, message_ids FROM posted_messages WHERE guild_id = ? AND key = ?")
      .bind(guildId, key)
      .first<{ channel_id: string; message_ids: string }>();
    let replaced = false;
    if (old && old.channel_id === channelId) {
      for (const id of JSON.parse(old.message_ids) as string[]) {
        try {
          await discord(env, "DELETE", `/channels/${old.channel_id}/messages/${id}`);
          replaced = true;
        } catch {
          /* schon gelöscht */
        }
      }
    }

    const ids: string[] = [];
    for (const m of messages) {
      const sent = await discord<{ id: string }>(env, "POST", `/channels/${channelId}/messages`, {
        allowed_mentions: { parse: [] },
        ...m,
      });
      ids.push(sent.id);
    }
    await env.DB.prepare(
      "INSERT INTO posted_messages (guild_id, key, channel_id, message_ids) VALUES (?, ?, ?, ?) ON CONFLICT(guild_id, key) DO UPDATE SET channel_id = excluded.channel_id, message_ids = excluded.message_ids",
    )
      .bind(guildId, key, channelId, JSON.stringify(ids))
      .run();

    return `✅ ${replaced ? "Aktualisiert" : "Gepostet"} in <#${channelId}>.`;
  });
}
