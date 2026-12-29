// Bot strength check: computer players at different levels play each other with no rendering.
// Usage: node test/levels.js [games per map] [maps] [expert]   (default 60, all maps)
// With 'expert' it plays Expert against Hard and against Normal instead (slow: about 5 s a game).
// Prints, per map: hard vs normal (2 players, seats alternate), one hard among two normals
// (an equal bot would win 1/3), and easy vs normal.
const fs = require('fs'), path = require('path'), vm = require('vm');
const N = +process.argv[2] || 60;
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const src = 'if(!Object.fromEntries)Object.fromEntries=e=>{const o={};for(const[k,v]of e)o[k]=v;return o};\n' + html.match(/<script>([\s\S]*?)<\/script>/)[1];
const names = ['You', 'Ada', 'Brunel', 'Cugnot', 'Diesel'];
const play = (map, lv) => new Promise(done => {
  let res = null;
  const ctx = { window: { __AUTO: true, __NB: lv.length - 1, __MAP: map, __LV: lv }, document: {}, setTimeout: f => setImmediate(f), clearTimeout() {},
    console: { log: m => { try { res = JSON.parse(m); } catch (e) {} }, error() {}, warn() {} } };
  vm.createContext(ctx); vm.runInContext(src + ';this.__G=()=>G;', ctx);
  (function wait() { const G = ctx.__G(); if (G && G.over) return done(res); setImmediate(wait); })();
});
const MAPS = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3].split(',') : ['c1910', 'classic', 'full', 'balkans', 'aegean', 'attica'];
(async () => {
  if (process.argv[4] === 'expert') {
    for (const map of MAPS) { const w = { 2: 0, 1: 0 };
      for (const l of [2, 1]) for (let g = 0; g < N; g++) { const s = g % 2, r = await play(map, s ? [l, 3] : [3, l]); if (r[0][0] === names[s ? 1 : 0]) w[l]++; }
      console.log(`${map.padEnd(8)} expert wins against hard ${(100 * w[2] / N).toFixed(0)}% | against normal ${(100 * w[1] / N).toFixed(0)}%`); }
    return;
  }
  for (const map of MAPS) {
    let w2 = 0, w3 = 0, we = 0;
    for (let g = 0; g < N; g++) { const s = g % 2, r = await play(map, s ? [1, 2] : [2, 1]); if (r[0][0] === names[s ? 1 : 0]) w2++; }
    for (let g = 0; g < N; g++) { const s = g % 3, lv = [1, 1, 1]; lv[s] = 2; const r = await play(map, lv); if (r[0][0] === names[s]) w3++; }
    for (let g = 0; g < N; g++) { const s = g % 2, r = await play(map, s ? [1, 0] : [0, 1]); if (r[0][0] === names[s ? 1 : 0]) we++; }
    const pc = x => (100 * x / N).toFixed(0) + '%';
    console.log(`${map.padEnd(8)} hard vs normal: hard wins ${pc(w2)} | 1 hard + 2 normal: hard wins ${pc(w3)} (equal 33%) | easy vs normal: easy wins ${pc(we)}`);
  }
})();
