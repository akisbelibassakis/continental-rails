// Online play without the internet: the server's room (server/src/room.js) with simulated
// players on a fake network. They choose their moves only from what the server sent them.
// Usage: node test/net.js [gamesPerMap]   (default 3)
// Checks: no message ever holds a rival's cards, tickets or the deck; illegal and out-of-turn
// moves are refused; dropping out, coming back, leaving, silent players and a server restart
// all let the game finish; everyone ends with the same board; and the lobby's rules.
const path = require('path'), { execFileSync } = require('child_process'), { pathToFileURL } = require('url');
const { check } = require('./sim.js');
const N = +process.argv[2] || 3, SRV = path.join(__dirname, '..', 'server');
const pick = a => a[Math.floor(Math.random() * a.length)], tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const handSum = h => Object.values(h).reduce((a, b) => a + b, 0);
let failures = 0;
const fail = m => { failures++; if (failures < 15) console.log('  PROBLEM: ' + m); };
const expect = (ok, m) => { if (!ok) fail(m); };

// A message to seat i may hold only that seat's cards and tickets.
function leaks(core, i, msg) {
  if (/"(seed|rng)"/.test(msg)) fail('a message holds the seed');
  const o = JSON.parse(msg);
  if (o.t === 'room' && /token/.test(msg)) fail('the lobby shows a secret token');
  if (o.t !== 'state') return;
  const v = o.v;
  for (const d of ['deck', 'disc', 'tdeck']) if (typeof v[d] !== 'number') fail(`a view shows ${d}`);
  if (v.offer && v.turn !== i && typeof v.offer !== 'number') fail('a view shows a rival’s ticket offer');
  v.players.forEach((q, j) => {
    if (j === i) return;
    if (q.hand !== null || (q.start && typeof q.start !== 'number') || (!v.over && q.tickets !== null)) fail(`seat ${i} was sent seat ${j}’s cards or tickets`);
  });
}

class Player {
  constructor(name) { this.name = name; this.seat = -1; this.token = null; this.v = null; this.errs = []; this.on = false; this.silent = false; this.n = 0; this.refused = 0; }
  // the fake network delivers text, in order, a moment later
  connect(core, extra = {}, v = 1) {
    this.core = core;
    const conn = this.conn = {
      send: o => { const s = JSON.stringify(o); setImmediate(() => { if (this.conn === conn) { if (this.seat >= 0) leaks(core, this.seat, s); this.got(JSON.parse(s)); } }); },
      close: () => { setImmediate(() => { if (this.conn === conn) this.on = false; }); },
    };
    this.on = true;
    this.say({ t: 'hello', v, name: this.name, ...(this.token ? { token: this.token } : {}), ...extra });
  }
  say(m) { const c = this.conn, s = JSON.stringify(m); setImmediate(() => { if (this.core.room || m.t === 'hello') this.core.message(c, JSON.parse(s), 'TEST2'); }); }
  drop() { const c = this.conn; this.on = false; this.conn = null; this.core.gone(c); }
  got(o) {
    if (o.t === 'welcome') { this.seat = o.seat; this.token = o.token; }
    else if (o.t === 'room') this.room = o.room;
    else if (o.t === 'err') this.errs.push(o.code);
    else if (o.t === 'react') (this.reacts = this.reacts || []).push([o.i, o.e]);
    else if (o.t === 'res') { if (!o.res.ok) this.refused++; this.wait = false; if (this.v) this.think(); }
    else if (o.t === 'state') { this.v = o.v; this.pilot = o.anim.pilot; this.think(); }
  }
  move(m) { this.wait = true; this.say({ t: 'move', id: ++this.n, m }); }
  think() {
    const v = this.v, me = v.players[this.seat], c = Object.keys(me.hand);
    if (v.over || !this.on || this.silent || this.wait || me.isBot || this.pilot === this.seat) return;
    if (me.start) return this.move({ t: 'start', keep: [0, 1] });
    if (v.players.some(p => p.start)) return;
    if (v.turn !== this.seat) { if (Math.random() < 0.05) this.move({ t: 'deck' }); return; } // out of turn: must be refused
    if (v.tun) return this.move({ t: 'tunnel', go: true });
    if (v.offer) return this.move({ t: 'keep', keep: [0] });
    if (!v.draws) {
      const can = [];
      for (const r of v.routes) if (r.owner < 0 && !r.closed && !(r.pair >= 0 && v.routes[r.pair].owner === this.seat) && r.len <= me.trains)
        for (const k of c) if (k !== 'L' && (r.c === 'X' || r.c === k) && me.hand[k] && me.hand.L >= r.f && me.hand[k] + me.hand.L >= r.len) can.push({ t: 'claim', r: r.id, c: k });
      if (can.length && Math.random() < 0.8) return this.move(pick(can));
      if (v.tdeck && Math.random() < 0.05) return this.move({ t: 'tix' });
      if (Math.random() < 0.03) return this.move({ t: 'claim', r: 0, c: 'L' }); // mostly refused
    }
    const f = v.face.findIndex(x => x !== 'L');
    if (v.deck + v.disc > 0 && (Math.random() < 0.6 || f < 0)) this.move({ t: 'deck' });
    else if (f >= 0) this.move({ t: 'face', i: f });
    else if (!v.draws && v.face.length) this.move({ t: 'face', i: 0 });
    else this.move({ t: 'pass' });
  }
}

(async () => {
  execFileSync(process.execPath, [path.join(SRV, 'build.js')], { stdio: 'ignore' });
  const { RoomCore } = await import(pathToFileURL(path.join(SRV, 'src', 'room.js')));
  const { createEngine } = await import(pathToFileURL(path.join(SRV, 'build', 'engine.js')));
  const wait = { online: 60, away: 8 };
  const make = o => new RoomCore({ createEngine, speed: 0, wait, ...o });
  const settle = () => tick(40);

  // ---- the lobby
  {
    const core = make(), a = new Player('Maria <b>'), b = new Player('maria b'), x = [0, 1, 2, 3].map(i => new Player('P' + i));
    x[0].connect(core); await settle(); expect(x[0].errs[0] === 'nope', 'joined a room that does not exist');
    a.connect(core, { create: { map: 'constructor', level: 1 } }); await settle(); expect(a.errs[0] === 'nope', 'made a room on an unknown map');
    a.connect(core, { create: { map: 'c1910', level: 1 } }, 0); await settle(); expect(a.errs[1] === 'old', 'an old version got in');
    a.connect(core, { create: { map: 'c1910', level: 1 } }); await settle(); expect(a.seat === 0 && a.room.seats[0].name === 'Maria b', 'host name not cleaned: ' + JSON.stringify(a.room));
    x[1].connect(core, { create: { map: 'c1910', level: 1 } }); await settle(); expect(x[1].errs[0] === 'taken', 'took over an existing room');
    b.connect(core); await settle(); expect(b.seat === 1 && b.room.seats[1].name === 'maria b 2', 'two players share a name');
    b.say({ t: 'start' }); b.say({ t: 'addBot' }); await settle(); expect(!core.room.started && core.room.seats.length === 2, 'a guest ran the lobby');
    for (let i = 0; i < 6; i++) a.say({ t: 'addBot' }); await settle(); expect(core.room.seats.length === 5, 'more than 5 seats');
    x[2].connect(core); await settle(); expect(x[2].errs[0] === 'full', 'joined a full room');
    a.say({ t: 'remove', i: 1 }); await settle(); expect(b.errs[0] === 'removed' && core.room.seats.length === 4, 'remove did not work');
    x[3].connect(core); await settle(); a.say({ t: 'leave' }); await settle();
    expect(core.room.host === x[3].seat && core.room.seats[x[3].seat].name === 'P3', 'the host’s place was not passed on');
    // colours: one each; a person's can't be taken, a computer player's is swapped; only the host picks the map
    const cols = () => core.room.seats.map(s => s.color), distinct = () => new Set(cols()).size === cols().length;
    const h3 = x[3].seat, c0 = core.room.seats[h3].color, guest = new Player('Guest'); guest.connect(core, { color: c0 }); await settle();
    if (guest.seat < 0) { x[3].say({ t: 'remove', i: core.room.seats.findIndex(s => s.bot) }); await settle(); guest.connect(core, { color: c0 }); await settle(); }
    expect(guest.seat >= 0 && distinct(), 'two seats share a colour: ' + cols());
    guest.say({ t: 'color', c: c0 }); await settle(); expect(core.room.seats[x[3].seat].color === c0 && distinct(), 'took a person’s colour');
    const bot = core.room.seats.find(s => s.bot), bc = bot.color; guest.say({ t: 'color', c: bc }); await settle(); expect(core.room.seats[guest.seat].color === bc && distinct(), 'could not swap colours with a computer player');
    for (const c of [9, -1, 'x', null, 1.5]) guest.say({ t: 'color', c }); await settle(); expect(distinct() && core.room.seats[guest.seat].color === bc, 'a strange colour got in');
    guest.say({ t: 'setup', map: 'aegean', level: 0 }); await settle(); expect(core.room.map === 'c1910', 'a guest changed the map');
    x[3].say({ t: 'setup', map: 'aegean', level: 0 }); await settle(); expect(core.room.map === 'aegean' && guest.room.map === 'aegean' && core.room.level === 0, 'the host could not change the map');
    x[3].say({ t: 'setup', map: '__proto__', level: 7 }); await settle(); expect(core.room.map === 'aegean' && core.room.level === 1, 'an unknown map got in');
    guest.say({ t: 'leave' }); await settle();
    x[3].say({ t: 'start' }); await settle(); expect(core.room.started, 'the new host could not start');
    expect(core.eng.G.map === 'aegean' && core.eng.G.players.every((p, i) => p.color === core.eng.PCOL[core.room.seats[i].color]), 'the game does not use the chosen map and colours');
    x[3].say({ t: 'again' }); await settle(); expect(core.room.started, 'a running game was thrown away by “again”');
    x[3].reacts = []; for (const e of [2, 3, 99, 'x', null]) x[3].say({ t: 'react', e }); await settle(); expect(JSON.stringify(x[3].reacts) === JSON.stringify([[x[3].seat, 2]]), 'reactions: ' + JSON.stringify(x[3].reacts));
    const late = new Player('Late'); late.connect(core); await settle(); expect(late.errs[0] === 'started', 'joined after the start');
    const thief = new Player('Thief'); thief.token = 'guess'; thief.connect(core); await settle(); expect(thief.errs[0] === 'started', 'a wrong token got a seat');
    let forgot = 0; core.forget = () => forgot++; x[3].say({ t: 'leave' }); await settle(); expect(forgot === 1 && !core.room, 'an empty room was kept');
    console.log(failures ? 'lobby: problems' : 'lobby: clean');
  }

  // ---- whole games
  const maps = Object.keys(createEngine({ speed: 0 }).MAP_SRC);
  for (const map of maps) {
    let ok = 0;
    for (let g = 0; g < N; g++) {
      const was = failures; let saved = null, core = make({ save: s => { saved = JSON.stringify(s); } });
      const humans = [new Player('Eleni'), new Player('Nikos'), new Player('Σοφία')].slice(0, 2 + g % 2), bots = 1 + g % 2;
      humans[0].connect(core, { create: { map, level: g % 3 } }); await settle();
      for (const h of humans.slice(1)) { h.connect(core); await settle(); }
      for (let i = 0; i < bots; i++) humans[0].say({ t: 'addBot' });
      humans[0].say({ t: 'start' }); await settle();
      const quit = humans[1], t0 = Date.now(); let step = 0, restarted = false, left = 0;
      while (!core.eng.G.over && Date.now() - t0 < 40000) {
        await tick(3); step++;
        const h = pick(humans);
        if (step % 9 === 0 && h.on) { h.drop(); h.wait = false; }                       // lost signal…
        for (const q of humans) if (!q.on && !q.gone && Math.random() < 0.3) q.connect(core); // …and back
        if (step % 25 === 0) humans.forEach(q => { q.silent = !q.silent && q === h; });  // someone stops playing
        if (step === 12) { quit.gone = true; if (quit.on) { quit.say({ t: 'leave' }); quit.on = false; } }
        if (step === 40) { quit.gone = false; left++; }
        if (step === 60 && !restarted) {                                                 // the server restarts
          restarted = true; const s = JSON.parse(saved), old = core; old.eng.G = null; old.shut();
          core = make({ save: x => { saved = JSON.stringify(x); } }); core.restore(s);
          humans.forEach(q => { q.on = false; q.conn = null; q.wait = false; });
        }
        if (humans.every(q => !q.on)) humans[0].connect(core);
      }
      const G = core.eng.G;
      if (!G.over) { fail(`${map} game ${g} did not finish (turn ${G.turn}, n ${G.n}, armed ${core.armed}, pilot ${core.pilot})`); core.shut(); continue; }
      for (const h of humans) { h.gone = false; h.silent = false; if (!h.on) h.connect(core); }
      await tick(20);
      check(G, G.players.length - 1).forEach(m => fail(`${map} game ${g}: ${m}`));
      for (const h of humans) {
        expect(h.v.over && h.v.players.every(p => p.tickets), 'the end does not show everyone’s tickets');
        expect(JSON.stringify(h.v.routes) === JSON.stringify(G.routes), 'a player ended with a different board');
        expect(h.v.players[h.seat].name === h.name && handSum(h.v.players[h.seat].hand) === handSum(G.players[h.seat].hand), 'a player ended in the wrong seat');
      }
      // the same people play again: one asks first, one has gone, the rest are still on their results
      const [h0, h1] = humans, last = humans[humans.length - 1], names = humans.map(h => h.name);
      if (humans.length > 2) h1.say({ t: 'leave' }); await tick(10);
      last.say({ t: 'again' }); await tick(10);
      expect(!core.room.started && core.room.host === h0.seat && last.room.seats[h0.seat].res && !last.room.seats[last.seat].res, 'play again did not open the lobby');
      expect(core.room.seats.some(s => s.name === names[1]) === (humans.length < 3), 'someone who left is still in the lobby');
      h0.say({ t: 'again' }); h0.say({ t: 'setup', map, level: 1 }); await tick(10);
      last.v = h0.v = null; for (const h of humans) h.silent = true;
      h0.say({ t: 'start' }); for (let k = 0; k < 100 && !(h0.v && last.v); k++) await tick(5);
      for (const h of [h0, last]) expect(h.v && !h.v.over && h.v.n === 0 && h.v.players[h.seat].name === h.name && h.v.players[h.seat].start, 'the second game did not start for everyone');
      core.shut();
      if (failures === was) ok++;
    }
    console.log(`${map.padEnd(8)} online games: ${ok}/${N} clean`);
  }
  console.log(failures ? `FAILED: ${failures} problem(s)` : 'ALL CLEAN');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.log('FAILED: the test itself crashed\n' + (e && e.stack || e)); process.exit(1); });
