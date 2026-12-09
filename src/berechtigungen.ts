import type { Env } from "./env";
import { discord, Perm, reply, userId, type Interaction } from "./discord";
import regeln from "../content/berechtigungen.json";

const RULES = regeln as Record<string, string>;

/** Welcher Eintrag aus berechtigungen.json gilt für diese Interaktion? */
export function ruleKey(i: Interaction): string | undefined {
  if (i.type === 2) {
    const name: string = i.data.name;
    const sub = i.data.options?.[0];
    if (sub?.type === 1 || sub?.type === 2) {
      if (name === "schicht" && sub.name === "ansehen") {
        const nutzer = sub.options?.find((o: any) => o.name === "nutzer")?.value;
        if (nutzer && nutzer !== userId(i)) return "schicht ansehen nutzer";
        return "schicht ansehen";
      }
      const key = `${name} ${sub.name}`;
      if (RULES[key]) return key;
    }
    return name;
  }
  const [area, action] = String(i.data?.custom_id ?? "").split(":");
  const k1 = `button ${area} ${action}`;
  if (RULES[k1]) return k1;
  return `button ${area}`;
}

let roleCache: { at: number; pos: Map<string, number> } | undefined;

async function rolePositions(env: Env, guildId: string): Promise<Map<string, number>> {
  if (roleCache && Date.now() - roleCache.at < 5 * 60_000) return roleCache.pos;
  const roles = await discord<{ id: string; position: number }[]>(env, "GET", `/guilds/${guildId}/roles`);
  roleCache = { at: Date.now(), pos: new Map(roles.map((r) => [r.id, r.position])) };
  return roleCache.pos;
}

/**
 * Prüft die eingetragene Mindest-Rolle. Gibt eine Ablehnung zurück oder undefined.
 * Bei Erfolg wird die Interaktion als berechtigt markiert, damit die eingebauten
 * Prüfungen (Server verwalten, Rollen verwalten, Team) sie durchlassen.
 */
export async function checkRolle(env: Env, i: Interaction): Promise<Response | undefined> {
  const key = ruleKey(i);
  const roleId = key ? RULES[key] : undefined;
  if (!roleId || key === "_info") return undefined;

  const perms = BigInt(i.member?.permissions ?? "0");
  if ((perms & Perm.ADMINISTRATOR) !== 0n) {
    i.berechtigt = true;
    return undefined;
  }
  const pos = await rolePositions(env, i.guild_id!);
  const need = pos.get(roleId);
  if (need === undefined) return undefined; // Rolle existiert nicht (mehr): alte Regel greift
  const mine = Math.max(-1, ...(i.member?.roles ?? []).map((r) => pos.get(r) ?? -1));
  if (mine >= need) {
    i.berechtigt = true;
    return undefined;
  }
  return reply(`⛔ Dafür brauchst du mindestens die Rolle <@&${roleId}>.`);
}
