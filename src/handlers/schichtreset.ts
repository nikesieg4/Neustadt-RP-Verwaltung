import type { Env } from "../env";
import { button, ButtonStyle, hasPerm, Perm, reply, row, userId, type Interaction, json, ResponseType, Colors } from "../discord";
import { getConfig } from "../config";
import { log } from "./log";
import { updateLeaderboard } from "./schicht";

/** /schicht reset [nutzer] → Sicherheitsabfrage mit Knopf */
export function schichtResetAsk(i: Interaction, target?: string): Response {
  if (!hasPerm(i, Perm.MANAGE_GUILD)) return reply("⛔ Nur Admins (Server verwalten) können Schichten zurücksetzen.");
  const who = target ? `alle Schichten von <@${target}>` : "**alle Schichten aller Mitglieder**";
  return reply({
    content: `⚠️ Willst du wirklich ${who} löschen? Das gilt auch für laufende Schichten und manuelle Anpassungen und **kann nicht rückgängig gemacht werden**.`,
    components: [
      row(
        button(`schichtreset:ok:${target ?? "alle"}`, "Ja, zurücksetzen", ButtonStyle.DANGER, "🗑️"),
        button("schichtreset:abbrechen", "Abbrechen", ButtonStyle.SECONDARY),
      ),
    ],
  });
}

export async function schichtResetConfirm(env: Env, ctx: ExecutionContext, i: Interaction, arg: string | undefined, confirmed: boolean): Promise<Response> {
  const update = (content: string) => json({ type: ResponseType.UPDATE_MESSAGE, data: { content, components: [] } });
  if (!confirmed) return update("❎ Abgebrochen, es wurde nichts gelöscht.");
  if (!hasPerm(i, Perm.MANAGE_GUILD)) return reply("⛔ Nur Admins (Server verwalten) können Schichten zurücksetzen.");
  const guildId = i.guild_id!;
  const all = !arg || arg === "alle";
  const binds = all ? [guildId] : [guildId, arg];
  const where = all ? "guild_id = ?" : "guild_id = ? AND user_id = ?";
  const [s, a] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM shifts WHERE ${where}`).bind(...binds),
    env.DB.prepare(`DELETE FROM shift_adjustments WHERE ${where}`).bind(...binds),
  ]);
  const cfg = await getConfig(env, guildId);
  ctx.waitUntil(updateLeaderboard(env, guildId, cfg));
  ctx.waitUntil(log(env, cfg, {
    title: "🗑️ Schichten zurückgesetzt",
    description: `${all ? "Alle Mitglieder" : `<@${arg}>`} • ${s.meta.changes} Schichten, ${a.meta.changes} Anpassungen gelöscht • von <@${userId(i)}>`,
    color: Colors.RED,
  }));
  return update(`✅ Zurückgesetzt: ${all ? "alle Mitglieder" : `<@${arg}>`} (${s.meta.changes} Schichten, ${a.meta.changes} Anpassungen gelöscht).`);
}
