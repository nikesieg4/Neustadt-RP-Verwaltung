// Zeigt Namen zu Kategorie- und Rollen-IDs (nur lesen).
const ids = process.argv.slice(2).join(",").split(/[ ,]+/).filter(Boolean);
const { DISCORD_BOT_TOKEN: token, DISCORD_GUILD_ID: guild } = process.env;
const h = { authorization: `Bot ${token}` };
const ch = await (await fetch(`https://discord.com/api/v10/guilds/${guild}/channels`, { headers: h })).json();
const ro = await (await fetch(`https://discord.com/api/v10/guilds/${guild}/roles`, { headers: h })).json();
for (const id of ids) {
  if (id.startsWith("suche=")) {
    const q = id.slice(6).toLowerCase();
    for (const r of ro.filter((x) => x.name.toLowerCase().includes(q))) console.log(`NAME rolle ${r.id} ${r.name} pos ${r.position}`);
    continue;
  }
  const c = ch.find((x) => x.id === id), r = ro.find((x) => x.id === id);
  if (c) console.log(`NAME kanal ${id} ${c.name} (Kanäle darin: ${ch.filter((x) => x.parent_id === id).length})`);
  else if (r) console.log(`NAME rolle ${id} ${r.name} pos ${r.position}`);
  else console.log(`NAME ? ${id}`);
}
