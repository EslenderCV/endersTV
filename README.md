# endersTV

An OLED dark **10-foot personal TV streaming hub**, **local Linux/Raspberry Pi orchestrator**, and **mobile web remote controller** built with React 19, TypeScript, Tailwind CSS v4, Fastify, `ws`, SQLite (`better-sqlite3`), and `mpv`.

---

## Features

- **10-Foot OLED Interface (`/`):** Pure `#040407` OLED dark canvas with switchable bioluminescent accent themes (*Eclipse Iris*, *Bioluminescent Mint*, *Obsidian Ember*), keyboard & D-pad spatial navigation (`@noriginmedia/norigin-spatial-navigation`), native `<dialog>` modals, and browser fallback playback.
- **Unified Metadata & Live TV (`server/src/services/metadata.ts`):**
  - Aggregates trending movies/series (**TMDb**), trending anime (**AniList** GraphQL), full episode guides (**TMDb** + **TVmaze** fallback), ratings (**OMDb**), and **iptv-org** M3U playlists + XMLTV EPG live TV channels (`CH 01+`).
  - Backed by SQLite (`api_cache`, `my_list`, `watch_progress` with automatic `>= 90%` completion).
- **Stream Resolution & Native `mpv` IPC (`server/src/services/player.ts`):**
  - Queries configured Stremio-protocol addons, sorts stream candidates by quality/seeders/direct HTTP, streams torrents via an isolated `webtorrent` sequential HTTP Range ring buffer, and controls native `mpv` over IPC sockets/named pipes.
- **Phone Web Remote (`/remote`):**
  - Mobile-first OLED controller with Screen Wake Lock API, `navigator.vibrate` haptics, app switcher (`endersTV`, `YouTube`, `Spotify`), live phone keyboard search bar, touch D-pad (`UP`/`DOWN`/`LEFT`/`RIGHT`/`SELECT`/`BACK`/`HOME`), and a context-aware `mpv` now-playing deck (seek scrubber, `-15s`/`+30s`, play/pause, subtitles, audio track, volume, stop).
  - Toggleable bottom-right QR pairing badge (`QrPairingBadge`) resolving your host's LAN URL via `/api/health`.
- **TV Lock Screen & 4-Digit PIN Security (`server/src/services/auth.ts`):**
  - Boots locked on startup, on wake from Linux suspend (`systemd-logind` `PrepareForSleep`), and after configurable idle timeout (`IDLE_LOCK_MINUTES`).
  - Displays a minimal OLED clock + QR code (`/remote?nonce=...`) on the TV while protecting media APIs (`423 Locked`) and WebSocket control until unlocked on `/remote` via profile selection + 4-digit PIN (`scrypt` + random 16-byte salt + `timingSafeEqual`, 5-attempt / 60s rate-limit cooldown, per-lock nonce rotation).
- **Multi-App X11 Kiosk Orchestrator (`server/src/services/orchestrator.ts`):**
  - Switches fullscreen kiosk windows (`wmctrl`, Chromium isolated profiles, YouTube Leanback TV UA, `xdotool` D-pad/text injection) and includes optional ESP32 IR blaster webhooks.

---

## Project Structure

```text
.
├── src/                        # React 19 + TypeScript + Tailwind CSS v4 frontend
│   ├── api/client.ts           # Typed REST & WebSocket client
│   ├── components/             # Sidebar, HeroBanner, PosterShelf, TitleDetailDialog,
│   │                           # TvLockScreen, QrPairingBadge, SettingsDialog, etc.
│   ├── pages/RemoteController.tsx # Mobile /remote PIN keypad + remote controller
│   └── utils/spatial.ts        # Norigin spatial D-pad configuration
└── server/                     # Node.js + Fastify v5 + SQLite orchestrator
    ├── src/
    │   ├── db.ts               # SQLite cache, watchlist, progress, users & sessions
    │   ├── services/           # auth, metadata, player (mpv + webtorrent), orchestrator
    │   ├── middleware/         # Bearer token & lock guard (423 Locked / 401)
    │   ├── routes/             # Auth endpoints (/api/auth/*)
    │   ├── ws.ts               # /ws hub for ?role=tv & ?role=remote
    │   └── __tests__/          # Node test suite
    ├── deploy/                 # openbox-autostart & enderstv.service templates
    └── .env.example            # Environment variable reference
```

---

## Setup & Local Development

### 1. Install Dependencies

```bash
# Frontend dependencies
npm install

# Backend dependencies
cd server
npm install
cd ..
```

### 2. Configure Environment

Copy `server/.env.example` to `server/.env` and fill in your API keys and preferences:

```bash
cp server/.env.example server/.env
```

Key variables in `server/.env`:
- `TMDB_API_KEY` — TMDb v3 API key or v4 Read Access Token
- `OMDB_API_KEY` — Optional OMDb API key for IMDb/Rotten Tomatoes ratings
- `STREMIO_ADDON_URLS` — Comma-separated Stremio addon base URLs
- `DEFAULT_USER_NAME=Ender` / `DEFAULT_USER_PIN=1234` — Default primary profile seeded on first boot
- `GUEST_USER_NAME=Guest` / `GUEST_USER_PIN=0000` — Optional guest profile seeded on first boot
- `IDLE_LOCK_MINUTES=30` — Minutes of inactivity before auto-locking (`0` to disable)

*(For native playback, ensure [`mpv`](https://mpv.io/) is installed and on `PATH`, or set `MPV_BIN`. On Windows development machines, leave `TORRENT_TMP_DIR` and `MPV_IPC_PATH` commented out in `server/.env` so `config.ts` uses Windows temp & named-pipe defaults automatically.)*

### 3. Run in Development

Start the backend orchestrator (`:3000`) and Vite dev server (`:5173`, proxying `/api` and `/ws` to `:3000`) in two terminals:

```bash
# Terminal 1 — Backend
cd server && npm run dev

# Terminal 2 — Frontend
npm run dev
```

Or build the frontend once and let the Fastify backend serve the compiled SPA from `dist/` on `http://localhost:3000`:

```bash
npm run build
cd server && npm run build && npm start
```

---

## Verification

```bash
# Frontend lint & production build
npm run lint
npm run build

# Backend typecheck, build & tests
cd server
npm run typecheck
npm run build
npm test
```

---

## Linux / Raspberry Pi Deployment

- System packages: `sudo apt install mpv wmctrl xdotool chromium dbus`
- Templates in `server/deploy/`:
  - `server/deploy/enderstv.service` — `systemd` unit for the Node.js orchestrator
  - `server/deploy/openbox-autostart` — Openbox kiosk launcher with DPMS disabled and isolated Chromium profiles
