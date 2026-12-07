import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

/**
 * Hält eine Verbindung zum Discord-Gateway offen, damit der Bot als "Online" angezeigt wird.
 * Befehle und Knöpfe laufen weiterhin über den HTTP-Endpunkt; diese Verbindung ist nur für den Status.
 * Ein Alarm prüft jede Minute, ob die Verbindung noch steht, und baut sie sonst neu auf.
 */
const GATEWAY = "https://gateway.discord.gg/?v=10&encoding=json";
const CHECK_EVERY_MS = 60_000;

export class Gateway extends DurableObject<Env> {
  private ws: WebSocket | null = null;
  private seq: number | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private lastAck = 0;
  private interval = 41_250;
  private connecting = false;
  private readyAt = 0;

  private lastError: string | null = null;

  async fetch(): Promise<Response> {
    try {
      await this.ensure();
    } catch (err) {
      this.lastError = String(err instanceof Error ? err.stack ?? err.message : err);
    }
    return Response.json({
      fehler: this.lastError,
      verbunden: !!this.ws,
      bereit_seit: this.readyAt ? new Date(this.readyAt).toISOString() : null,
      letzter_herzschlag: this.lastAck ? new Date(this.lastAck).toISOString() : null,
    });
  }

  async alarm() {
    await this.ensure();
  }

  private async ensure() {
    const alive = this.ws && Date.now() - this.lastAck < this.interval * 2 + 10_000;
    if (!alive && !this.connecting) await this.openGateway();
    await this.ctx.storage.setAlarm(Date.now() + CHECK_EVERY_MS);
  }

  private cleanup() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    try {
      this.ws?.close(1000, "reconnect");
    } catch {
      /* egal */
    }
    this.ws = null;
  }

  private async openGateway() {
    this.connecting = true;
    this.cleanup();
    try {
      const res = await fetch(GATEWAY, { headers: { Upgrade: "websocket" } });
      const ws = res.webSocket;
      if (!ws) throw new Error(`Gateway-Verbindung fehlgeschlagen (${res.status})`);
      ws.accept();
      this.ws = ws;
      this.lastAck = Date.now();
      ws.addEventListener("message", (e) => this.onMessage(ws, e.data as string));
      ws.addEventListener("close", (e) => {
        console.log("Gateway geschlossen", e.code, e.reason);
        this.lastError = `Gateway geschlossen: ${e.code} ${e.reason}`;
        if (this.ws === ws) this.cleanup();
      });
      ws.addEventListener("error", () => {
        if (this.ws === ws) this.cleanup();
      });
    } catch (err) {
      console.error(err);
      this.lastError = String(err instanceof Error ? err.message : err);
      this.cleanup();
    } finally {
      this.connecting = false;
    }
  }

  private send(ws: WebSocket, payload: unknown) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      /* Verbindung weg – der nächste Alarm baut neu auf */
    }
  }

  private onMessage(ws: WebSocket, raw: string) {
    const msg = JSON.parse(raw) as { op: number; d: any; s: number | null; t: string | null };
    if (msg.s !== null && msg.s !== undefined) this.seq = msg.s;

    switch (msg.op) {
      case 10: // Hello
        this.interval = msg.d.heartbeat_interval;
        this.heartbeat = setInterval(() => this.send(ws, { op: 1, d: this.seq }), this.interval);
        this.send(ws, {
          op: 2,
          d: {
            token: this.env.DISCORD_BOT_TOKEN,
            intents: 0,
            properties: { os: "cloudflare", browser: "neustadt-rp", device: "neustadt-rp" },
            presence: {
              status: "online",
              since: null,
              afk: false,
              activities: [{ name: "Custom Status", type: 4, state: "🚨 Neustadt RP • Verwaltung" }],
            },
          },
        });
        break;
      case 11: // Heartbeat ACK
        this.lastAck = Date.now();
        break;
      case 1: // Server will sofort einen Heartbeat
        this.send(ws, { op: 1, d: this.seq });
        break;
      case 7: // Reconnect
      case 9: // Invalid Session
        this.cleanup();
        break;
      case 0:
        if (msg.t === "READY") {
          this.readyAt = Date.now();
          this.lastAck = Date.now();
        }
        break;
    }
  }
}
