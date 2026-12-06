import type { Env } from "./env";
import { BEREICHE, findBereich } from "./content";
import { createApplication, openApplicationCount, STATUS_LABEL, validateAnswers, type Application } from "./handlers/bewerbung";

/**
 * Web-API für die spätere Bewerbungs-Webseite.
 * Doku: docs/API.md
 */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
};

function out(data: unknown, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json;charset=UTF-8", ...CORS },
  });
}

function authorized(req: Request, env: Env): boolean {
  if (!env.API_KEY) return false;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (given.length !== env.API_KEY.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ env.API_KEY.charCodeAt(i);
  return diff === 0;
}

function publicApp(a: Application) {
  return {
    id: a.id,
    discord_user_id: a.user_id,
    discord_name: a.user_name,
    quelle: a.source,
    bereich: a.position,
    antworten: JSON.parse(a.answers),
    status: a.status,
    status_text: STATUS_LABEL[a.status] ?? a.status,
    bearbeitet_von: a.reviewer_id,
    begruendung: a.review_note,
    erstellt_am: a.created_at + "Z",
    bearbeitet_am: a.reviewed_at ? a.reviewed_at + "Z" : null,
  };
}

export async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const path = url.pathname.replace(/\/+$/, "");

  // Öffentlich: Bereiche und Fragen, damit die Webseite das Formular bauen kann.
  if (path === "/api/bewerbung/bereiche" && req.method === "GET") {
    return out({
      bereiche: BEREICHE.map((b) => ({
        id: b.id, name: b.name, emoji: b.emoji, beschreibung: b.beschreibung,
        fragen: b.fragen.map((f) => ({ id: f.id, frage: f.frage, typ: f.typ, max: f.max ?? (f.typ === "kurz" ? 200 : 1000) })),
      })),
    });
  }

  if (!env.API_KEY) return out({ fehler: "API ist noch nicht eingerichtet (API_KEY fehlt)." }, 503);
  if (!authorized(req, env)) return out({ fehler: "Nicht autorisiert." }, 401);
  const guildId = env.DISCORD_GUILD_ID;

  if (path === "/api/bewerbungen" && req.method === "POST") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return out({ fehler: "Ungültiges JSON." }, 400);
    }
    const b = findBereich(String(body?.bereich ?? ""));
    if (!b) return out({ fehler: "Unbekannter Bereich.", bereiche: BEREICHE.map((x) => x.id) }, 400);
    const uid = body.discord_user_id ? String(body.discord_user_id) : null;
    if (uid && !/^\d{17,20}$/.test(uid)) return out({ fehler: "discord_user_id ist keine gültige Discord-ID." }, 400);
    if (!uid && !body.discord_name) return out({ fehler: "discord_user_id oder discord_name wird benötigt." }, 400);
    if (uid && (await openApplicationCount(env, guildId, uid, b.id)) > 0) {
      return out({ fehler: "Es gibt schon eine offene Bewerbung für diesen Bereich." }, 409);
    }
    const v = validateAnswers(b, body.antworten ?? {});
    if (!v.ok) return out({ fehler: v.error }, 400);
    const app = await createApplication(env, {
      guildId, userId: uid, userName: body.discord_name ? String(body.discord_name).slice(0, 100) : null,
      source: "web", bereich: b.id, answers: v.answers,
    });
    return out(publicApp(app), 201);
  }

  if (path === "/api/bewerbungen" && req.method === "GET") {
    const where = ["guild_id = ?"];
    const binds: unknown[] = [guildId];
    const status = url.searchParams.get("status");
    const user = url.searchParams.get("discord_user_id");
    if (status) { where.push("status = ?"); binds.push(status); }
    if (user) { where.push("user_id = ?"); binds.push(user); }
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 50) || 50, 200);
    const { results } = await env.DB.prepare(`SELECT * FROM applications WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ${limit}`)
      .bind(...binds)
      .all<Application>();
    return out({ bewerbungen: results.map(publicApp) });
  }

  const m = path.match(/^\/api\/bewerbungen\/(\d+)$/);
  if (m && req.method === "GET") {
    const app = await env.DB.prepare("SELECT * FROM applications WHERE id = ? AND guild_id = ?").bind(Number(m[1]), guildId).first<Application>();
    return app ? out(publicApp(app)) : out({ fehler: "Nicht gefunden." }, 404);
  }

  return out({ fehler: "Unbekannter Endpunkt." }, 404);
}
