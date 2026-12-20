# nodecast-tv revamp roadmap

Principle: reuse proven open-source tools before building. Multi-source merging, EPG matching and failover can be delegated to [Dispatcharr](https://dispatcharr.github.io/Dispatcharr-Docs) placed in front of providers.

## Phase 1 — Foundations
- [ ] Remove duplicate/dead routes in `server/routes/proxy.js`
- [ ] Serve Movies/Series from the synced SQLite catalog (Xtream + M3U), not live provider calls
- [ ] Global search API + UI (channels, movies, series, EPG)
- [ ] Per-user settings and hidden items
- [ ] One shared player engine (consider Vidstack / Shaka Player) replacing duplicated `VideoPlayer.js` / `WatchPage.js` logic

## Phase 2 — Watchability
- [ ] Catch-up / start-over / timeshift via Xtream `tv_archive` (ref: uniplayer catch-up spec, crispy-catchup)
- [ ] Fast zapping (hls.js live tuning, instant channel overlay)
- [ ] Skip intro, up-next countdown, playback speed, stream stats

## Phase 3 — Design
- [ ] Swimlane home (continue watching, live favorites, recently added)
- [ ] TMDB metadata: backdrops, logos, trailers, cast (cache locally)
- [ ] Guide grid: now-line, progress, genre colors, mini preview
- [ ] Mini player, PWA manifest + Media Session, themes

## Phase 4 — Power features
- [ ] **Cast to TV button** (server-side): Chromecast via `chromecasts`/castv2, DLNA via `dlnacasts`, AirPlay via Safari picker. Signed short-lived stream URLs; H.264/AAC HLS output; remote controls. Docker needs `network_mode: host`.
- [ ] Multiview (2/4 tiles)
- [ ] Reminders, profiles + PIN, source health dashboard
- [ ] Recording: delegate to Threadfin → Jellyfin rather than building a DVR
