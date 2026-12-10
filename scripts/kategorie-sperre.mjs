// Setzt für eine Rolle in einer Kategorie und allen Kanälen darin alle Rechte auf "verweigert".
// Aufruf: DISCORD_BOT_TOKEN=… DISCORD_GUILD_ID=… node scripts/kategorie-sperre.mjs <kategorieId> <rollenId>
const [kategorienRaw, rollenRaw, ausnahmenRaw = "", erlaubenRaw = ""] = process.argv.slice(2);
const kategorien = kategorienRaw.split(/[ ,]+/).filter(Boolean);
const rollen = (rollenRaw ?? "").split(/[ ,]+/).filter(Boolean);
const ausnahmen = new Set(ausnahmenRaw.split(/[ ,]+/).filter(Boolean));
const { DISCORD_BOT_TOKEN: token, DISCORD_GUILD_ID: guild } = process.env;
if (!kategorien.length || !rollen.length || !token || !guild) throw new Error("kategorieId, rollenId, DISCORD_BOT_TOKEN und DISCORD_GUILD_ID nötig");

// Alle kanalbezogenen Rechte (ohne Administrator)
const BITS = [0,4,6,8,9,10,11,12,13,14,15,16,17,18,20,21,22,23,24,25,28,29,31,32,33,34,35,36,37,38,39,40,41,42,44,45,46,49,50,51,52]; // 51 Nachrichten anpinnen, 52 Slowmode umgehen
// Optional erlaubte Rechte (Bit-Nummern, z. B. "10,16,6,11"); alles andere bleibt verweigert.
const ERLAUBT = erlaubenRaw.split(/[ ,]+/).filter(Boolean).reduce((a, b) => a | (1n << BigInt(b)), 0n);
const DENY = (BITS.reduce((a, b) => a | (1n << BigInt(b)), 0n) & ~ERLAUBT).toString();
const ALLOW = ERLAUBT.toString();

async function api(method, path, body) {
  for (;;) {
    const r = await fetch(`https://discord.com/api/v10${path}`, {
      method,
      headers: { authorization: `Bot ${token}`, "content-type": "application/json", "x-audit-log-reason": "Kategorie-Sperre" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429) { const w = ((await r.json()).retry_after ?? 1) * 1000; await new Promise((s) => setTimeout(s, w)); continue; }
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return r.status === 204 ? null : r.json();
  }
}

const channels = await api("GET", `/guilds/${guild}/channels`);
let fehler = 0, gesamt = 0;
for (const kategorie of kategorien) {
  const cat = channels.find((c) => c.id === kategorie);
  if (!cat) { console.log(`❌ Kategorie ${kategorie} nicht gefunden`); fehler++; continue; }
  const ziele = [cat, ...channels.filter((c) => c.parent_id === kategorie)].filter((c) => !ausnahmen.has(c.id));
  console.log(`== ${cat.name} (${ziele.length} inkl. Kategorie)`);
  for (const c of ziele) {
    for (const rolle of rollen) {
      gesamt++;
      try {
        await api("PUT", `/channels/${c.id}/permissions/${rolle}`, { type: 0, allow: ALLOW, deny: DENY });
      } catch (e) {
        fehler++;
        console.log(`❌ ${c.name} / ${rolle}: ${e.message}`);
      }
    }
    console.log(`✅ ${c.name}`);
  }
}
if (ausnahmen.size) console.log(`Ausgelassen: ${[...ausnahmen].join(", ")}`);
console.log(`Fertig: ${gesamt - fehler}/${gesamt} Sperren gesetzt.`);
if (fehler) process.exit(1);
