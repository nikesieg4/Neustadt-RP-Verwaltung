// Ticket-Kanal umstellen: Rollen-Overwrites entfernen und andere Rollen als Bearbeiter erlauben.
// node scripts/kanal-rechte.mjs <kanalId> <entfernen,ids> <erlauben,ids>
const [kanal, weg = "", dazu = ""] = process.argv.slice(2);
const token = process.env.DISCORD_BOT_TOKEN;
const ALLOW = ((1n << 10n) | (1n << 11n) | (1n << 13n) | (1n << 14n) | (1n << 15n) | (1n << 16n)).toString();
const api = async (method, path, body) => {
  const r = await fetch(`https://discord.com/api/v10${path}`, { method, headers: { authorization: `Bot ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok && r.status !== 404) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
};
for (const id of weg.split(",").filter(Boolean)) { await api("DELETE", `/channels/${kanal}/permissions/${id}`); console.log(`➖ ${id}`); }
for (const id of dazu.split(",").filter(Boolean)) { await api("PUT", `/channels/${kanal}/permissions/${id}`, { type: 0, allow: ALLOW }); console.log(`➕ ${id}`); }
console.log("Fertig");
