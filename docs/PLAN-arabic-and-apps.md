# Plan: Arabic + RTL, Windows .exe, Android .apk (one day)

All three share the existing web UI, so Arabic is done once and appears everywhere.
Order: **A → B → C**, one commit (or more) per step, pushed after each block.

| Block | Time box | Result |
|---|---|---|
| 0. Finish casting fixes | 15 min | Restart server, verify on TV: Play on live TV jumps to live; Stop works when the provider connection is taken |
| A. Arabic + RTL | 4–5 h | Full Arabic UI, right-to-left layout, language switch |
| B. Windows .exe | 1.5–2 h | Installer that runs server + UI as one app |
| C. Android .apk | 2–3 h | Phone app that connects to your nodecast server |
| D. Wrap-up | 30 min | Tests, ROADMAP, push |

## A. Arabic + RTL

Size: ~450 English strings in `public/index.html`, `public/login.html` and ~30 JS files; 83 left/right rules in `public/css/main.css`.

1. **i18n core** – [i18next](https://www.i18next.com/) (served from `node_modules`, no bundler) + small `t()` / `data-i18n` helper; `public/locales/en.json`, `ar.json`.
2. **Language choice** – follows the device by default; switch in Settings (saved per user) and on the login page.
3. **Extract strings** – HTML via `data-i18n` / `data-i18n-title` / `data-i18n-placeholder`; JS via `t('key', {vars})`, with plural forms (Arabic has 6).
4. **Arabic text** – written by me; you review wording.
5. **RTL layout** – `<html dir="rtl" lang="ar">`; convert the 83 left/right rules to logical properties (`margin-inline-start`, `inset-inline-end`, …); mirror arrows/chevrons; keep **video controls, progress bars and the TV Guide timeline left-to-right** (standard in Arabic video apps).
6. **Font** – IBM Plex Sans Arabic via `@fontsource` (bundled, works offline).
7. **Dates/times/numbers** – `Intl` with the active locale; Western digits (123) by default.
8. **Tests** – every key exists in both files; a check that fails on new hard-coded English UI text; browser check of each page in Arabic.

## B. Windows .exe

Done: `desktop/main.cjs`, `electron-builder.yml`, `npm run dist:win`.

1. `desktop/main.cjs` ([Electron](https://www.electronjs.org/)): starts the nodecast server inside the app (port 3000, or a free one), opens the window, single instance, tray, window size remembered, external links in the browser, ffmpeg windows hidden and stopped on quit.
2. Data in `%APPDATA%\nodecast-tv` (not the install folder), so updates keep settings and sources. Transcode cache there too (`NODECAST_CACHE_DIR`).
3. [electron-builder](https://www.electron.build/): NSIS installer (English/Arabic); ffmpeg/ffprobe unpacked from the archive. `better-sqlite3` 13 ships N-API prebuilds that run in Node and Electron, so no native rebuild.
4. Unsigned → Windows SmartScreen warns on first install (code signing is out of scope).
5. Test: install, log in, play, transcode, cast; Windows Firewall prompt allows casting.

## C. Android .apk

1. Install build tools: JDK 21 + Android SDK command-line tools (~2–3 GB, via winget/sdkmanager). Not installed today.
2. [Capacitor](https://capacitorjs.com/) app in `apps/android`: first-launch "Server address" screen (e.g. `http://192.168.0.215:3001`), remembered; then loads the nodecast UI.
3. Allow plain `http://` on the local network; Android back button; landscape fullscreen video; keep screen awake while playing.
4. Debug-signed APK to install directly on your phone (release keystore kept out of git).
5. Test on your phone with the APK I build.

## Out of scope today

Android TV remote (D-pad) navigation, code signing, Play Store, iOS, running the server on the phone.

## Risks

- **Arabic is the long pole**: if it runs over, B and C still ship; untranslated text falls back to English.
- **Android SDK download** can be slow; it runs in the background while A is in progress.
