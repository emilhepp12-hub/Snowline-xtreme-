// SNOWLINE Online für Cloudflare Workers (Spiel kommt aus public/, Räume laufen in einem Durable Object)
import { DurableObject } from 'cloudflare:workers';

const MAX_PLAYERS = 16;
const clean = (s, max, fb) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>&"'`\\]/g, '').trim().slice(0, max) || fb;
const roomCode = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12) || 'SNOW';
const hexOk = s => typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s);
const num = (v, lim) => (Number.isFinite(v) && Math.abs(v) <= lim) ? v : 0;
const arr = (a, n, lim) => (Array.isArray(a) && a.length === n) ? a.map(v => num(v, lim)) : null;
const look = l => ({
  jacket: hexOk(l?.jacket) ? l.jacket : '#ff6a2a',
  pants: hexOk(l?.pants) ? l.pants : '#2b3a2b',
  helmet: hexOk(l?.helmet) ? l.helmet : '#f2f2f2'
});
const send = (ws, data) => { try { ws.send(typeof data === 'string' ? data : JSON.stringify(data)); } catch {} };

export class Lobby extends DurableObject {
  rooms = new Map();
  nextId = 1;

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket erwartet', { status: 426 });
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const me = { ws, id: 0, room: null, tokens: 60, sec: 0 };

    ws.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string' || data.length > 2048) return;
      const sec = Math.floor(Date.now() / 1000);
      if (sec !== me.sec) { me.sec = sec; me.tokens = 60; }
      if (--me.tokens < 0) return;
      let m; try { m = JSON.parse(data); } catch { return; }
      if (!m || typeof m !== 'object') return;

      if (m.t === 'join' && !me.room) {
        const code = roomCode(m.room);
        let room = this.rooms.get(code);
        if (!room) {
          room = { code, seed: Math.round(Math.random() * 5e5) / 1000, map: [0, 1, 2].includes(m.map) ? m.map : 0, players: new Map() };
          this.rooms.set(code, room);
        }
        if (room.players.size >= MAX_PLAYERS) { send(ws, { t: 'full' }); return ws.close(4001, 'full'); }
        me.id = this.nextId++; me.room = room;
        me.name = clean(m.name, 16, 'Spieler' + me.id);
        me.look = look(m.look);
        const players = [...room.players.values()].map(p => ({ id: p.id, name: p.name, look: p.look }));
        room.players.set(me.id, me);
        send(ws, { t: 'welcome', id: me.id, room: code, seed: room.seed, map: room.map, players });
        room.players.forEach(p => { if (p !== me) send(p.ws, { t: 'join', id: me.id, name: me.name, look: me.look }); });
        return;
      }
      if (!me.room) return;

      let out;
      if (m.t === 's') {
        const p = arr(m.p, 3, 1e5), q = arr(m.q, 4, 2), v = arr(m.v, 3, 500);
        if (!p || !q || !v) return;
        out = JSON.stringify({
          t: 's', id: me.id, p, q, v,
          m: [0, 1, 2].includes(m.m) ? m.m : 0,
          gl: m.gl ? 1 : 0,
          gc: m.gc === 'rb' || hexOk(m.gc) ? m.gc : '#19e6ff',
          st: num(m.st, 15) | 0
        });
      } else if (m.t === 'dj') {
        out = JSON.stringify({ t: 'dj', id: me.id });
      } else return;
      me.room.players.forEach(o => { if (o !== me) send(o.ws, out); });
    });

    const leave = () => {
      const room = me.room; if (!room) return;
      me.room = null;
      room.players.delete(me.id);
      room.players.forEach(p => send(p.ws, { t: 'leave', id: me.id }));
      if (!room.players.size) this.rooms.delete(room.code);
    };
    ws.addEventListener('close', leave);
    ws.addEventListener('error', leave);
    return new Response(null, { status: 101, webSocket: client });
  }
}

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === '/ws') return env.LOBBY.get(env.LOBBY.idFromName('lobby')).fetch(request);
    return env.ASSETS.fetch(request);
  }
};
