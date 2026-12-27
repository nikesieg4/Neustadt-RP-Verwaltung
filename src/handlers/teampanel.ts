import type { Env } from "../env";
import { button, ButtonStyle, Colors, json, reply, ResponseType, row, type Interaction } from "../discord";
import { checkRolle } from "../berechtigungen";
import { rangCommand } from "./rang";

type Aktion = "nachtragen" | "einstellen" | "uprank" | "downrank" | "warn" | "unwarn" | "teamkick";
const AKTIONEN: Aktion[] = ["nachtragen", "einstellen", "uprank", "downrank", "warn", "unwarn", "teamkick"];

export function teampanelMessage() {
  return {
    embeds: [
      {
        title: "🗂️┃Team-Verwaltung – Neustadt RP",
        description:
          "Hier verwaltet die Leitung das Team. Klick auf eine Aktion, wähl die Person aus und füll das Formular aus.\n\n" +
          "🎉 **Einstellen**: Neues Teammitglied aufnehmen (Team-Rolle + Rang, Personalakte)\n" +
          "📈 **Uprank**: Befördern (neuer Rang, optional Zusatzrollen)\n" +
          "📉 **Downrank**: Zurückstufen (neuer Rang, optional Rollen entfernen)\n" +
          "⚠️ **Warn**: Teamwarn geben (3. Warn = Teamsperre)\n" +
          "✅ **Unwarn**: Warn entfernen\n" +
          "🚪 **Teamkick**: Aus dem Team entfernen (alle Teamrollen weg)\n" +
          "🗂️ **Akte nachtragen**: Älteren Vorgang mit Datum in die Personalakte eintragen (ändert keine Rollen)\n\n" +
          "Alles wird angekündigt, geloggt und in der Personalakte vermerkt.",
        color: Colors.BLUE,
        footer: { text: "Neustadt RP • Teamverwaltung" },
      },
    ],
    components: [
      row(
        button("teampanel:uprank", "Uprank", ButtonStyle.SUCCESS, "📈"),
        button("teampanel:downrank", "Downrank", ButtonStyle.SECONDARY, "📉"),
        button("teampanel:warn", "Warn", ButtonStyle.DANGER, "⚠️"),
        button("teampanel:unwarn", "Unwarn", ButtonStyle.PRIMARY, "✅"),
      ),
      row(
        button("teampanel:einstellen", "Einstellen", ButtonStyle.SUCCESS, "🎉"),
        button("teampanel:teamkick", "Teamkick", ButtonStyle.DANGER, "🚪"),
        button("teampanel:nachtragen", "Akte nachtragen", ButtonStyle.SECONDARY, "🗂️"),
      ),
    ],
  };
}

// ---- Modal mit Auswahlmenüs (Label-Komponenten) ----
const label = (text: string, component: Record<string, unknown>, description?: string) => ({
  type: 18,
  label: text.slice(0, 45),
  ...(description ? { description: description.slice(0, 100) } : {}),
  component,
});
const nutzer = () => label("Person", { type: 5, custom_id: "nutzer", min_values: 1, max_values: 1, required: true });
const rolle = (id: string, text: string, required: boolean, max = 1, description?: string) =>
  label(text, { type: 6, custom_id: id, min_values: required ? 1 : 0, max_values: max, required }, description);
const text = (id: string, t: string, required: boolean, style: 1 | 2 = 1, max = 500, placeholder?: string, description?: string) =>
  label(t, { type: 4, custom_id: id, style, required, max_length: max, ...(placeholder ? { placeholder } : {}) }, description);

function formular(aktion: Aktion) {
  const titel: Record<Aktion, string> = {
    nachtragen: "🗂️ Akte nachtragen", einstellen: "🎉 Einstellen", uprank: "📈 Uprank", downrank: "📉 Downrank", warn: "⚠️ Teamwarn", unwarn: "✅ Warn entfernen", teamkick: "🚪 Teamkick",
  };
  let components: unknown[];
  if (aktion === "uprank" || aktion === "downrank") {
    const up = aktion === "uprank";
    components = [
      nutzer(),
      rolle("nachher", "Neuer Rang", true),
      rolle("vorher", "Bisheriger Rang (wird entfernt)", false),
      up
        ? rolle("zusatz", "Zusätzliche Rollen geben (optional)", false, 3)
        : rolle("entfernen", "Weitere Rollen entfernen (optional)", false, 3),
      text("grund", "Grund (optional)", false, 2),
    ];
  } else if (aktion === "nachtragen") {
    components = [
      nutzer(),
      label("Was wird nachgetragen?", {
        type: 3, custom_id: "art", required: true, min_values: 1, max_values: 1,
        options: [
          { label: "Einstellung", value: "einstellung", emoji: { name: "🎉" } },
          { label: "Uprank", value: "uprank", emoji: { name: "📈" } },
          { label: "Downrank", value: "downrank", emoji: { name: "📉" } },
          { label: "Teamwarn", value: "warn", emoji: { name: "⚠️" } },
          { label: "Warn entfernt", value: "unwarn", emoji: { name: "✅" } },
          { label: "Teamkick", value: "teamkick", emoji: { name: "🚪" } },
          { label: "Sonstiges", value: "sonstiges", emoji: { name: "📝" } },
        ],
      }),
      text("datum", "Datum (TT.MM.JJJJ)", true, 1, 10, "03.11.2026"),
      rolle("rang", "Rang (optional)", false),
      text("grund", "Grund / Notiz (optional)", false, 2),
    ];
  } else if (aktion === "einstellen") {
    components = [nutzer(), rolle("rang", "Start-Rang", true), text("grund", "Notiz (optional)", false, 2)];
  } else if (aktion === "warn") {
    components = [
      nutzer(),
      text("grund", "Grund", true, 2),
      text("ablauf_tage", "Läuft ab nach … Tagen (leer = 30)", false, 1, 3, "30"),
      text("sperre_tage", "Teamsperre in Tagen (nur beim 3. Warn)", false, 1, 3, undefined, "0 = unbefristet. Nur nötig, wenn es der 3. Warn ist."),
    ];
  } else if (aktion === "unwarn") {
    components = [
      nutzer(),
      label("Wie viele Warns?", {
        type: 3, custom_id: "alle", required: true, min_values: 1, max_values: 1,
        options: [
          { label: "Einen Warn entfernen", value: "nein", default: true },
          { label: "Alle Warns entfernen", value: "ja" },
        ],
      }),
      text("grund", "Grund (optional)", false, 2),
    ];
  } else {
    components = [nutzer(), text("grund", "Grund", true, 2)];
  }
  return json({ type: ResponseType.MODAL, data: { custom_id: `teampanel:modal:${aktion}`, title: titel[aktion], components } });
}

/** Werte aus Label-Komponenten lesen: Textfelder → value, Auswahlmenüs → values */
function werte(i: Interaction): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  const walk = (c: any) => {
    if (!c) return;
    if (c.component) walk(c.component);
    for (const x of c.components ?? []) walk(x);
    if (c.custom_id) out[c.custom_id] = c.values ?? c.value ?? "";
  };
  for (const c of i.data?.components ?? []) walk(c);
  return out;
}

const eins = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const zahl = (v: string | string[] | undefined) => {
  const s = eins(v)?.trim();
  if (!s) return undefined;
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
};

export async function handleTeampanel(env: Env, ctx: ExecutionContext, i: Interaction, action: string, arg?: string): Promise<Response> {
  if (action !== "modal") {
    if (!AKTIONEN.includes(action as Aktion)) return reply("Diese Aktion kenne ich nicht (mehr).");
    return formular(action as Aktion);
  }
  const aktion = arg as Aktion;
  if (!AKTIONEN.includes(aktion)) return reply("Diese Aktion kenne ich nicht (mehr).");
  const v = werte(i);
  const target = eins(v.nutzer);
  if (!target) return reply("❌ Bitte eine Person auswählen.");

  // In die Optionen von /rang <aktion> übersetzen und die bestehende Logik nutzen
  const opt = (name: string, value: unknown) => (value === undefined || value === "" ? [] : [{ name, value }]);
  let options: { name: string; value: unknown }[] = [...opt("nutzer", target), ...opt("grund", eins(v.grund)?.trim())];
  if (aktion === "uprank" || aktion === "downrank") {
    const extra = (Array.isArray(v.zusatz) ? v.zusatz : Array.isArray(v.entfernen) ? v.entfernen : []).slice(0, 3);
    const prefix = aktion === "uprank" ? "zusatz" : "entfernen";
    options.push(...opt("nachher", eins(v.nachher)), ...opt("vorher", eins(v.vorher)));
    extra.forEach((r, n) => options.push({ name: `${prefix}${n + 1}`, value: r }));
  } else if (aktion === "nachtragen") {
    options.push(...opt("art", eins(v.art)), ...opt("datum", eins(v.datum)?.trim()), ...opt("rang", eins(v.rang)));
  } else if (aktion === "einstellen") {
    options.push(...opt("rang", eins(v.rang)));
  } else if (aktion === "warn") {
    const ablauf = zahl(v.ablauf_tage);
    const sperre = zahl(v.sperre_tage);
    if (Number.isNaN(ablauf) || (ablauf !== undefined && (ablauf < 1 || ablauf > 365))) return reply("❌ „Läuft ab nach … Tagen“ muss eine Zahl von 1 bis 365 sein.");
    if (Number.isNaN(sperre) || (sperre !== undefined && (sperre < 0 || sperre > 365))) return reply("❌ Die Sperr-Dauer muss eine Zahl von 0 bis 365 sein.");
    options.push(...opt("ablauf_tage", ablauf), ...opt("sperre_tage", sperre));
  } else if (aktion === "unwarn") {
    if (eins(v.alle) === "ja") options.push({ name: "alle", value: true });
  }

  const synthetic: Interaction = {
    ...i,
    type: 2,
    berechtigt: undefined,
    data: { name: "rang", options: [{ type: 1, name: aktion, options }], resolved: i.data?.resolved },
  };
  const denied = await checkRolle(env, synthetic);
  if (denied) return denied;
  return rangCommand(env, ctx, synthetic);
}
