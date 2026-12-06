import type { Env } from "../env";
import { button, ButtonStyle, Colors, deferred, discord, row, type Interaction } from "../discord";
import { BEREICHE, INFO_TEXTS, TICKET_ARTEN } from "../content";
import { markdownToMessages } from "../markdown";
import { rpPanelMessage } from "./rp";

/** Baut die Nachricht(en) für ein Info-Text oder Panel. */
export function buildPost(key: string): Record<string, unknown>[] {
  if (INFO_TEXTS[key]) {
    return markdownToMessages(INFO_TEXTS[key].text, Colors.BLUE, "Neustadt RP • Verwaltung").map((embeds) => ({
      embeds,
    }));
  }
  if (key === "ticket-panel") {
    const lines = TICKET_ARTEN.map((t) => `${t.emoji ?? "•"} **${t.name}**: ${t.beschreibung ?? ""}`).join("\n");
    return [
      {
        embeds: [
          {
            title: "🎫 Support-Tickets",
            description: `Du brauchst Hilfe vom Team? Wähle unten die passende Ticket-Art.\nEs wird ein privater Kanal nur für dich und das Team erstellt.\n\n${lines}`,
            color: Colors.BLUE,
            footer: { text: "Bitte keine Spaß-Tickets • Neustadt RP" },
          },
        ],
        components: [
          row(
            ...TICKET_ARTEN.slice(0, 5).map((t) => button(`ticket:open:${t.id}`, t.name, t.stil ?? ButtonStyle.PRIMARY, t.emoji)),
          ),
        ],
      },
    ];
  }
  if (key === "bewerbung-panel") {
    const lines = BEREICHE.map((b) => `${b.emoji ?? "•"} **${b.name}**: ${b.beschreibung ?? ""}`).join("\n");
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
          BEREICHE.length === 1
            ? row(button(`bewerbung:start:${BEREICHE[0].id}`, "Jetzt bewerben", ButtonStyle.SUCCESS, BEREICHE[0].emoji ?? "📝"))
            : row({
            type: 3,
            custom_id: "bewerbung:select",
            placeholder: "Bereich auswählen …",
            options: BEREICHE.slice(0, 25).map((b) => ({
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
  throw new Error(`Unbekannte Auswahl: ${key}`);
}

export function handlePosten(env: Env, ctx: ExecutionContext, i: Interaction): Response {
  const opts = Object.fromEntries((i.data.options ?? []).map((o: any) => [o.name, o.value]));
  const key: string = opts.was;
  const channelId: string = opts.kanal ?? i.channel_id!;
  const guildId = i.guild_id!;

  return deferred(env, ctx, i, async () => {
    const messages = buildPost(key);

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
