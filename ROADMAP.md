# nodecast-tv revamp roadmap

Principle: reuse proven open-source tools before building. Multi-source merging, EPG matching and failover can be delegated to [Dispatcharr](https://dispatcharr.github.io/Dispatcharr-Docs) placed in front of providers.

Tests: `npm test` (204 tests) · coverage: `npm run test:coverage`. New server code is 87–100% line-covered; browser components are covered for their logic and checked by hand in the browser.

## Phase 1 — Foundations
- [x] Remove duplicate/dead routes in `server/routes/proxy.js`
- [x] Global search API + UI (channels, movies, series, EPG) — `/` or Ctrl+K
- [x] Per-user settings (theme, player prefs, volume, speed…)
- [x] Shared player helpers (`PlayerCore`) used by both players — chosen over a full Vidstack/Shaka swap to avoid rewriting two working players
- [ ] M3U movies/series detection — skipped for now: no M3U sources configured (Movies/Series already read from SQLite for Xtream)

## Phase 2 — Watchability
- [x] Catch-up / start-over via Xtream `tv_archive` (timeshift URL, per-source time offset)
- [x] Fast zapping: number-key entry, Backspace = previous channel, fragment prefetch
- [x] Skip intro, playback speed (remembered), stream stats (Shift+S), Media Session

## Phase 3 — Design
- [x] Home lanes incl. Top Rated Movies
- [x] TMDB metadata: backdrops, plot/year/rating fill-in, genres, cast, trailers (cached in SQLite)
- [x] Guide now-line (existing), programme details escaped, Replay / Watch from start
- [x] Mini player, installable PWA, themes (Dark/OLED/Light) + accent colours

## Phase 4 — Power features
- [x] **Cast to TV** (server-side): Chromecast via `chromecasts`, DLNA smart TVs via `dlnacasts`. The TV gets nodecast's own H.264/AAC stream (HLS for Chromecast, MPEG-TS for DLNA) through a one-off token link on the LAN address; "Playing on TV" screen with live TV status, channel switching sends to the TV, bar on other pages. Docker needs `network_mode: host` (or `CAST_BASE_URL`). Windows Firewall must allow Node on private networks.
- [x] Multiview (2/4 tiles, transcodes HEVC like the main player, per-tile controls, focused or all-tiles audio, never opens more streams than a source allows)
- [x] Source health in Settings (reachability, latency, expiry, connections, counts, last sync)
- [x] Parental PIN lock (keywords on names/categories, 1-hour unlock, rate limited)
- [x] Programme reminders from the guide
- [ ] Recording: delegate to [Threadfin](https://github.com/Threadfin/Threadfin) → Jellyfin/Plex DVR rather than building one
- [ ] AirPlay: Safari's own picker works on the `<video>` element; no server-side AirPlay

## Apps
- [x] Arabic with right-to-left layout and a language switch
- [x] Windows desktop app (Electron installer, server + UI in one, tray) — `npm run dist:win`
- [ ] Android app (Capacitor client that connects to a nodecast server)

## Known limits of the current providers
- Neither provider offers catch-up (`tv_archive` = 0) — Replay buttons stay hidden.
- Both providers' XMLTV feeds are empty — solved with epgshare01 feeds (Middle East, beIN, UK, USA, France) matched by normalized channel name (~3.5k channels with guide data). Add more country feeds in Settings → EPG Sources.
- Each account allows 1 connection — Multiview needs one tile per source, or more connections.
