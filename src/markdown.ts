export interface Embed {
  title?: string;
  description?: string;
  color?: number;
  footer?: { text: string };
  [k: string]: unknown;
}

const DESC_MAX = 4000;
const MSG_MAX = 5800;

function splitLong(text: string, max = DESC_MAX): string[] {
  const parts: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    if ((cur + "\n" + line).length > max && cur) {
      parts.push(cur);
      cur = line;
    } else cur = cur ? cur + "\n" + line : line;
  }
  if (cur) parts.push(cur);
  return parts.flatMap((p) => (p.length > max ? p.match(new RegExp(`[\\s\\S]{1,${max}}`, "g"))! : [p]));
}

/**
 * Macht aus einer Markdown-Datei Discord-Embeds:
 * "# Titel" + Einleitung = erstes Embed, jede "## Überschrift" = eigenes Embed.
 * Gibt eine Liste von Nachrichten (je max. 10 Embeds / ~6000 Zeichen) zurück.
 */
export function markdownToMessages(md: string, color: number, footer?: string): Embed[][] {
  const embeds: Embed[] = [];
  let title: string | undefined;
  let body: string[] = [];
  const flush = () => {
    const text = body.join("\n").trim();
    if (!title && !text) return;
    const chunks = text ? splitLong(text) : [""];
    chunks.forEach((c, idx) => {
      const e: Embed = { color };
      if (idx === 0 && title) e.title = title.slice(0, 256);
      if (c) e.description = c;
      embeds.push(e);
    });
  };
  for (const line of md.replace(/\r\n/g, "\n").split("\n")) {
    const h = line.match(/^#{1,2}\s+(.*)$/);
    if (h) {
      flush();
      title = h[1].trim();
      body = [];
    } else body.push(line);
  }
  flush();
  if (footer && embeds.length) embeds[embeds.length - 1].footer = { text: footer };

  const messages: Embed[][] = [];
  let cur: Embed[] = [];
  let size = 0;
  for (const e of embeds) {
    const len = (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.footer?.text.length ?? 0);
    if (cur.length && (cur.length >= 10 || size + len > MSG_MAX)) {
      messages.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(e);
    size += len;
  }
  if (cur.length) messages.push(cur);
  return messages;
}
