# Continental Rails

A browser railway board game. It follows the rules of Ticket to Ride: Europe, but the
name, map layout, routes, colours and artwork are all original.

## Standing rules
- **Keep the design original.** Never copy the original game's board, route network,
  artwork or name. Real city names are fine.
- **One game for every screen.** `index.html` at the root is the whole game (CSS + JS
  inline). Its layout follows the orientation: upright = map on top, tray below;
  sideways/desktop = map on the left, side panel on the right. The only external
  resource is Google Fonts, which has fallbacks. No build step, no libraries.
- **Test with the headless bot simulation before pushing:** `node test/sim.js 50`
  must end with `ALL CLEAN`.
- Ask before anything irreversible (force-push, deleting the repo or Pages, history rewrites).
- Commit only with the GitHub noreply address
  `355332325+akisbelibassakis@users.noreply.github.com` (set as this repo's local
  user.email). Never a work or personal address.
- Show before/after screenshots for visual changes.

## Layout
| Path | What |
|---|---|
| `index.html` | The game. Upright: ☰ menu + score strip, map (drag to pan, pinch or Ctrl+wheel to zoom the map only, from whole map to 2.5× fill; Zoom button presets fill / all / close), news ticker, tray with the face-up cards and deck on a green table (`--felt`), then the buttons, and your hand at the bottom. Sideways: map left, side panel right with the same parts plus the ticket list. Light and dark mode. |
| `manifest.webmanifest`, `sw.js` | Installable app (fullscreen, any orientation) and network-first service worker, so updates appear automatically |
| `phone/`, `pc/` | Old addresses: `index.html` redirects to the root; `sw.js` kept for already-installed copies |
| `icon-192.png`, `icon-512.png` | App icons (drawn by `test/make-icons.ps1`) |
| `.nojekyll` | GitHub Pages serves files as-is |
| `test/sim.js` | Headless bot simulation and rule checks |
| `server/` | The online referee: Cloudflare Worker + one Durable Object per room. `build.js` wraps the `<script>` of `index.html` as `build/engine.js` (generated, not committed), so the rules are written once. `src/room.js` = lobby, moves, autopilot, reconnects (plain JS, testable in Node); `src/worker.js` = Cloudflare sockets, storage, alarms |
| `.github/workflows/deploy-server.yml` | Tests and deploys the server on pushes to `main` that touch `index.html` or `server/` (secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) |
| `test/net.js` | Online play test on a fake network, no Cloudflare needed |
| `test/levels.js` | Bot level check: hard/easy against normal on every map; `node test/levels.js 20 all expert` for Expert |
| `tools/maps/` | Sources (`*.json`) and build script for the Classic 1910, Balkans, Aegean and Attica maps |

Hosted on GitHub Pages from `main`, root: https://akisbelibassakis.github.io/continental-rails/

### Current state vs. the planned feature set
Six maps, chosen on the start screen's departures board (one row per `MAP_SRC` entry;
remembered in localStorage `cr-map`):
- **Classic** (`c1910`): Europe in 1910, 47 cities under their names of the time (Christiania,
  Helsingfors, Königsberg, Lemberg, Salonica, Constantinople, Smyrna…), our own city selection
  (not the board game's), 99 routes (11 doubles, 11 tunnels, 15 ferries), 45 trains, 40 tickets +
  6 long. Antique look: sepia relief (`sepia`), no modern borders (`bord` empty), period empire
  names as atlas labels (`labels`). Source `tools/maps/classic1910.json`.
- **Western Europe** (`classic`): 29 cities at their real positions (a subset of Grand Europe's, same map,
  its own `vb` window and route network), routes 1–6 (length = round((distance − 15)/26)), 30/27/24/20 trains for 2/3/4/5 players, 30 tickets, no long tickets.
- **Grand Europe**: 53 cities from Ireland to Russia and Turkey, an original route network
  (128 routes, double routes, routes up to 8), 45 trains each, 40 normal tickets plus 6 long tickets (★); each player
  is dealt 1 long + 3 normal and keeps ≥2. Rules follow the board game's rules; the map
  and route network must stay our own design (see the first standing rule).
- **Balkans**: 47 cities and 101 routes (the Europe board game's counts; our own selection and
  network): Italy from Venice to Palermo, the Balkans from Ljubljana to Bucharest and Istanbul,
  all of Greece with Crete and the Aegean islands, and İzmir. 13 doubles, 20 ferries, 14 tunnels,
  routes up to 8, 45 trains, 40 tickets + 6 long, relief background. Source `tools/maps/balkans.json`.
  (Replaced the Athens-basin map, removed at the owner's request; its source is in git history.)
- **Aegean**: 31 cities (Greece, Albania, North Macedonia, Bulgaria, Istanbul, Turkish coast),
  56 routes (16 ferries, 7 tunnels), 36/33/29/24 trains, 30 tickets, relief background.
- **Attica**: 40 places from Corinth and Thebes to Sounion with Salamina, Aegina and Poros,
  73 routes (13 grey land routes, 10 ferries, 7 tunnels), 47/42/37/31 trains, 30 tickets.
The 1910 Classic, the Balkans and the two Greek maps are built from `tools/maps/*.json` by `tools/maps/build_maps.js`
(Natural Earth 1:10m; see the usage note at its top, and `maps.json` / `classic1910.args.json`
for the arguments); paste
its output into `MAP_SRC`. Each has its own projection (plate carrée around its mid latitude):
positions, lengths, curves (same safety rules), `rbox` (where the shared relief image sits),
`land` (plain land for the close-up maps), `bord` and `mtn` (shaded mountains).
Not yet: minimisable floating windows.

## How the game code works
- Real map: the background is Natural Earth I with shaded relief and water
  (NE1_50M_SR_W, public domain), cropped to 24°W–56°E, 31°N–66°N and embedded as WebP
  (`RELIEF`, ~200 KB; placed by `RBOX`). It is plate carrée like the city projection, so it is
  only scaled, never warped. Country borders (`BORD_F`) are Natural Earth 1:50m vectors in
  the same projection. Every city sits exactly at its projected real position (no nudges),
  otherwise it would drift off the real coastline. Never stretch or bend the map.
- The map is two stacked SVG layers in `#map`: `bgSvg()` (built once per map: the relief
  image at `MAP.rbox` when `MAP.relief`, else plain land `MAP.land` with shaded mountains
  `MAP.mtn`; then borders) and `svg()` (routes and cities, rebuilt by `render()`); `fitVB` sets both viewBoxes.
  Dark mode dims the relief (`--relief` filter).
- `MAP_SRC` holds all the maps: `cities` (name → [x, y] in the map's `vb` viewBox), `routes`
  (pipe-separated `CityA CityB length colour [T] [F<n>] [~<bend>]`; `X` = grey,
  `T` = tunnel, `F2` = ferry needing 2 Locos, `~9` = curved, bent 9% of its length to the
  left of A→B; two entries between the same cities = a double route), `trains`, ticket cost range `tix`, `deck` size and number of `longs`. `useMap(k)`
  parses a map once (pairs doubles, builds the ticket pool and long tickets = costliest
  trips worth ≤26 with no shared city) and sets `MAP`, `CITIES`, `ROUTES`, `VB`. `PTS` (score by
  length 1–8), `TUT` (tutorial steps).
- City positions are the real coordinates projected (equirectangular: x = (lon + 9.6)·cos 48°·19.5
  + 14, y = (61 − lat)·19.5 + 8); Grand Europe route lengths = round((distance − 15)/18).
  "St Petersburg" uses a non-breaking space, because route fields are split on spaces.
- Wide map areas: when the board is narrower than the map area, `fitVB` widens the SVG
  viewBox so the spare space shows more real sea and coast (and above/below on wide
  screens); upright screens keep plain bars above and below. `XY(n)` and `VW()` give a
  city's position and the board width.
- `G` holds the whole shared game state; `render()` redraws everything from it. What only this
  screen shows (selected route, lit cities, hint, station mode, bot animation text, picking the
  starting tickets) lives in `UI` (`resetUI()`), never in `G` and never saved.
- Online play, live games with friends (`friends()`, `lobby()`, `netOpen()`, `netState()`):
  - The referee is `server/` at `wss://continental-rails.akis-belibassakis.workers.dev/room/CODE`
    (`SERVER`; `?server=ws://localhost:8787` for local testing, localhost only). It runs this same
    script with `window.__REF` (`HEADLESS` = no screen) and the system's secure random numbers.
  - Start screen → Play with friends → name → Create a room or join by code or `#room=CODE` link.
    2–5 seats. In the waiting room everyone picks a colour (`color`: a free one, or swapped with a
    computer player's); the host picks the map and computer level (`setup`), adds computer players, starts.
  - Play again (`again`, `netAgain()`): after a game the same people return to the same room. The first
    to ask opens the lobby; the others stay on their results (`res` on their seat) until they tap too or
    the host starts. People who left are dropped; if the host is gone, whoever asked becomes host.
    So `NET.seat` may change while the old results are shown: `ME` follows only with the next view.
  - Quick reactions (`react`, `RX`, `showReact()`): six emojis from the 🙂 button, shown at that
    player's name; one per 0.6 s each; `cr-mute` hides them. No free text.
  - The server sends each player only `view(seat)`; screens open their ticket and tunnel windows
    from that state (`netAsk`). Human moves go through `play(m, cb)`: `act()` locally, the
    referee online. Never call `act()`/`endTurn()` on the client when `NET` is set.
  - Seat token in localStorage `cr-online`, name in `cr-nick`. Lost connections redial by themselves.
    Autopilot plays a turn after 2 min (20 s if away); it waits while nobody is connected. Leaving
    gives the seat to a computer player until they return. Rooms are saved in the Durable Object
    (server restarts are harmless) and deleted 1 day after the end or after 7 days unused.
  - Expert computer players play as Hard online: the look-ahead limits itself with a clock, and Workers
    freeze theirs while computing.
  - Raise `PROTO` (and the check in `room.js` `hello`) when messages change. Names are cleaned on
    the server because the game puts them into HTML.
  - News per player: `G.recap` entries carry the turn number `G.n`; `news()` shows those after
    this player's last turn (`G.ends`).
- The base for it:
  - **Every move goes through `act(pi, move)`**, for humans and bots alike: it checks the move
    against the rules and applies it, or refuses it (`{ok:false, err}`) without changing anything.
    On success it returns `{ok:true, end}`; the caller calls `endTurn()` when `end` is true.
    Moves: `start` (keep ≥2 of `p.start`), `face`/`deck`, `claim` (a tunnel stops at `G.tun`
    until `tunnel` go/back out), `station`, `tix` (offer in `G.offer`) then `keep` (≥1), `pass`.
  - `ME` is the seat this screen plays (0 for now). UI code uses `ME`/`me()`, never seat 0.
  - Log lines name players with placeholders `pn(i)` and `vb(i,'are','is')`; `tx()` turns them
    into text, showing "You" for `ME`. Display log text through `tx()`.
  - Seeded randomness: `rnd()` (mulberry32, state `G.rng`, start `G.seed`) for every shuffle and
    bot choice; never `Math.random` in game code. A game replays exactly from its seed (`__SEED`).
  - `view(pi)` is what player `pi` may see: own hand/tickets/offer; rivals' card and ticket counts
    only (`cards`, `ntix`; tickets shown once the game is over); deck sizes; no seed. `hc(p)` and
    `nt(p)` count cards/tickets from either form.
- `geo(r)` turns a route into a quadratic curve (straight when the bend is 0), offset for
  double tracks and trimmed at the cities; dashes, train cars, ferry dots and the tap area
  all follow it. Bends were chosen once by a script: a curve only where it never crosses
  another route, keeps ≥13 units from other cities and misses their labels; about 40% of
  routes of length ≥3 are curved for looks. Re-check with the same rules if routes change.
- Route look: empty routes are flat, slightly soft painted spaces; a claimed route is drawn as
  train cars (one per space) in the owner's colour, raised with a shadow, outlined in `--car`
  (dark in light mode, light in dark mode) with a white window stripe.
- Card look: `cardEl` (face-up and tunnel cards), `handEl` (your hand: every card overlapping, sorted by
  colour, wagon and count on the front card of each colour; places are fractions of the width, so no
  redraw on resize), `swatch` (mini card in windows), `deckArt`, `tkEl` (destination ticket as an old paper
  ticket: long = pink paper, not kept = grey, completed = green stamp). The wagons `WAG` are our own inline
  SVG, one per colour (R dining car, B water tank, G logs, Y mail van, K crane, W ice van, O barrels,
  P sleeping car, L steam engine); the letter is `LET` (Black = K). Card colour = CSS background.
- Tickets are generated from city pairs whose shortest route costs 5–12.
- Rules implemented:
  - Draw 2 cards; a face-up Loco counts as the whole draw.
  - 3 face-up Locos reshuffle the face-up row.
  - Claim routes; scoring 1/2/4/7/10/15/18/21 for lengths 1–8.
  - Double routes: with 2–3 players only one track can be used (`closed`); nobody may own
    both tracks. `free(r, pi)` is the single check used by players, bots and path finding.
  - Tunnels: reveal 3 cards, pay one extra for each match (colour or Loco).
  - Ferries need that many Locos.
  - Stations: cost 1/2/3 cards, borrow one rival route at the end, +4 each if unused.
  - Final round when anyone has ≤2 trains.
  - Longest continuous route: +10.
  - Tickets (as in the board game): at the start 3 normal tickets (+1 long on Grand Europe),
    keep ≥2; returned normal tickets go under the deck, returned long tickets leave the game.
    Later, drawing tickets takes the turn: up to 3 from the top, keep ≥1, the rest under the
    deck. Completed tickets add their value, unfinished ones subtract it. At the end every
    player's tickets are revealed (✓/✗ with points); ties go to most completed tickets, then
    the longest line.
- 2–5 players: you plus 1–4 computer opponents (`botTurn`; Ada, Brunel, Cugnot, Diesel).
  Opponent level (start screen, `cr-level`, saved in `G.level`; `lvl(p)`): 0 easy (keeps only
  the minimum tickets, never draws more, no stations, often draws blind, sometimes skips
  building), 1 normal, 2 hard (tickets chosen together counting shared track with an 8-train
  margin, routes weighted toward long high-scoring ones, builds the hardest-to-replace routes
  first, draws the colours it lacks, tunnels only with 2 spare cards; once its tickets are done
  it draws new ones only with 16+ trains, otherwise builds routes of 4+). Check strength with
  `node test/levels.js`: Hard beats Normal in about 58–70% of 2-player games. Tried and
  rejected (weaker in tests): blocking rivals' visible links, choosing tickets by points per
  train, drawing tickets earlier. Also no stronger: saving colours needed elsewhere on grey
  routes, aiming spare routes at the longest line, spending big hands early, grabbing 6–8-train routes.
  Their moves play out step by step, with a Speed up option. They build stations only when a ticket is blocked.
- A bot's turn is a plan, `botPlan(pi, force)`: a generator yielding moves (with their on-screen
  message and wait) and sent back each `act()` result. `botTurn` plays it on screen;
  `playTurnSync` + `simNext` run it instantly.
- Level 3, Expert (`expertChoice`): Hard's rules plus look-ahead. For its own planned move, drawing,
  new tickets and up to 8 claims it plays the rest of the game out (`rollout`, every seat as Hard)
  on the same dealt games, drops weak options after each round (`EXPERT.rounds`) and leaves its own
  move only for a gain clearly above chance (without that rule it played worse than Hard). It never
  peeks: `redeal` deals everything it can't see again at random, and `test/sim.js` checks the choice
  doesn't change when the hidden cards move. On screen it yields to the browser and stops after
  about `EXPERT.ms`, so only `__AUTO` games replay exactly from a seed. In tests: beats Hard in about 74%
  of 2-player games, Normal in about 83%; wins about 43% against two Hards (equal would be 33%).
- `reach()` is the route search (cities by number, `CN`/`ADN` from `buildAdj`) behind `path()`; look-ahead speed depends on it.
- Saved game: `saveGame()` stores `G` (plus `G.map`) in localStorage `cr-save` at the start of
  every turn and after the starting tickets are kept; the start screen then shows **Continue
  game** (map, players, score, trains, age). `continueGame()` restores it and lets a bot replay
  its turn if the save was taken at the start of one. Starting a new game asks before replacing
  the save; a finished game removes it. Nothing is saved in `__AUTO` runs.
- Start screen, two steps (`startView()`), each fits one phone screen (checked from 375×553, and sideways):
  `#home` = the last map as a picture (`thumbSvg`), Continue (when a game is saved), Play the computer,
  Play with friends, **Practice run** (marked "New here?" until `cr-practiced` is set);
  `#setup` = departures board (one row per map; `SHORT` lines on taller screens), description, you and your
  opponents as avatars (tap one to travel with that many, `cr-nb`; tap You to change colour, `cr-color`,
  `MYC`), level, Board the train. Sideways both steps use two columns.
- The title is our own Art Deco lettering drawn from strokes (`DECO`, `KERN`, `titleSvg()`), no font.
- Intro (`intro()`, about 4 s): a train lays track across the last map played (`ITRIP` = from, to), the view
  pulls back and the title and buttons arrive; it ends exactly on the home screen and removes all it added.
  Once a day (`cr-intro`), a tap or key skips it, never for `#room=` links or with reduced motion.
- Practice run (`practice()`, `PSTEPS`, `PR`): a scripted game on Classic 1910 against Ada.
  You link Paris → Cologne: take the red face-up card, draw from the deck, claim Paris–Brussels
  (red), take a face-up Loco, claim Brussels–Cologne with it. Cards are dealt on purpose (the
  total stays 110); only the move a step asks for works (`prWants`; a wrong tap shakes the card);
  Ada's turns are scripted (`prRival`: draw, claim Kiev–Odessa, draw). Ends with Keep playing
  (becomes a normal game) or Start a real game. `G.practice` stops it from being saved.
- One-time tips (`tip()`, remembered in `cr-tips`): tunnels, ferries and double routes the first
  time you tap one; at the start of your turn (`turnTips`) Hint, all tickets done, a blocked
  ticket (stations) and the end coming near.
- UI: step-by-step tour (☰ → How to play), Hint button, final-round pop-up, news ticker (rivals' moves, Final round
  tag), ☰ menu with How to play / Game log / Full screen (hidden when installed) / New game.
  While you choose tickets the map stays draggable and jumps to the tapped ticket; the
  window itself can be dragged out of the way. The page itself never zooms (viewport
  user-scalable=no); map gestures are handled with pointer events (`touch-action: none`).

## Testing
- `window.__AUTO = true` makes every player a bot and plays a full game with no DOM
  rendering; `window.__NB` sets the number of opponents (1–4), `window.__MAP` the map,
  `window.__LV` each player's level.
- `node test/net.js [games]` (also before pushing; must end `ALL CLEAN`): simulated players on every map
  who see only their own messages, with dropouts, leaving, silence, a server restart, secrecy and lobby checks.
  Real server locally: `cd server && npx wrangler dev`, then open the game with `?server=ws://localhost:8787`.
- `node test/sim.js [games]` runs that for all six maps and each player count (bots cycle
  through easy, normal and hard), then
  checks: no script errors, game finishes, trains = start − claimed lengths, route
  score matches `PTS`, 110 cards in total, ≤3 stations, no two stations in one city,
  ≥2 tickets kept, double-route rule respected, no long ticket back in the deck, no ticket
  held twice or both held and in the deck. `node test/sim.js 50 full,classic` runs only those maps
  (run maps in parallel to save time). Then, per map, it plays random-move games where every
  seat moves through `act()` (many moves refused), checking after moves that refused moves change
  nothing, known-illegal moves are refused, `view()` leaks nothing and the cards still add up to
  110; and that a seed replays the same bot game. Last, Expert games and the no-peek check. The harness polyfills `Object.fromEntries` for old Node versions.
- For screenshots use the browser preview (or Playwright).

## Later (only when asked)
`android/`: Android WebView project and a
GitHub Actions workflow that builds the APKs. Signing secrets: KEYSTORE_BASE64,
KEYSTORE_PASSWORD, KEY_ALIAS, KEY_PASSWORD (falls back to a debug key). When set up,
copy `index.html` into the app's assets
and bump `versionCode`. Not in this repo yet.
