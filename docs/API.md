# Web-API für Bewerbungen

Basis-URL: die Worker-URL, z. B. `https://neustadt-rp-verwaltung.DEINNAME.workers.dev`

Bewerbungen von der Webseite landen genau wie Discord-Bewerbungen im Bewerbungs-Kanal (mit Annehmen/Ablehnen-Knöpfen). Annehmen/Ablehnen passiert im Discord; die Webseite kann den Status abfragen.

## Authentifizierung
Alle Endpunkte außer `GET /api/bewerbung/bereiche` brauchen den Header
```
Authorization: Bearer <API_KEY>
```
`API_KEY` ist ein GitHub-Secret (siehe README). **Den Schlüssel nie im Browser-JavaScript verwenden**, sondern nur im Backend der Webseite (z. B. ein Cloudflare Pages Function), das vorher den Nutzer per Discord-Login (OAuth2, Scope `identify`) erkennt.

## Endpunkte

### `GET /api/bewerbung/bereiche` (öffentlich)
Bereiche und Fragen, damit die Webseite ihr Formular automatisch baut (gleiche Quelle wie im Discord: `content/bewerbung.json`).
```json
{ "bereiche": [ { "id": "polizei", "name": "Polizei", "emoji": "🚓", "beschreibung": "…",
  "fragen": [ { "id": "alter", "frage": "Wie alt bist du?", "typ": "kurz", "max": 3 } ] } ] }
```

### `POST /api/bewerbungen`
```json
{
  "discord_user_id": "123456789012345678",
  "discord_name": "Max",
  "bereich": "polizei",
  "antworten": { "alter": "17", "erfahrung": "…", "motivation": "…", "situation": "…", "aktivitaet": "…" }
}
```
- `201` → die angelegte Bewerbung (Format siehe unten)
- `400` → `{ "fehler": "…" }` (fehlende/zu lange Antwort, unbekannter Bereich)
- `409` → es gibt schon eine offene Bewerbung dieses Nutzers für den Bereich

### `GET /api/bewerbungen?status=offen&discord_user_id=…&limit=50`
Liste (neueste zuerst). Alle Filter optional.

### `GET /api/bewerbungen/{id}`

### Bewerbungs-Objekt
```json
{
  "id": 12, "discord_user_id": "1234…", "discord_name": "Max", "quelle": "web", "bereich": "polizei",
  "antworten": [ { "id": "alter", "frage": "Wie alt bist du?", "antwort": "17" } ],
  "status": "offen | angenommen | abgelehnt", "status_text": "⏳ Offen",
  "bearbeitet_von": null, "begruendung": null,
  "erstellt_am": "2026-12-06T20:00:00Z", "bearbeitet_am": null
}
```
