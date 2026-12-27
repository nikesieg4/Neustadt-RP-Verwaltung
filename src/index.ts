import type { Env } from "./env";
import { hasPerm, InteractionType, json, Perm, reply, ResponseType, type Interaction } from "./discord";
import { verifyDiscordRequest } from "./verify";
import { checkRolle } from "./berechtigungen";
import { scheduledTeamliste, scheduledTeamZaehler } from "./handlers/teamliste";
import { scheduledTeamwarnliste } from "./handlers/teamwarnliste";
import { bewerbungssperreCommand, expireSperren } from "./handlers/bewerbungssperre";
import { expireWarns, rangCommand } from "./handlers/rang";
import { processRoleJobs } from "./rolejob";
import { rolleVergeben } from "./handlers/massenrollen";
import { schichtResetAsk, schichtResetConfirm } from "./handlers/schichtreset";
import { handleSchichtButton, scheduledLeaderboards, schichtCommand } from "./handlers/schicht";
import { handleApi } from "./api";
import { handleSpielerlog } from "./handlers/spielerlog";
import { handleTeampanel } from "./handlers/teampanel";
import { abmeldungCommand, expireAbmeldungen, handleAbmeldung } from "./handlers/abmeldung";
import { syncNicknames } from "./handlers/nickname";
import { handlePosten } from "./handlers/posten";
import { handleEinstellungen } from "./handlers/einstellungen";
import { handleRp } from "./handlers/rp";
import { claimTicket, releaseTicket, closeTicket, deleteTicket, openTicketButton, reopenTicket, submitTicketModal, ticketCommand } from "./handlers/tickets";
import { BEREICHE } from "./content";
import { acceptDeclaration, acceptButton, rejectButton, rejectModal, showApplicationForm, statusCommand, submitApplicationModal } from "./handlers/bewerbung";

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname.startsWith("/api/")) return handleApi(req, env, url);

    if (req.method === "GET" && url.pathname === "/status") {
      return Response.json({ ok: true, hinweis: "Online-Status (Gateway) ist abgeschaltet; Befehle laufen über HTTP." });
    }

    if (req.method === "GET" && url.pathname === "/") {
      return new Response("Neustadt RP Verwaltungsbot läuft ✅", { headers: { "content-type": "text/plain;charset=UTF-8" } });
    }

    if (req.method !== "POST" || (url.pathname !== "/" && url.pathname !== "/interactions")) {
      return new Response("Not found", { status: 404 });
    }

    const body = await req.text();
    const valid = await verifyDiscordRequest(
      env.DISCORD_PUBLIC_KEY,
      req.headers.get("x-signature-ed25519"),
      req.headers.get("x-signature-timestamp"),
      body,
    );
    if (!valid) return new Response("Ungültige Signatur", { status: 401 });
    // Alte (abgefangene) Anfragen nicht erneut annehmen
    const ts = Number(req.headers.get("x-signature-timestamp"));
    if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return new Response("Anfrage zu alt", { status: 401 });

    const i = JSON.parse(body) as Interaction;
    if (i.type === InteractionType.PING) return json({ type: ResponseType.PONG });
    if (!i.guild_id || i.guild_id !== env.DISCORD_GUILD_ID) return reply("Dieser Bot funktioniert nur auf dem Neustadt-RP-Server.");

    try {
      const abgelehnt = await checkRolle(env, i);
      if (abgelehnt) return abgelehnt;
      return await route(env, ctx, i);
    } catch (err) {
      console.error(err);
      return reply("❌ Da ist etwas schiefgelaufen. Bitte versuch es nochmal oder melde es dem Team.");
    }
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Läuft jede Minute: Massen-Rollenvergabe weiterführen, alles andere nur alle 10 Minuten.
    ctx.waitUntil(processRoleJobs(env));
    const minute = new Date(_event.scheduledTime).getUTCMinutes();
    // Team-Kürzel im Nickname ("N |" / "ABM |") abgleichen – eigener Takt, damit die Anfragen-Grenze pro Lauf reicht
    if (minute % 10 === 5) ctx.waitUntil(syncNicknames(env));
    if (minute % 10 !== 0) return;
    ctx.waitUntil(scheduledLeaderboards(env));
    // Abgelaufene Warns stündlich prüfen
    if (minute === 0) {
      ctx.waitUntil(expireWarns(env));
      ctx.waitUntil(expireSperren(env));
      ctx.waitUntil(expireAbmeldungen(env));
    }
    // Teamliste und Teamler-Zähler alle 4 Stunden auffrischen
    if (minute === 0 && new Date(_event.scheduledTime).getUTCHours() % 4 === 0) {
      ctx.waitUntil(scheduledTeamliste(env));
      ctx.waitUntil(scheduledTeamZaehler(env));
    }
    // Teamwarn-Liste alle 10 Minuten auffrischen
    ctx.waitUntil(scheduledTeamwarnliste(env));
  },
} satisfies ExportedHandler<Env>;

async function route(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (i.type === InteractionType.APPLICATION_COMMAND) {
    const sub = i.data.options?.[0]?.name;
    if ((i.data.name === "posten" || i.data.name === "einstellungen") && !hasPerm(i, Perm.MANAGE_GUILD)) {
      return reply("⛔ Dafür fehlt dir die nötige Rolle.");
    }
    switch (i.data.name) {
      case "posten":
        return handlePosten(env, ctx, i);
      case "einstellungen":
        return handleEinstellungen(env, i);
      case "ticket":
        return ticketCommand(env, ctx, i);
      case "bewerbung":
        if (sub === "status") return statusCommand(env, i);
        return showApplicationForm(env, i, i.data.options[0].options?.[0]?.value ?? BEREICHE[0].id);
      case "bewerbungssperre":
        return bewerbungssperreCommand(env, ctx, i);
      case "abmeldung":
        return abmeldungCommand(env, ctx, i);
      case "rollevergeben":
        return rolleVergeben(env, ctx, i);
      case "rang":
        return rangCommand(env, ctx, i);
      case "schicht":
        if (sub === "reset") return schichtResetAsk(i, i.data.options[0].options?.[0]?.value);
        return schichtCommand(env, ctx, i);
      case "rp":
        return handleRp(env, ctx, i, sub === "ende" ? "end" : "start");
    }
    return reply("Unbekannter Befehl.");
  }

  if (i.type === InteractionType.MESSAGE_COMPONENT || i.type === InteractionType.MODAL_SUBMIT) {
    const [area, action, arg, arg2] = String(i.data.custom_id).split(":");
    const isModal = i.type === InteractionType.MODAL_SUBMIT;

    if (area === "ticket") {
      if (action === "open") return openTicketButton(env, i, arg);
      if (action === "select") return openTicketButton(env, i, i.data.values?.[0]);
      if (action === "modal" && isModal) return submitTicketModal(env, ctx, i, arg);
      if (action === "claim") return claimTicket(env, i);
      if (action === "release") return releaseTicket(env, i);
      if (action === "close") return closeTicket(env, ctx, i);
      if (action === "reopen") return reopenTicket(env, ctx, i);
      if (action === "delete") return deleteTicket(env, ctx, i);
    }
    if (area === "bewerbung") {
      if (action === "start") return showApplicationForm(env, i, arg);
      if (action === "select") return showApplicationForm(env, i, i.data.values?.[0]);
      if (action === "modal" && isModal) return submitApplicationModal(env, ctx, i, arg, Number(arg2 ?? 0));
      if (action === "weiter") return showApplicationForm(env, i, arg, Number(arg2));
      if (action === "akzept") return acceptDeclaration(env, ctx, i, arg);
      if (action === "accept") return acceptButton(env, ctx, i, Number(arg));
      if (action === "reject") return rejectButton(env, i, Number(arg));
      if (action === "rejectmodal" && isModal) return rejectModal(env, ctx, i, Number(arg));
    }
    if (area === "abmeldung") return handleAbmeldung(env, ctx, i, action, arg);
    if (area === "teampanel") return handleTeampanel(env, ctx, i, action, arg);
    if (area === "spielerlog") return handleSpielerlog(env, ctx, i, action, arg);
    if (area === "schichtreset") return schichtResetConfirm(env, ctx, i, arg, action === "ok");
    if (area === "schicht") return handleSchichtButton(env, ctx, i, action);
    if (area === "rp") {
      if (action === "start") return handleRp(env, ctx, i, "start");
      if (action === "end") return handleRp(env, ctx, i, "end");
    }
  }
  return reply("Diese Aktion kenne ich nicht (mehr).");
}
