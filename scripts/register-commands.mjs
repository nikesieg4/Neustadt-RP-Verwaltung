// Registriert die Slash-Commands für den Neustadt-RP-Server.
// Wird nach jedem Deploy automatisch von GitHub Actions ausgeführt.
// Braucht: DISCORD_BOT_TOKEN (Secret). IDs kommen aus wrangler.toml.
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const toml = readFileSync(new URL("wrangler.toml", root), "utf8");
const v = (name) => process.env[name] || toml.match(new RegExp(`^${name}\\s*=\\s*"([^"]+)"`, "m"))?.[1];

const appId = v("DISCORD_APPLICATION_ID");
const guildId = v("DISCORD_GUILD_ID");
const token = process.env.DISCORD_BOT_TOKEN;
if (!token) {
  console.error("DISCORD_BOT_TOKEN fehlt – Commands wurden NICHT registriert.");
  process.exit(1);
}

const bereiche = JSON.parse(readFileSync(new URL("content/bewerbung.json", root), "utf8")).bereiche;
for (const b of bereiche) {
  for (const f of b.fragen) if (f.frage.length > 145) throw new Error(`Frage zu lang (max. 145 Zeichen): "${f.frage}"`);
}
const ticketArten = JSON.parse(readFileSync(new URL("content/tickets.json", root), "utf8")).arten;
const ticketChoices = ticketArten.slice(0, 25).map((t) => ({ name: t.name, value: t.id }));
const choices = bereiche.map((b) => ({ name: b.name, value: b.id }));
const commands = JSON.parse(
  readFileSync(new URL("src/commands.json", root), "utf8").replaceAll('"__BEREICHE__"', JSON.stringify(choices)).replaceAll('"__TICKETARTEN__"', JSON.stringify(ticketChoices)),
);

const res = await fetch(`https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`, {
  method: "PUT",
  headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
  body: JSON.stringify(commands),
});
if (!res.ok) {
  console.error(`Fehler ${res.status}: ${await res.text()}`);
  process.exit(1);
}
const done = await res.json();
console.log(`✅ ${done.length} Commands registriert: ${done.map((c) => "/" + c.name).join(", ")}`);
