// Headless bot simulation: runs full games with window.__AUTO=true (every
// player is a bot) and checks for script errors and rule violations.
// Then it checks the groundwork for online play: every move goes through act(), which must
// refuse illegal moves without changing anything; view(i) must hide rivals' cards, tickets
// and the deck; and a game must replay exactly from its seed.
// Last, Expert: full games with a short look-ahead, and a check that it never peeks (moving the
// hidden cards and tickets around must not change its choice).
// Usage: node test/sim.js [gamesPerPlayerCount] [maps]   (default 100, all maps; maps are
// comma-separated, so several can run at the same time)
const fs = require('fs'), path = require('path'), vm = require('vm');
const N = +process.argv[2] || 100;
const MAPS = process.argv[3] ? process.argv[3].split(',') : ['c1910', 'classic', 'full', 'balkans', 'aegean', 'attica'];
const EX = { rounds: [2, 2] }; // a short look-ahead keeps the Expert games quick
// Node < 12 lacks Object.fromEntries (all current browsers have it).
const POLYFILL = 'if(!Object.fromEntries)Object.fromEntries=e=>{const o={};for(const[k,v]of e)o[k]=v;return o};\n';
// One game file for every screen (the old phone/ and pc/ folders only redirect).
const editions = ['.'];
const PTS = { 1: 1, 2: 2, 3: 4, 4: 7, 5: 10, 6: 15, 7: 18, 8: 21 };
let failures = 0;

function runGame(src, nb, map, level, seed) {
  return new Promise(resolve => {
    const errors = [];
    let finished = false;
    const ctx = {
      window: { __AUTO: true, __NB: nb, __MAP: map, __LV: Array.isArray(level) ? level : Array(nb + 1).fill(level), __SEED: seed, __EX: EX },
      // Bots only ever wait 0 ms in AUTO mode, so run callbacks immediately
      // instead of waiting for the ~15 ms Windows timer tick.
      document: {}, setTimeout: f => setImmediate(f), clearTimeout: () => {},
      console: { log: () => { finished = true; }, error: m => errors.push(String(m)), warn: () => {} },
    };
    vm.createContext(ctx);
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', e => errors.push(String(e && e.stack || e)));
    try { vm.runInContext(POLYFILL + src +'\n;this.__G=()=>G;', ctx); } catch (e) { errors.push(String(e.stack || e)); }
    const t0 = Date.now();
    (function wait() {
      const G = ctx.__G && ctx.__G();
      if (errors.length || (G && G.over) || Date.now() - t0 > (Array.isArray(level) ? 90000 : 20000)) // Expert games are slow on a busy machine
        return resolve({ G, errors, finished });
      setImmediate(wait);
    })();
  });
}

function check(G, nb) {
  const bad = [];
  const n = nb + 1, startTrains = G.startTrains;
  if (!G.over) bad.push('game did not finish');
  let cards = G.deck.length + G.disc.length + G.face.length;
  G.players.forEach((p, i) => {
    const own = G.routes.filter(r => r.owner === i);
    const used = own.reduce((s, r) => s + r.len, 0);
    if (p.trains < 0) bad.push(`${p.name} has ${p.trains} trains`);
    if (p.trains !== startTrains - used) bad.push(`${p.name} trains ${p.trains} != ${startTrains}-${used}`);
    const pts = own.reduce((s, r) => s + PTS[r.len], 0);
    if (p.score !== pts) bad.push(`${p.name} route score ${p.score} != ${pts}`);
    if (p.stations.length > 3) bad.push(`${p.name} has ${p.stations.length} stations`);
    for (const k in p.hand) { if (p.hand[k] < 0) bad.push(`${p.name} has ${p.hand[k]} ${k}`); cards += p.hand[k]; }
    if (p.tickets.length < 2) bad.push(`${p.name} kept only ${p.tickets.length} tickets`);
  });
  if (cards !== 110) bad.push(`card count ${cards} != 110`);
  const st = G.players.flatMap(p => p.stations);
  if (new Set(st).size !== st.length) bad.push('two stations in one city');
  if (G.face.length > 5) bad.push('more than 5 face-up cards');
  // tickets: returned long tickets leave the game; no ticket is both in the deck and in a hand
  if (G.tdeck.some(t => t.long)) bad.push('a long ticket went back into the deck');
  const keyT = t => [t.a, t.b].sort().join('|'), held = G.players.flatMap(p => p.tickets.map(keyT));
  if (new Set(held).size !== held.length) bad.push('the same ticket is held twice');
  if (G.tdeck.some(t => held.includes(keyT(t)))) bad.push('a held ticket is also in the deck');
  // double routes: with 2-3 players only one track may be owned; nobody may own both
  for (const r of G.routes) if (r.pair > r.id) {
    const o = G.routes[r.pair];
    if (r.owner >= 0 && o.owner >= 0 && (n <= 3 || r.owner === o.owner)) bad.push(`double route ${r.a}-${r.b} owned by ${r.owner} and ${o.owner}`);
  }
  return bad;
}

// ---- Online groundwork checks
// A small seeded random generator for the test's own choices, so a failure can be replayed.
function prng(a) { return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ a >>> 15, a | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
// The game in a sandbox where nothing runs by itself: timers are only queued (the bots' first
// turn is never started), so the test plays every seat through act() itself.
function sandbox(src, nb, map, seed) {
  const errors = [];
  const ctx = {
    window: { __AUTO: true, __NB: nb, __MAP: map, __SEED: seed, __EX: EX }, document: {},
    setTimeout: () => 0, clearTimeout: () => {},
    console: { log: () => {}, error: m => errors.push(String(m)), warn: () => {} },
  };
  vm.createContext(ctx);
  vm.runInContext(POLYFILL + src + '\n;this.__X={get G(){return G},CC,free};', ctx);
  ctx.__X.G.players.forEach(p => { p.isBot = false; });
  return { ctx, errors };
}
const handSum = p => Object.values(p.hand).reduce((a, b) => a + b, 0);
// What player pi is sent must hide everything that is not theirs.
function viewLeaks(ctx, G, pi) {
  const bad = [], v = ctx.view(pi);
  if ('seed' in v || 'rng' in v) bad.push('view shows the seed');
  if (typeof v.deck !== 'number' || typeof v.tdeck !== 'number' || typeof v.disc !== 'number') bad.push('view shows a deck');
  if (G.offer && G.turn !== pi && typeof v.offer !== 'number') bad.push('view shows a rival’s ticket offer');
  v.players.forEach((q, j) => {
    if (j === pi) {
      if (JSON.stringify(q.hand) !== JSON.stringify(G.players[j].hand)) bad.push('own hand differs in view');
      if (JSON.stringify(q.tickets) !== JSON.stringify(G.players[j].tickets)) bad.push('own tickets differ in view');
      return;
    }
    if (q.hand !== null) bad.push(`view ${pi} shows player ${j}’s hand`);
    if (q.cards !== handSum(G.players[j])) bad.push(`view ${pi}: wrong card count for ${j}`);
    if (!G.over && q.tickets !== null) bad.push(`view ${pi} shows player ${j}’s tickets`);
    if (q.ntix !== G.players[j].tickets.length) bad.push(`view ${pi}: wrong ticket count for ${j}`);
    if (q.start && typeof q.start !== 'number') bad.push(`view ${pi} shows player ${j}’s starting tickets`);
  });
  return bad;
}
// Moves that must always be refused, and must leave the game exactly as it was.
function illegalMoves(ctx, G, rnd) {
  const bad = [], n = G.players.length, t = G.turn, other = (t + 1 + Math.floor(rnd() * (n - 1))) % n;
  const owned = G.routes.find(r => r.owner >= 0);
  const moves = [
    [other, { t: 'deck' }], [other, { t: 'face', i: 0 }], [other, { t: 'tix' }], [other, { t: 'pass' }],
    [other, { t: 'claim', r: Math.floor(rnd() * G.routes.length), c: 'L' }], [other, { t: 'start', keep: [0, 1] }],
    [t, null], [t, { t: 'fly' }], [t, { t: 'face', i: 9 }], [t, { t: 'face', i: '0' }], [t, { t: 'claim', r: -1, c: 'R' }],
    [t, { t: 'claim', r: '1', c: 'R' }], [t, { t: 'station', city: 'Atlantis', c: 'R' }], [t, { t: 'station', city: 'constructor', c: 'L' }],
    [t, { t: 'keep', keep: [] }], [t, { t: 'keep', keep: [0, 0] }], [t, { t: 'start', keep: [0, 1] }], [9, { t: 'deck' }],
  ];
  if (owned) moves.push([t, { t: 'claim', r: owned.id, c: 'L' }]);
  if (!G.tun) moves.push([t, { t: 'tunnel', go: true }]);
  if (!G.offer) moves.push([t, { t: 'keep', keep: [0] }]);
  if (G.draws) moves.push([t, { t: 'tix' }]);
  const before = JSON.stringify(G);
  for (const [pi, m] of moves) {
    const res = ctx.act(pi, m);
    if (res.ok) bad.push(`illegal move accepted: player ${pi} ${JSON.stringify(m)}`);
    if (JSON.stringify(G) !== before) { bad.push(`refused move changed the game: player ${pi} ${JSON.stringify(m)}`); break; }
  }
  return bad;
}
// One game where every seat makes random moves through act() (many of them refused), with
// the secrecy and refusal checks after every accepted move and the usual checks at the end.
function randomGame(src, nb, map, seed) {
  const { ctx, errors } = sandbox(src, nb, map, seed), X = ctx.__X, rnd = prng(seed ^ 0x5bd1e995), bad = [];
  const pickOf = a => a[Math.floor(rnd() * a.length)], cols = [...X.CC, 'L'];
  let G = X.G, steps = 0, misses = 0;
  const cityNames = [...new Set(G.routes.flatMap(r => [r.a, r.b]))];
  while (!G.over && steps < 6000 && !errors.length && bad.length < 3) {
    const pi = G.turn, p = G.players[pi];
    let m;
    if (G.tun) m = { t: 'tunnel', go: rnd() < 0.8 };
    else if (G.offer) { const k = G.offer.map((_, i) => i).filter(() => rnd() < 0.5); m = { t: 'keep', keep: k.length ? k : [0] }; }
    else if (misses > 40) m = { t: 'pass' };
    else {
      const x = rnd();
      if (x < 0.4) { // a claim: usually one it can afford, sometimes any route and colour
        const ok = G.routes.filter(r => X.free(r, pi) && r.len <= p.trains && ctx.payOpts(p, r).length);
        if (ok.length && rnd() < 0.85) { const r = pickOf(ok); m = { t: 'claim', r: r.id, c: pickOf(ctx.payOpts(p, r)) }; }
        else m = { t: 'claim', r: Math.floor(rnd() * G.routes.length), c: pickOf(cols) };
      } else if (x < 0.8) m = rnd() < 0.5 ? { t: 'deck' } : { t: 'face', i: Math.floor(rnd() * 5) };
      else if (x < 0.88) m = { t: 'tix' };
      else if (x < 0.95) m = { t: 'station', city: pickOf(cityNames), c: pickOf(cols) };
      else m = pickOf([{ t: 'keep', keep: [0] }, { t: 'tunnel', go: true }, { t: 'start', keep: [0, 1] }, { t: 'zip' }]);
    }
    const before = JSON.stringify(G), res = ctx.act(pi, m);
    if (!res.ok) { misses++; if (JSON.stringify(G) !== before) bad.push(`refused move changed the game: ${JSON.stringify(m)}`); continue; }
    misses = 0; steps++;
    const cards = G.deck.length + G.disc.length + G.face.length + G.players.reduce((s, q) => s + handSum(q), 0);
    if (cards !== 110) bad.push(`card count ${cards} after ${JSON.stringify(m)}`);
    if (steps % 7 === 0) bad.push(...illegalMoves(ctx, G, rnd));
    if (steps % 5 === 0) for (let i = 0; i < G.players.length; i++) bad.push(...viewLeaks(ctx, G, i));
    if (res.end) { ctx.endTurn(); G = X.G; }
  }
  if (!G.over) bad.push(`random game did not finish (${steps} moves)`);
  return errors.concat(bad, G.over ? check(G, nb) : []);
}

async function groundwork() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const src = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const games = Math.max(2, Math.ceil(N / 10));
  for (const map of MAPS) {
    let ok = 0, bad = 0;
    for (let g = 0; g < games; g++) {
      const nb = 1 + g % 4, seed = 1000 + g * 7919 + map.length;
      const issues = randomGame(src, nb, map, seed);
      // the same seed must replay the same bot game exactly; another seed must not
      const a = await runGame(src, nb, map, g % 3, seed), b = await runGame(src, nb, map, g % 3, seed), c = await runGame(src, nb, map, g % 3, seed + 1);
      if (!a.G || !b.G || JSON.stringify(a.G) !== JSON.stringify(b.G)) issues.push('the same seed gave a different game');
      else if (JSON.stringify(a.G) === JSON.stringify(c.G)) issues.push('another seed gave the same game');
      issues.push(...a.errors);
      if (issues.length) { bad++; failures++; if (bad <= 3) console.log(`  [${map} ${nb + 1}p seed ${seed}] ${issues.slice(0, 4).join('; ')}`); }
      else ok++;
    }
    console.log(`${map.padEnd(8)} moves, secrecy, replay: ${ok}/${games} clean${bad ? `, ${bad} with problems` : ''}`);
  }
}

// Expert must decide only from what it may see. Play some turns, let it choose, then move all the
// hidden cards (rivals' hands, deck) and tickets (rivals' tickets, ticket deck) around, keeping the
// counts, and let it choose again: same choice, and the look-ahead must leave the game untouched.
async function noPeek(src, nb, map, seed) {
  const { ctx, errors } = sandbox(src, nb, map, seed), G = ctx.__X.G, rnd = prng(seed), bad = [];
  const mix = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const turns = Math.floor(rnd() * 14) * (nb + 1) + Math.floor(rnd() * (nb + 1));
  for (let i = 0; i < turns && !G.over; i++) { ctx.playTurnSync(G.turn, null); ctx.simNext(); }
  if (G.over) return errors;
  const pi = G.turn, rivals = G.players.filter((_, i) => i !== pi), rng = G.rng, before = JSON.stringify(G);
  const a = JSON.stringify(await ctx.expertChoice(pi)); G.rng = rng;
  if (JSON.stringify(G) !== before) bad.push('thinking ahead changed the real game');
  const cards = [...G.deck], tix = [...G.tdeck];
  for (const q of rivals) { for (const c in q.hand) for (let i = 0; i < q.hand[c]; i++) cards.push(c); tix.push(...q.tickets); }
  mix(cards); mix(tix);
  for (const q of rivals) { const n = handSum(q); for (const c in q.hand) q.hand[c] = 0; for (let i = 0; i < n; i++) q.hand[cards.pop()]++; q.tickets = tix.splice(0, q.tickets.length); }
  G.deck = cards; G.tdeck = tix;
  if (JSON.stringify(G) === before) bad.push('the scramble changed nothing');
  const b = JSON.stringify(await ctx.expertChoice(pi));
  if (a !== b) bad.push(`Expert’s choice depends on hidden cards: ${a} / ${b}`);
  return errors.concat(bad);
}
async function expert() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  const peeks = Math.max(4, Math.ceil(N / 5));
  for (const map of MAPS) {
    let bad = 0;
    const tell = (what, issues) => { if (issues.length) { bad++; failures++; if (bad <= 3) console.log(`  [${map} expert ${what}] ${issues.slice(0, 4).join('; ')}`); } };
    for (const nb of [1, 2, 4]) { const { G, errors } = await runGame(src, nb, map, [3, 2, 1, 0, 2].slice(0, nb + 1), 77 + nb); tell(`${nb + 1}p`, errors.concat(G ? check(G, nb) : ['no game state'])); }
    for (let g = 0; g < peeks; g++) tell(`no-peek ${g}`, await noPeek(src, 1 + g % 4, map, 500 + g * 31));
    console.log(`${map.padEnd(8)} expert: 3 games, ${peeks} no-peek checks${bad ? `, ${bad} with problems` : ' clean'}`);
  }
}

module.exports = { check }; // also used by net.js
if (require.main === module) (async () => {
  for (const ed of editions) for (const map of MAPS) {
    const html = fs.readFileSync(path.join(__dirname, '..', ed, 'index.html'), 'utf8');
    const src = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    for (const nb of [1, 2, 3, 4]) {
      let ok = 0, bad = 0, turnsLog = 0;
      for (let g = 0; g < N; g++) {
        const { G, errors } = await runGame(src, nb, map, g % 3); // easy, normal and hard bots in turn
        const issues = errors.concat(G ? check(G, nb) : ['no game state']);
        if (issues.length) { bad++; failures++; if (bad <= 3) console.log(`  [${map} ${nb + 1}p game ${g}] ${issues.join('; ')}`); }
        else { ok++; turnsLog += G.log.length; }
      }
      console.log(`${map.padEnd(8)} ${nb + 1} players: ${ok}/${N} games clean${bad ? `, ${bad} with problems` : ''}`);
    }
  }
  await groundwork();
  await expert();
  console.log(failures ? `FAILED: ${failures} game(s) with problems` : 'ALL CLEAN');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.log('FAILED: the test itself crashed\n' + (e && e.stack || e)); process.exit(1); });
