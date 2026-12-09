import type { Env } from "../env";
import { deferred, discord, DiscordError, displayName, hasPerm, Perm, reply, userId, type Interaction } from "../discord";
import { jobEmbed, runRoleBatch, type RoleJob } from "../rolejob";

const MANAGE_ROLES = 1n << 28n;

interface Role { id: string; position: number; managed: boolean }
interface Member { user: { id: string; bot?: boolean }; roles: string[] }

/** /rollevergeben alle:<Rolle> rolle:<Rolle> [aktion] */
export async function rolleVergeben(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!hasPerm(i, MANAGE_ROLES)) return reply("⛔ Dafür brauchst du die Berechtigung **Rollen verwalten**.");
  const opts: Record<string, any> = Object.fromEntries((i.data.options ?? []).map((o: any) => [o.name, o.value]));
  const guildId = i.guild_id!;
  const filterRole: string = opts.alle;
  const targetRole: string = opts.rolle;
  const action: "geben" | "entfernen" = opts.aktion === "entfernen" ? "entfernen" : "geben";
  if (filterRole === targetRole) return reply("❌ Die beiden Rollen müssen unterschiedlich sein.");

  return deferred(env, ctx, i, async () => {
    const [roles, guild] = await Promise.all([
      discord<Role[]>(env, "GET", `/guilds/${guildId}/roles`),
      discord<{ owner_id: string }>(env, "GET", `/guilds/${guildId}`),
    ]);
    const pos = new Map(roles.map((r) => [r.id, r]));
    const target = pos.get(targetRole);
    if (!target || target.managed || targetRole === guildId) return "❌ Diese Rolle kann nicht vergeben werden (Bot-/Systemrolle).";
    const myTop = Math.max(0, ...(i.member?.roles ?? []).map((r) => pos.get(r)?.position ?? 0));
    if (guild.owner_id !== userId(i) && !hasPerm(i, Perm.ADMINISTRATOR) && target.position >= myTop) {
      return `⛔ <@&${targetRole}> steht gleich hoch oder über deiner höchsten Rolle.`;
    }

    // Mitglieder laden (braucht "Server Members Intent")
    const members: Member[] = [];
    try {
      let after = "0";
      for (let page = 0; page < 20; page++) {
        const batch = await discord<Member[]>(env, "GET", `/guilds/${guildId}/members?limit=1000&after=${after}`);
        members.push(...batch);
        if (batch.length < 1000) break;
        after = batch[batch.length - 1].user.id;
      }
    } catch (err) {
      if (err instanceof DiscordError && err.status === 403) return "❌ Der Bot darf die Mitgliederliste nicht lesen (Server Members Intent im Developer Portal einschalten).";
      throw err;
    }
    const everyone = filterRole === guildId;
    const withFilter = members.filter((m) => !m.user.bot && (everyone || m.roles.includes(filterRole)));
    const todo = withFilter.filter((m) => (action === "geben" ? !m.roles.includes(targetRole) : m.roles.includes(targetRole)));
    if (!todo.length) {
      return `ℹ️ Nichts zu tun: ${withFilter.length} Mitglieder mit <@&${filterRole}>, alle ${action === "geben" ? "haben" : "haben nicht"} <@&${targetRole}> schon.`;
    }

    const job: RoleJob = {
      guildId, filterRole, targetRole, action, channelId: i.channel_id!, messageId: "", by: displayName(i),
      userIds: todo.map((m) => m.user.id), idx: 0, ok: 0, skipped: withFilter.length - todo.length, failed: 0, startedAt: Date.now(),
    };
    const running = await env.DB.prepare("SELECT id FROM role_jobs WHERE guild_id = ? AND done = 0 LIMIT 1").bind(guildId).first();
    if (running) return "❌ Es läuft bereits eine Rollenvergabe. Bitte warte, bis sie fertig ist.";
    const msg = await discord<{ id: string }>(env, "POST", `/channels/${i.channel_id}/messages`, {
      embeds: [jobEmbed(job, false)], allowed_mentions: { parse: [] },
    });
    job.messageId = msg.id;
    // Erstes Paket sofort, den Rest erledigt der Cron jede Minute.
    const done = await runRoleBatch(env, job, 25);
    await env.DB.prepare("INSERT INTO role_jobs (guild_id, job, done, updated_at) VALUES (?, ?, ?, ?)")
      .bind(guildId, JSON.stringify(job), done ? 1 : 0, Date.now())
      .run();
    if (done) return `✅ Fertig: ${job.ok} Mitglieder${job.action === "geben" ? " haben" : " wurde"} <@&${targetRole}> ${job.action === "geben" ? "bekommen" : "entfernt"}${job.failed ? ` (${job.failed} Fehler)` : ""}.`;
    const mins = Math.max(1, Math.ceil((todo.length - 25) / 40));
    return `✅ Gestartet: ${todo.length} Mitglieder bekommen <@&${targetRole}> ${action === "geben" ? "" : "entfernt "}(ca. ${mins} Min). Den Fortschritt siehst du in der Nachricht im Kanal.`;
  });
}
