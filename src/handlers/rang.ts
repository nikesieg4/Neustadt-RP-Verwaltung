import type { Env } from "../env";
import { Colors, deferred, discord, hasPerm, Perm, reply, userId, type Interaction } from "../discord";
import { getConfig } from "../config";
import { log } from "./log";

interface Role {
  id: string;
  name: string;
  position: number;
  managed: boolean;
}

const MANAGE_ROLES = 1n << 28n;

const mention = (id: string) => `<@&${id}>`;
const list = (ids: string[]) => (ids.length ? ids.map(mention).join(", ") : "–");

/** /rang uprank|downrank|verlauf */
export async function rangCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const guildId = i.guild_id!;
  const sub = i.data.options[0];
  const opts: Record<string, any> = Object.fromEntries((sub.options ?? []).map((o: any) => [o.name, o.value]));

  if (!hasPerm(i, MANAGE_ROLES)) return reply("⛔ Dafür brauchst du die Berechtigung **Rollen verwalten**.");

  if (sub.name === "verlauf") return verlauf(env, guildId, opts.nutzer);

  const typ = sub.name === "downrank" ? "downrank" : "uprank";
  const target: string = opts.nutzer;
  const vorher: string | undefined = opts.vorher;
  const nachher: string | undefined = opts.nachher;
  const zusatz = ["zusatz1", "zusatz2", "zusatz3"].map((k) => opts[k]).filter(Boolean) as string[];
  const weg = ["entfernen1", "entfernen2", "entfernen3"].map((k) => opts[k]).filter(Boolean) as string[];
  const grund: string | undefined = opts.grund;

  const add = [...new Set([nachher, ...zusatz].filter(Boolean) as string[])];
  const remove = [...new Set([vorher, ...weg].filter(Boolean) as string[])].filter((r) => !add.includes(r));
  if (!add.length && !remove.length) return reply("❌ Bitte mindestens einen Rang angeben, der vergeben oder entfernt werden soll.");
  if (target === userId(i) && !hasPerm(i, Perm.ADMINISTRATOR)) return reply("⛔ Du kannst deinen eigenen Rang nicht ändern.");

  return deferred(env, ctx, i, async () => {
    // Darf der Ausführende diese Rollen überhaupt vergeben? (nur Rollen unter seiner höchsten Rolle)
    const roles = await discord<Role[]>(env, "GET", `/guilds/${guildId}/roles`);
    const pos = new Map(roles.map((r) => [r.id, r]));
    const myTop = Math.max(0, ...(i.member?.roles ?? []).map((r) => pos.get(r)?.position ?? 0));
    const guild = await discord<{ owner_id: string }>(env, "GET", `/guilds/${guildId}`);
    const isOwner = guild.owner_id === userId(i);
    for (const r of [...add, ...remove]) {
      const role = pos.get(r);
      if (!role) return `❌ Rolle ${mention(r)} gibt es nicht.`;
      if (role.managed || r === guildId) return `❌ ${mention(r)} kann nicht vergeben werden (Bot-/Systemrolle).`;
      if (!isOwner && role.position >= myTop) return `⛔ ${mention(r)} steht gleich hoch oder über deiner höchsten Rolle.`;
    }

    const reason = `${typ} von ${userId(i)}${grund ? `: ${grund}` : ""}`.slice(0, 400);
    const failed: string[] = [];
    for (const r of remove) {
      await discord(env, "DELETE", `/guilds/${guildId}/members/${target}/roles/${r}`, undefined, reason).catch(() => failed.push(r));
    }
    for (const r of add) {
      await discord(env, "PUT", `/guilds/${guildId}/members/${target}/roles/${r}`, undefined, reason).catch(() => failed.push(r));
    }
    if (failed.length === add.length + remove.length) {
      return `❌ Keine Rolle konnte geändert werden. Die Bot-Rolle muss in den Server-Einstellungen **über** ${list(failed)} stehen.`;
    }

    await env.DB.prepare(
      "INSERT INTO rank_changes (guild_id, user_id, typ, vorher, nachher, hinzugefuegt, entfernt, grund, von, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(guildId, target, typ, vorher ?? null, nachher ?? null, JSON.stringify(zusatz), JSON.stringify(weg), grund ?? null, userId(i), Date.now())
      .run();

    const up = typ === "uprank";
    const fields = [
      { name: "Vorher", value: vorher ? mention(vorher) : "–", inline: true },
      { name: "Nachher", value: nachher ? mention(nachher) : "–", inline: true },
      { name: "Durchgeführt von", value: `<@${userId(i)}>`, inline: true },
    ];
    if (zusatz.length) fields.push({ name: "➕ Zusätzliche Ränge", value: list(zusatz), inline: false });
    if (weg.length) fields.push({ name: "➖ Entfernte Ränge", value: list(weg), inline: false });
    if (grund) fields.push({ name: "Grund", value: grund.slice(0, 1024), inline: false });
    const embed = {
      title: up ? "📈┃Uprank" : "📉┃Downrank",
      description: up ? `Herzlichen Glückwunsch <@${target}> zur Beförderung! 🎉` : `<@${target}> wurde zurückgestuft.`,
      color: up ? Colors.GREEN : Colors.RED,
      fields,
      footer: { text: "Neustadt RP • Teamverwaltung" },
      timestamp: new Date().toISOString(),
    };

    const cfg = await getConfig(env, guildId);
    const channel = cfg.uprank_kanal || i.channel_id!;
    await discord(env, "POST", `/channels/${channel}/messages`, {
      content: `<@${target}>`,
      allowed_mentions: { users: [target] },
      embeds: [embed],
    });
    ctx.waitUntil(log(env, cfg, { ...embed, title: `${embed.title} (Log)` }));

    const warn = failed.length ? `\n⚠️ Nicht geändert (Bot-Rolle zu niedrig?): ${list(failed)}` : "";
    return `✅ ${up ? "Uprank" : "Downrank"} für <@${target}> durchgeführt und in <#${channel}> angekündigt.${warn}`;
  });
}

async function verlauf(env: Env, guildId: string, target: string): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT typ, vorher, nachher, hinzugefuegt, entfernt, grund, von, created_at FROM rank_changes WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT 15",
  )
    .bind(guildId, target)
    .all<{ typ: string; vorher: string | null; nachher: string | null; hinzugefuegt: string; entfernt: string; grund: string | null; von: string; created_at: number }>();
  if (!results.length) return reply(`ℹ️ Für <@${target}> gibt es noch keine Rangänderungen.`);
  const lines = results.map((r) => {
    const extra = [
      JSON.parse(r.hinzugefuegt).length ? `➕ ${list(JSON.parse(r.hinzugefuegt))}` : "",
      JSON.parse(r.entfernt).length ? `➖ ${list(JSON.parse(r.entfernt))}` : "",
    ].filter(Boolean).join(" ");
    return `${r.typ === "uprank" ? "📈" : "📉"} <t:${Math.floor(r.created_at / 1000)}:d> ${r.vorher ? mention(r.vorher) : "–"} ➜ ${r.nachher ? mention(r.nachher) : "–"} ${extra} • von <@${r.von}>${r.grund ? `\n  *${r.grund.slice(0, 100)}*` : ""}`;
  });
  return reply({ embeds: [{ title: "📜 Rangverlauf", description: `<@${target}>\n\n${lines.join("\n")}`.slice(0, 4000), color: Colors.BLUE }] });
}
