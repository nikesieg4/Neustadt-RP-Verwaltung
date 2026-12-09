# Neustadt RP – Verwaltungsbot

Discord-Bot für **Neustadt RP** (Notruf Hamburg). Läuft komplett auf **Cloudflare Workers** (kein eigener Server nötig) und wird bei **jedem Push auf `main` automatisch aktualisiert**.

## Was der Bot kann

| Bereich | Was passiert |
|---|---|
| 🎫 **Tickets** | Panel mit Auswahlmenü (9 Kategorien, z. B. Support, Leitungsebene, Teambeschwerde). Jede Ticketart kann ihre eigene Discord-Kategorie haben. Formular → privater Ticket-Kanal für Spieler + Team. Übernehmen, Schließen, Wieder öffnen, Löschen mit Protokoll (.txt) im Log-Kanal. `/ticket hinzufuegen`, `/ticket entfernen`. |
| 📝 **Bewerbungen** | Bewerbung fürs **Serverteam**: Panel mit Knopf „Jetzt bewerben“ oder `/bewerbung starten`. Bewerbung landet im Bewerbungs-Kanal mit **Annehmen/Ablehnen**. Bewerber bekommt eine DM, bei Annahme optional automatisch eine Rolle. `/bewerbung status`. Web-API für die spätere Webseite: [docs/API.md](docs/API.md). |
| 📜 **Regelwerk & Infos** | `/posten was:Discord-Regelwerk`, `Ingame-Regelwerk` bzw. `Server-Infos`. Erneutes Posten im selben Kanal ersetzt die alte Version. |
| 🚨 **RP-Start** | `/posten was:RP-Start-Panel` im Verwaltungskanal. Knopf **RP starten** postet die Ankündigung mit Server-Code `1bar2f7f` (+ Ping) in den RP-Kanal, **RP beenden** markiert sie als beendet. Nur fürs Team. |
| ⏱️ **Schichtzeiten** | `/posten was:Schicht-Panel`: Knöpfe Schicht starten, Pause/Fortsetzen, Schicht beenden, Schicht sehen. `/schicht quote stunden:5` setzt die Wochen-Quote (optional `rolle:` oder `nutzer:` für eigene Quoten; Person > höchste Rollen-Quote > Standard; `/schicht quoten` zeigt alle), `/schicht leaderboard` postet das Leaderboard (aktualisiert sich bei jeder Aktion und alle 10 Min, montags 00:00 Endstand + neue Woche). `/schicht ansehen`, `/schicht anpassen` (+/- Minuten), `/schicht beenden` (für andere), `/schicht reset` (alle oder eine Person, mit Sicherheitsabfrage). Optional `/einstellungen schicht-rolle`. |
| 📈 **Upranks** | `/rang uprank` bzw. `/rang downrank`: Nutzer, vorher-Rang, nachher-Rang, bis zu 3 zusätzliche und 3 zu entfernende Ränge, Grund. Der Bot ändert die Rollen und postet eine Ankündigung (Kanal per `/einstellungen uprank-kanal`). `/rang warn` (1. ➜ 2. ➜ 3. Warn = Teamsperre, Rollen in `wrangler.toml` unter `WARN_ROLLEN`) und `/rang unwarn`. Warns sinken nach 30 Tagen ohne neuen Warn automatisch um eine Stufe (beim 3. Warn gibst du mit `sperre_tage` die Dauer der Teamsperre an; danach geht es automatisch zurück auf den 2. Warn und die Teamrollen kommen zurück). `/rang verlauf` zeigt die Historie. Braucht „Rollen verwalten“. |
| 🎁 **Massen-Rollen** | `/rollevergeben alle:@Bürger rolle:@Weihnachten 2026` gibt allen mit der ersten Rolle die zweite (`aktion:Entfernen` nimmt sie wieder weg). Läuft im Hintergrund mit Fortschrittsanzeige. |
| ⚙️ **Einstellungen** | `/einstellungen …` für Team-Rolle, Kanäle, Ping-Rolle, Server-Code und Rollen pro Bewerbungsbereich. `/einstellungen anzeigen` zeigt alles. |

## Texte ändern (ohne Programmieren)

Alles liegt im Ordner [`content/`](content):

- `strafkatalog.md` – Strafkatalog
- `discord-regelwerk.md` und `ingame-regelwerk.md` – die beiden Regelwerke (`#` = Titel, `##` = Abschnitt)
- `serverinfo.md` – Willkommens-/Info-Text
- `bewerbung.json` – Fragen der Team-Bewerbung (beliebig viele, je max. 45 Zeichen; im Discord je 5 Fragen pro Formular-Teil)
- `ticket-panel.md` – Text des Ticket-Panels
- `entbannung-panel.md` – Text des Entbannungs-Panels (Fragen stehen in `tickets.json` bei `entbannung`)
- `tickets.json` – Ticket-Arten (max. 25)

Datei auf GitHub bearbeiten → speichern (Commit auf `main`) → nach ca. 1 Minute ist der Bot aktualisiert. Danach im Discord nochmal `/posten` ausführen, damit die neue Version im Kanal steht.

## Einrichtung (einmalig)

### 1. Discord-Bot vorbereiten
1. <https://discord.com/developers/applications> → deine Anwendung öffnen.
2. **Bot** → **Reset Token** → Token kopieren (niemandem zeigen, nicht in den Chat posten!).
3. **Installation** (oder OAuth2) → Bot mit diesem Link einladen:
   `https://discord.com/oauth2/authorize?client_id=1579167312236388374&scope=bot+applications.commands&permissions=268692496`

### 2. Cloudflare-Token erstellen
1. <https://dash.cloudflare.com/profile/api-tokens> → **Create Token** → Vorlage **Edit Cloudflare Workers**.
2. Bei *Permissions* zusätzlich **Account → D1 → Edit** hinzufügen.
3. Token erstellen und kopieren.
4. Deine **Account ID** steht im Cloudflare-Dashboard unter *Workers & Pages* rechts in der Seitenleiste.

### 3. Secrets in GitHub eintragen
GitHub-Repo → **Settings → Secrets and variables → Actions → New repository secret**:

| Name | Inhalt |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Token aus Schritt 2 |
| `CLOUDFLARE_ACCOUNT_ID` | Account ID aus Schritt 2 |
| `DISCORD_BOT_TOKEN` | Bot-Token aus Schritt 1 |
| `API_KEY` | *(optional, für die Webseite)* ein langes zufälliges Passwort |

Dann **Actions → Deploy auf Cloudflare → Run workflow** (oder einfach etwas pushen).

### 4. Discord mit dem Bot verbinden
1. In Cloudflare unter *Workers & Pages → neustadt-rp-verwaltung* die URL kopieren (z. B. `https://neustadt-rp-verwaltung.DEINNAME.workers.dev`).
2. Discord Developer Portal → **General Information → Interactions Endpoint URL** → URL eintragen → **Save**. (Discord testet die URL sofort, es muss grün speichern.)

### 5. Im Discord einstellen
Als Admin im Server:
```
/einstellungen team-rolle rolle:@Team
/einstellungen ticket-kategorie kategorie:TICKETS                        (Standard)
/einstellungen ticket-kategorie kategorie:SUPPORT art:Support-Anliegen  (je Ticketart)
/einstellungen ticket-kategorie kategorie:ENTBANNUNG art:Entbannungsantrag
/einstellungen log-kanal kanal:#bot-log
/einstellungen bewerbungs-kanal kanal:#bewerbungen-prüfen
/einstellungen rp-kanal kanal:#rp-ankündigungen
/einstellungen rp-ping-rolle rolle:@RP-Ping
/einstellungen bewerbungs-rolle bereich:Serverteam rolle:@Team

/posten was:Discord-Regelwerk    (im Regelwerk-Kanal)
/posten was:Ingame-Regelwerk     (im Regelwerk-Kanal)
/posten was:Strafkatalog
/posten was:Server-Infos         (im Info-Kanal)
/posten was:Ticket-Panel         (im Support-Kanal)
/posten was:Entbannungs-Panel     (im Entbannungs-Kanal)
/posten was:Bewerbungs-Panel     (im Bewerbungs-Kanal)
/posten was:RP-Start-Panel       (im Verwaltungskanal)
/posten was:Schicht-Panel        (im Schicht-Kanal)
/posten was:Teamliste            (braucht „Server Members Intent“, aktualisiert sich alle 30 Min)
/schicht leaderboard             (im Leaderboard-Kanal)
/schicht quote stunden:5
```
Wichtig: Die Rolle des Bots muss in den Server-Einstellungen **über** den Rollen stehen, die er bei Bewerbungen vergeben soll.

## Technik

- `src/` – Worker (TypeScript), Discord-Interaktionen über HTTP (`POST /`)
- `migrations/` – D1-Datenbank (Tickets, Bewerbungen, Einstellungen, RP-Sessions)
- `.github/workflows/deploy.yml` – Auto-Deploy: Migrationen → `wrangler deploy` → Secrets → Slash-Commands
- Lokal testen: `npm install`, `.dev.vars` mit `DISCORD_BOT_TOKEN=…` anlegen, `npx wrangler d1 migrations apply DB --local`, `npm run dev`

## Berechtigungen (Rolle oder höher)

`content/berechtigungen.json` legt pro Befehl (`"rang warn"`, `"schicht quote"`, …) oder Knopf (`"button schichtreset"`) die Mindest-Rolle fest. Wer diese Rolle oder eine höher eingestufte hat, darf die Aktion nutzen; Admins dürfen immer. Ohne Eintrag gilt die eingebaute Regel (Team-Rolle bzw. Server verwalten).
