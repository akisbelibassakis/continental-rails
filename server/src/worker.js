// Cloudflare entry point. wss://…/room/CODE goes to the Durable Object that runs that room
// (room.js); this file only connects room.js to Cloudflare's sockets, storage and alarms.
import { DurableObject } from 'cloudflare:workers';
import { createEngine } from '../build/engine.js';
import { RoomCore } from './room.js';

const DAY = 24 * 3600 * 1000;

export default {
  async fetch(req, env) {
    const m = new URL(req.url).pathname.match(/^\/room\/([A-Z0-9]{5})$/);
    if (!m) return new Response('Continental Rails game server', { status: 200 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.core = new RoomCore({
      createEngine,
      save: state => {
        const s = JSON.stringify(state), over = !!(state.game && state.game.over), now = Date.now();
        if (s === this.saved) return;
        this.saved = s;
        ctx.storage.put('room', s);
        // forget a finished game after a day, an abandoned one after a week
        if (over !== this.over || !(now - this.alarmSet < 3600000)) {
          this.over = over; this.alarmSet = now;
          ctx.storage.setAlarm(now + (over ? 1 : 7) * DAY);
        }
      },
      forget: () => { this.saved = this.alarmSet = null; ctx.storage.deleteAlarm(); ctx.storage.deleteAll(); },
    });
    ctx.blockConcurrencyWhile(async () => {
      const s = await ctx.storage.get('room');
      if (s) this.core.restore(JSON.parse(s));
    });
  }

  async fetch(req) {
    const code = new URL(req.url).pathname.slice(-5), [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const conn = {
      send: o => { try { ws.send(JSON.stringify(o)); } catch (e) { /* already closed */ } },
      close: () => { try { ws.close(1000, 'bye'); } catch (e) { /* already closed */ } },
    };
    ws.addEventListener('message', e => {
      if (typeof e.data !== 'string' || e.data.length > 4000) return conn.close();
      let m;
      try { m = JSON.parse(e.data); } catch (err) { return conn.close(); }
      this.core.message(conn, m, code);
    });
    // answer the goodbye, or the browser waits a long time before it dials again
    const gone = () => { conn.close(); this.core.gone(conn); };
    ws.addEventListener('close', gone);
    ws.addEventListener('error', gone);
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    this.core.shut();
    await this.ctx.storage.deleteAll();
  }
}
