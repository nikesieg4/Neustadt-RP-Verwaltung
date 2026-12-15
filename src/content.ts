import discordRegelwerk from "../content/discord-regelwerk.md";
import ingameRegelwerk from "../content/ingame-regelwerk.md";
import strafkatalog from "../content/strafkatalog.md";
import teamRegelwerk from "../content/team-regelwerk.md";
import serverinfo from "../content/serverinfo.md";
import ticketPanel from "../content/ticket-panel.md";
import entbannungPanel from "../content/entbannung-panel.md";
import bewerbungData from "../content/bewerbung.json";
import ticketData from "../content/tickets.json";

export const INFO_TEXTS: Record<string, { title: string; text: string }> = {
  "discord-regelwerk": { title: "Discord-Regelwerk", text: discordRegelwerk },
  "ingame-regelwerk": { title: "Ingame-Regelwerk", text: ingameRegelwerk },
  strafkatalog: { title: "Strafkatalog", text: strafkatalog },
  "team-regelwerk": { title: "Team-Regelwerk", text: teamRegelwerk },
  serverinfo: { title: "Server-Infos", text: serverinfo },
};

export interface Frage {
  id: string;
  frage: string;
  typ: "kurz" | "lang";
  max?: number;
  optional?: boolean;
}
export interface Bereich {
  id: string;
  name: string;
  emoji?: string;
  beschreibung?: string;
  /** eigenes Panel (/posten) statt im Team-Bewerbungspanel */
  eigenes_panel?: boolean;
  panel_text?: string;
  /** Abschlusserklärung, die vor dem Absenden akzeptiert werden muss */
  erklaerung?: string;
  bestaetigung?: string;
  /** Text nach dem Absenden */
  danke?: string;
  fragen: Frage[];
}
export interface TicketArt {
  id: string;
  name: string;
  emoji?: string;
  stil?: number;
  beschreibung?: string;
  /** true = nicht im normalen Ticket-Panel, sondern eigenes Panel */
  eigenes_panel?: boolean;
  /** eigene Formularfelder statt Betreff/Beschreibung */
  /** Nur diese Rollen sehen/bearbeiten Tickets dieser Art (sonst Team-Rolle) */
  rollen?: string[];
  felder?: { id: string; label: string; typ: "kurz" | "lang"; max?: number; optional?: boolean }[];
}

export const ENTBANNUNG_PANEL_TEXT: string = entbannungPanel;
export const TICKET_PANEL_TEXT: string = ticketPanel;

export const BEREICHE: Bereich[] = (bewerbungData as { bereiche: Bereich[] }).bereiche;
export const TICKET_ARTEN: TicketArt[] = (ticketData as { arten: TicketArt[] }).arten;

export const findBereich = (id: string) => BEREICHE.find((b) => b.id === id);
export const findTicketArt = (id: string) => TICKET_ARTEN.find((t) => t.id === id);
