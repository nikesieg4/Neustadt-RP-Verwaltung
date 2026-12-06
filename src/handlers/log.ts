import type { Env } from "../env";
import { discord } from "../discord";

/** Schreibt einen Eintrag in den Log-Kanal (falls eingestellt). Fehler werden ignoriert. */
export async function log(env: Env, cfg: Record<string, string>, embed: Record<string, unknown>, files?: { name: string; content: string }[]) {
  if (!cfg.log_kanal) return;
  try {
    const payload = { embeds: [{ timestamp: new Date().toISOString(), ...embed }], allowed_mentions: { parse: [] } };
    if (files?.length) {
      const form = new FormData();
      form.append("payload_json", JSON.stringify({ ...payload, attachments: files.map((f, id) => ({ id, filename: f.name })) }));
      files.forEach((f, id) => form.append(`files[${id}]`, new Blob([f.content], { type: "text/plain" }), f.name));
      await discord(env, "POST", `/channels/${cfg.log_kanal}/messages`, form);
    } else {
      await discord(env, "POST", `/channels/${cfg.log_kanal}/messages`, payload);
    }
  } catch (err) {
    console.error("Log fehlgeschlagen", err);
  }
}
