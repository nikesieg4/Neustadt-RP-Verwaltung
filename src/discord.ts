import type { Env } from "./env";

export const API = "https://discord.com/api/v10";

export const InteractionType = {
  PING: 1,
  APPLICATION_COMMAND: 2,
  MESSAGE_COMPONENT: 3,
  AUTOCOMPLETE: 4,
  MODAL_SUBMIT: 5,
} as const;

export const ResponseType = {
  PONG: 1,
  CHANNEL_MESSAGE: 4,
  DEFERRED_CHANNEL_MESSAGE: 5,
  DEFERRED_UPDATE_MESSAGE: 6,
  UPDATE_MESSAGE: 7,
  MODAL: 9,
} as const;

export const EPHEMERAL = 64;

export const Perm = {
  ADMINISTRATOR: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  EMBED_LINKS: 1n << 14n,
  ATTACH_FILES: 1n << 15n,
  READ_MESSAGE_HISTORY: 1n << 16n,
} as const;

export const Colors = {
  BLUE: 0x1f6feb,
  RED: 0xd0312d,
  GREEN: 0x2ea043,
  ORANGE: 0xf0883e,
  GREY: 0x6e7681,
} as const;

// ---- Typen (nur das, was wir brauchen) ----
export interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
}
export interface Interaction {
  id: string;
  type: number;
  token: string;
  application_id: string;
  guild_id?: string;
  channel_id?: string;
  member?: { user: DiscordUser; roles: string[]; permissions: string; nick?: string | null };
  user?: DiscordUser;
  data?: any;
  message?: any;
  /** Von checkRolle gesetzt, wenn die eingetragene Mindest-Rolle erfüllt ist. */
  berechtigt?: boolean;
}

export function displayName(i: Interaction): string {
  const u = i.member?.user ?? i.user;
  return i.member?.nick || u?.global_name || u?.username || "Unbekannt";
}
export function userId(i: Interaction): string {
  return (i.member?.user ?? i.user)!.id;
}

// ---- Antworten ----
export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json;charset=UTF-8" },
  });
}

export function reply(content: string | Record<string, unknown>, ephemeral = true): Response {
  const data = typeof content === "string" ? { content } : content;
  return json({
    type: ResponseType.CHANNEL_MESSAGE,
    data: { allowed_mentions: { parse: [] }, ...data, flags: ephemeral ? EPHEMERAL : 0 },
  });
}

export function modal(custom_id: string, title: string, inputs: TextInput[]): Response {
  return json({
    type: ResponseType.MODAL,
    data: {
      custom_id,
      title: title.slice(0, 45),
      components: inputs.map((input) => ({ type: 1, components: [{ type: 4, ...input }] })),
    },
  });
}

export interface TextInput {
  custom_id: string;
  label: string;
  style: 1 | 2; // 1 = kurz, 2 = absatz
  required?: boolean;
  placeholder?: string;
  min_length?: number;
  max_length?: number;
  value?: string;
}

/** Liest die Werte aus einem abgeschickten Modal. */
export function modalValues(i: Interaction): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of i.data?.components ?? []) {
    for (const c of row.components ?? []) out[c.custom_id] = c.value ?? "";
  }
  // Neueres Format (Label-Komponenten)
  for (const c of i.data?.components ?? []) {
    if (c.component?.custom_id) out[c.component.custom_id] = c.component.value ?? "";
  }
  return out;
}

// ---- REST ----
export class DiscordError extends Error {
  constructor(public status: number, public body: string, path: string) {
    super(`Discord API ${status} bei ${path}: ${body.slice(0, 300)}`);
  }
}

export async function discord<T = any>(
  env: Env,
  method: string,
  path: string,
  body?: unknown,
  reason?: string,
): Promise<T> {
  const headers: Record<string, string> = {
    authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
    "user-agent": "DiscordBot (https://github.com/nikesieg4/Neustadt-RP-Verwaltung, 1.0)",
  };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  if (reason) headers["x-audit-log-reason"] = encodeURIComponent(reason);

  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(API + path, { method, headers, body: payload });
    if (res.status === 429) {
      const retry = Number(res.headers.get("retry-after") ?? "1");
      await new Promise((r) => setTimeout(r, Math.min(retry, 5) * 1000));
      continue;
    }
    if (!res.ok) throw new DiscordError(res.status, await res.text(), path);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
  throw new DiscordError(429, "rate limited", path);
}

/** Bearbeitet die (verzögerte) Antwort auf eine Interaktion. */
export async function editOriginal(env: Env, i: Interaction, data: Record<string, unknown>) {
  await fetch(`${API}/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}/messages/@original`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ allowed_mentions: { parse: [] }, ...data }),
  });
}

/** Schickt eine weitere (Folge-)Nachricht zur Interaktion. */
export async function followup(env: Env, i: Interaction, data: Record<string, unknown>, ephemeral = true) {
  await fetch(`${API}/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ allowed_mentions: { parse: [] }, ...data, flags: ephemeral ? EPHEMERAL : 0 }),
  });
}

/**
 * Für Aktionen, die länger als 3 Sekunden dauern können: sofort "denkt nach…"
 * antworten und die Arbeit im Hintergrund erledigen. Die Arbeit gibt den Text
 * zurück, der dann angezeigt wird.
 */
export function deferred(
  env: Env,
  ctx: ExecutionContext,
  i: Interaction,
  work: () => Promise<string | Record<string, unknown>>,
  ephemeral = true,
): Response {
  ctx.waitUntil(
    (async () => {
      let result: string | Record<string, unknown>;
      try {
        result = await work();
      } catch (err) {
        console.error(err);
        result = `❌ Das hat nicht geklappt: ${friendlyError(err)}`;
      }
      await editOriginal(env, i, typeof result === "string" ? { content: result } : result);
    })(),
  );
  return json({ type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: ephemeral ? EPHEMERAL : 0 } });
}

export function friendlyError(err: unknown): string {
  if (err instanceof DiscordError) {
    if (err.status === 403) return "Dem Bot fehlen Rechte (Discord meldet 403). Prüfe Rolle und Kanalrechte des Bots.";
    if (err.status === 404) return "Kanal, Rolle oder Nachricht wurde nicht gefunden (vielleicht gelöscht?).";
    return `Discord-Fehler ${err.status}.`;
  }
  return err instanceof Error ? err.message : String(err);
}

export async function sendDM(env: Env, user: string, data: Record<string, unknown>): Promise<boolean> {
  try {
    const dm = await discord<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: user });
    await discord(env, "POST", `/channels/${dm.id}/messages`, data);
    return true;
  } catch {
    return false; // DMs geschlossen o. ä.
  }
}

export function hasPerm(i: Interaction, perm: bigint): boolean {
  if (i.berechtigt && perm !== Perm.ADMINISTRATOR) return true;
  const p = BigInt(i.member?.permissions ?? "0");
  return (p & Perm.ADMINISTRATOR) !== 0n || (p & perm) !== 0n;
}

export function button(custom_id: string, label: string, style = 2, emoji?: string) {
  return { type: 2, custom_id, label, style, ...(emoji ? { emoji: { name: emoji } } : {}) };
}
export function row(...components: unknown[]) {
  return { type: 1, components };
}
export const ButtonStyle = { PRIMARY: 1, SECONDARY: 2, SUCCESS: 3, DANGER: 4 } as const;
