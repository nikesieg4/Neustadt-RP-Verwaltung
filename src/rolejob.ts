import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { Colors, discord } from "./discord";

/**
 * Massen-Rollenvergabe im Hintergrund. Arbeitet in Paketen (Alarm), damit auch große
 * Server gehen, ohne die Limits pro Aufruf zu sprengen. Ein Objekt pro Server.
 */
export interface RoleJob {
  guildId: string;
  filterRole: string;
  targetRole: string;
  action: "geben" | "entfernen";
  channelId: string;
  messageId: string;
  by: string;
  userIds: string[];
  idx: number;
  ok: number;
  skipped: number;
  failed: number;
  startedAt: number;
}

const BATCH = 35;

export function jobEmbed(job: RoleJob, done: boolean) {
  const total = job.userIds.length;
  const pct = total ? Math.floor((job.idx / total) * 100) : 100;
  const bar = "▰".repeat(Math.round(pct / 10)) + "▱".repeat(10 - Math.round(pct / 10));
  return {
    title: done ? "✅┃Rollenvergabe abgeschlossen" : "⏳┃Rollenvergabe läuft …",
    description:
      `Allen mit <@&${job.filterRole}> wird <@&${job.targetRole}> ${job.action === "geben" ? "**gegeben**" : "**entfernt**"}.\n\n` +
      `${bar} ${pct} % (${job.idx}/${total})\n` +
      `✅ ${job.action === "geben" ? "Vergeben" : "Entfernt"}: **${job.ok}** • ⏭️ Hatten sie schon${job.action === "entfernen" ? " nicht" : ""}: **${job.skipped}** • ❌ Fehler: **${job.failed}**`,
    color: done ? (job.failed ? Colors.ORANGE : Colors.GREEN) : Colors.BLUE,
    footer: { text: `Gestartet von ${job.by}` },
  };
}

export class RoleJobs extends DurableObject<Env> {
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/start") {
      const running = await this.ctx.storage.get<RoleJob>("job");
      if (running && running.idx < running.userIds.length) {
        return Response.json({ ok: false, fehler: "Es läuft bereits eine Rollenvergabe. Bitte warte, bis sie fertig ist." }, { status: 409 });
      }
      const job = (await req.json()) as RoleJob;
      await this.ctx.storage.put("job", job);
      await this.ctx.storage.setAlarm(Date.now() + 500);
      return Response.json({ ok: true });
    }
    return new Response("Not found", { status: 404 });
  }

  async alarm() {
    const job = await this.ctx.storage.get<RoleJob>("job");
    if (!job || job.idx >= job.userIds.length) return;
    const reason = `Rollenvergabe von ${job.by}`;
    const end = Math.min(job.idx + BATCH, job.userIds.length);
    for (; job.idx < end; job.idx++) {
      const uid = job.userIds[job.idx];
      try {
        await discord(this.env, job.action === "geben" ? "PUT" : "DELETE", `/guilds/${job.guildId}/members/${uid}/roles/${job.targetRole}`, undefined, reason);
        job.ok++;
      } catch {
        job.failed++;
      }
    }
    const done = job.idx >= job.userIds.length;
    await this.ctx.storage.put("job", job);
    await discord(this.env, "PATCH", `/channels/${job.channelId}/messages/${job.messageId}`, { embeds: [jobEmbed(job, done)] }).catch(() => {});
    if (!done) await this.ctx.storage.setAlarm(Date.now() + 2000);
  }
}

