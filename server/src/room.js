// One online game room: the lobby, then the referee of the game. It knows nothing about
// Cloudflare (worker.js connects it), so test/net.js can run it in plain Node.
//
// Player → server                          Server → player
//  hello {v, name, color?, token?, create?} welcome {seat, token, code}
//  addBot / remove {i} / start  (host)      room {room}        the lobby, and who is online
//  setup {map, level}  (host, lobby)
//  color {c}  (lobby)
//  again  (finished game)                   room {room}        the same people, back in the lobby
//  react {e}                                react {i, e}       an emoji from seat i
//  move {id, m}                             res {id, res}      the answer to a move
//  leave                                    state {v, anim}    what this player may see: view(seat)
//  ping                                     err {code, msg} / pong
// Moves are the game's own act() moves. Only view(seat) is ever sent, never the game itself.
export const MAX_SEATS = 5, REACTIONS = 6, REACT_GAP = 600; // ms between one player's reactions
export const WAIT = { online: 120000, away: 20000, warn: 60000 };

const cleanName = n => String(n == null ? '' : n).replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 14);

// Expert plays as Hard: its look-ahead needs a running clock, which Workers don't have
const botLevel = l => ([0, 1, 2, 3].includes(l) ? Math.min(2, l) : 1);

export class RoomCore {
  // save(state) stores the room; forget() deletes it; timers can be replaced by the tests
  constructor({ createEngine, save = () => {}, forget = () => {}, speed = 1, wait = WAIT }) {
    Object.assign(this, { createEngine, save, forget, speed, wait });
    this.room = null;   // {code, map, level, host, started,
                        //  seats: [{name, bot, color, token, left, res: still looking at the last results}]}
    this.eng = null;    // the rules, once the game has started
    this.conns = [];    // conns[seat]: that player's connection, or undefined
    this.pilot = -1;    // seat being played by the autopilot right now
    this.timer = null; this.armed = ''; this.queued = false;
    this.reacted = new Map(); // token → time of that player's last reaction
  }

  // ---- saving and coming back after the server restarted
  store() { if (this.room) this.save({ room: this.room, game: this.eng && this.eng.G }); }
  restore({ room, game }) {
    this.room = room;
    room.seats.forEach((s, i) => { if (s.color == null) s.color = i; }); // rooms from before colours
    if (!game) return;
    this.startEngine();
    this.eng.resetUI();
    this.eng.G = game;
    this.eng.buildAdj();
  }
  startEngine() {
    this.eng = this.createEngine({ onChange: () => this.changed(), speed: this.speed });
    this.eng.level = this.room.level;
    this.eng.useMap(this.room.map);
  }
  shut() {
    clearTimeout(this.timer); this.armed = 'shut';
    for (const c of this.conns) if (c) c.close();
    this.conns = []; this.room = null; this.eng = null;
  }

  // ---- messages
  message(conn, m, code) {
    if (!m || typeof m !== 'object') return conn.close();
    if (m.t === 'ping') return conn.send({ t: 'pong' });
    if (m.t === 'hello') return this.hello(conn, m, code);
    const seat = this.conns.indexOf(conn);
    if (seat < 0 || !this.room) return conn.send({ t: 'err', code: 'nope', msg: 'You are not in this room.' });
    if (m.t === 'move') return this.move(conn, seat, m);
    if (m.t === 'leave') return this.leave(conn, seat);
    if (m.t === 'react') return this.react(seat, m.e);
    if (m.t === 'again') return this.again(seat);
    if (this.room.started) return;
    if (m.t === 'color') { this.color(seat, m.c); return this.lobby(); }
    if (seat !== this.room.host) return;
    const seats = this.room.seats;
    if (m.t === 'addBot' && seats.length < MAX_SEATS) {
      const used = seats.map(s => s.name), names = this.botNames();
      seats.push({ name: names.find(n => !used.includes(n)) || 'Bot ' + seats.length, bot: true, color: this.freeColor() });
    } else if (m.t === 'remove' && Number.isInteger(m.i) && seats[m.i] && m.i !== seat) {
      const c = this.conns[m.i];
      if (c) { c.send({ t: 'err', code: 'removed', msg: 'The host removed you from the room.' }); c.close(); }
      this.dropSeat(m.i);
    } else if (m.t === 'setup') {
      if (this.knownMap(m.map)) this.room.map = m.map;
      this.room.level = botLevel(m.level);
    } else if (m.t === 'start' && seats.length >= 2) return this.start();
    this.lobby();
  }
  knownMap(k) { this.maps = this.maps || Object.keys(this.createEngine({ speed: 0 }).MAP_SRC); return this.maps.includes(k); }
  // Colours are numbers 0-4 (PCOL in the game), one per seat.
  freeColor(want) {
    const free = [0, 1, 2, 3, 4].filter(c => !this.room.seats.some(s => s.color === c));
    return free.includes(want) ? want : free[0];
  }
  // Take a free colour, or swap with a computer player; never a person's.
  color(seat, c) {
    if (!Number.isInteger(c) || c < 0 || c >= MAX_SEATS) return;
    const s = this.room.seats[seat], other = this.room.seats.find(x => x.color === c);
    if (other && !other.bot) return;
    if (other) other.color = s.color;
    s.color = c;
  }
  react(seat, e) {
    const s = this.room.seats[seat], now = Date.now();
    if (!this.room.started || !Number.isInteger(e) || e < 0 || e >= REACTIONS || now - (this.reacted.get(s.token) || 0) < REACT_GAP) return;
    this.reacted.set(s.token, now);
    for (const c of this.conns) if (c) c.send({ t: 'react', i: seat, e });
  }
  // After a finished game: back to the lobby with the same people. The first to ask opens it;
  // the others stay on their results (res) until they ask too, or the host starts.
  again(seat) {
    const r = this.room;
    if (r.started) {
      if (!this.eng || !this.eng.G.over) return;
      clearTimeout(this.timer); this.armed = '';
      this.eng = null; r.started = false;
      r.seats.forEach((s, i) => { s.res = !s.bot && i !== seat; });
      if (r.seats[r.host].left || !this.conns[r.host]) r.host = seat;
      for (let i = r.seats.length - 1; i >= 0; i--) if (r.seats[i].left) this.dropSeat(i);
    } else r.seats[seat].res = false;
    this.lobby();
  }
  botNames() { return ['Ada', 'Brunel', 'Cugnot', 'Diesel']; }

  hello(conn, m, code) {
    const no = (c, msg) => { conn.send({ t: 'err', code: c, msg }); conn.close(); };
    if (this.conns.includes(conn)) return;
    if (m.v !== 1) return no('old', 'This page is out of date. Please reload it.');
    if (!this.room) {
      const c = m.create;
      if (!c || typeof c !== 'object') return no('nope', 'There is no room with that code.');
      if (!this.knownMap(c.map)) return no('nope', 'Unknown map.');
      this.room = { code, map: c.map, level: botLevel(c.level),
        host: 0, started: false, seats: [] };
    } else if (m.create) return no('taken', 'That code is in use.');
    const seats = this.room.seats;
    let i = typeof m.token === 'string' && m.token ? seats.findIndex(s => s.token === m.token) : -1;
    if (i < 0) {
      if (this.room.started) return no('started', 'This game has already started.');
      if (seats.length >= MAX_SEATS) return no('full', 'This room is full.');
      let name = cleanName(m.name) || 'Player ' + (seats.length + 1);
      const base = name;
      for (let k = 2; seats.some(s => s.name.toLowerCase() === name.toLowerCase()); k++) name = base + ' ' + k;
      i = seats.push({ name, bot: false, color: this.freeColor(m.color), token: crypto.randomUUID() }) - 1;
    } else if (this.conns[i]) {
      const old = this.conns[i];
      this.conns[i] = undefined;
      old.send({ t: 'err', code: 'moved', msg: 'You opened this game somewhere else.' });
      old.close();
    }
    this.conns[i] = conn;
    seats[i].left = false; // flush() gives them their player back
    conn.send({ t: 'welcome', seat: i, token: seats[i].token, code: this.room.code });
    this.lobby();
    if (this.eng) {
      this.changed();
      // after a server restart nothing is moving yet: let a computer player go on with its turn
      const G = this.eng.G;
      if (this.armed === '' && !G.over && G.players[G.turn].isBot && this.pilot < 0) this.autopilot(G.turn);
    }
  }

  // A connection closed: the seat stays theirs; the autopilot steps in if their turn comes.
  gone(conn) {
    const i = this.conns.indexOf(conn);
    if (i < 0) return;
    this.conns[i] = undefined;
    if (this.room) { this.lobby(); if (this.eng) this.arm(); }
  }

  // Leaving on purpose: out of the lobby, or a computer player takes over (until they come back).
  leave(conn, seat) {
    this.conns[seat] = undefined;
    conn.close();
    const s = this.room.seats[seat];
    if (!this.room.started) this.dropSeat(seat);
    else s.left = true;
    if (!this.room.seats.some(x => !x.bot && !x.left)) { this.shut(); return this.forget(); }
    this.lobby();
    if (this.eng && !this.eng.G.over) {
      const G = this.eng.G, p = G.players[seat];
      p.isBot = true;
      if (p.start) this.keepStart(seat);
      if (G.turn === seat && this.pilot < 0) this.autopilot(seat);
      else this.kick();
      this.changed();
    }
  }
  dropSeat(i) {
    this.room.seats.splice(i, 1);
    this.conns.splice(i, 1);
    if (this.room.host === i) this.room.host = Math.max(0, this.room.seats.findIndex(s => !s.bot));
    else if (this.room.host > i) this.room.host--;
    this.conns.forEach((c, k) => { if (c) c.send({ t: 'welcome', seat: k, token: this.room.seats[k].token, code: this.room.code }); });
  }

  // Everyone's list of seats (without the secret tokens).
  lobby() {
    const r = this.room;
    if (!r) return;
    const room = { code: r.code, map: r.map, level: r.level, host: r.host, started: r.started,
      seats: r.seats.map((s, i) => ({ name: s.name, bot: s.bot, color: s.color, res: !!s.res, left: !!s.left, on: s.bot || !!this.conns[i] })) };
    for (const c of this.conns) if (c) c.send({ t: 'room', room });
    this.store();
  }

  // ---- the game
  start() {
    this.room.started = true;
    for (const s of this.room.seats) s.res = false;
    this.startEngine();
    this.eng.newGame(0, this.room.seats);
    this.eng.G.map = this.room.map;
    this.lobby();
    this.changed();
  }
  move(conn, seat, m) {
    const reply = res => conn.send({ t: 'res', id: m.id, res });
    if (!this.eng) return reply({ ok: false, err: 'The game has not started.' });
    if (this.pilot === seat) return reply({ ok: false, err: 'The autopilot is finishing this turn.' });
    const mv = m.m && typeof m.m === 'object' ? m.m : null;
    const res = this.eng.act(seat, mv);
    if (!res.ok) return reply(res);
    if (res.end) this.eng.endTurn();
    if (mv.t === 'start') this.kick();
    this.armed = '-'; // they are there: start their waiting time again
    this.flush();     // the new board first, then the answer
    reply(res);
  }
  // Something changed: send every player their own view, once per burst of changes.
  changed() {
    if (this.queued || !this.eng) return;
    this.queued = true;
    Promise.resolve().then(() => { if (this.queued) this.flush(); });
  }
  flush() {
    this.queued = false;
    if (!this.eng || !this.eng.G) return;
    const { say, pick, sel, hl } = this.eng.UI, G = this.eng.G;
    // someone who left and came back plays again, once the computer has finished their turn
    this.room.seats.forEach((s, i) => { if (!s.bot && !s.left && G.turn !== i) G.players[i].isBot = false; });
    const anim = { say, pick, sel, hl, pilot: this.pilot };
    this.conns.forEach((c, i) => { if (c) c.send({ t: 'state', v: this.eng.view(i), anim }); });
    this.arm();
    this.store();
  }

  // ---- waiting for players: whoever takes too long is played by the autopilot for that turn.
  // The game waits as long as nobody at all is connected.
  arm() {
    const G = this.eng && this.eng.G;
    if (!G || G.over || !this.conns.some(Boolean)) { clearTimeout(this.timer); this.armed = '-'; return; }
    const starting = G.players.map((p, i) => i).filter(i => G.players[i].start && !G.players[i].isBot);
    const seat = starting.length ? -1 : G.turn;
    if (seat >= 0 && G.players[seat].isBot) { clearTimeout(this.timer); this.armed = 'bot'; return; }
    const on = starting.length ? starting.some(i => this.conns[i]) : !!this.conns[seat];
    const key = `${G.n}:${seat}:${starting}:${on}`;
    if (key === this.armed) return;
    clearTimeout(this.timer);
    this.armed = key;
    this.timer = setTimeout(() => {
      if (!this.eng || this.eng.G !== G || G.over) return;
      if (starting.length) { starting.forEach(i => { if (G.players[i].start) this.keepStart(i); }); this.kick(); this.changed(); }
      else if (G.turn === seat && this.pilot < 0) this.autopilot(seat);
    }, on ? this.wait.online : this.wait.away);
  }
  keepStart(i) { const e = this.eng; e.act(i, { t: 'start', keep: e.botKeep(i, e.G.players[i].start, 2) }); }
  // The last starting tickets were chosen and the first player left meanwhile: play for them.
  kick() {
    const G = this.eng.G;
    if (G.n === 0 && this.pilot < 0 && !G.players.some(p => p.start) && G.players[0].isBot) this.autopilot(0);
  }
  // Finish seat i's turn for them, from wherever it stands.
  async autopilot(i) {
    const e = this.eng, G = e.G, end = m => { const r = e.act(i, m); if (r.ok && r.end) e.endTurn(); return r.ok; };
    this.pilot = i;
    try {
      if (G.players.some(p => p.start)) return;
      if (G.tun) end({ t: 'tunnel', go: G.tun.extra === 0 });
      else if (G.offer) end({ t: 'keep', keep: e.botKeep(i, G.offer, 1) });
      else if (G.draws) { if (!end({ t: 'deck' })) end({ t: 'pass' }); }
      else await e.botTurn(i);
    } finally { this.pilot = -1; this.changed(); }
  }
}
