import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';

export interface ServerConfig {
  port: number;
  host: string;
  dbPath: string;
  tmdbApiKey: string;
  omdbApiKey: string;
  stremioAddonUrls: string[];
  iptvM3uUrl: string;
  iptvEpgUrl: string;
  iptvMaxChannels: number;
  streamHttpHost: string;
  streamHttpPort: number;
  torrentTmpDir: string;
  mpvIpcPath: string;
  mpvBin: string;
  chromiumBin: string;
  kioskUrl: string;
  spotifyUrl: string;
  tvProfilesDir: string;
  esp32IrUrl: string;
  display: string;
  defaultUserName: string;
  defaultUserPin: string;
  guestUserName: string;
  guestUserPin: string;
  idleLockMinutes: number;
}

export function expandTilde(inputPath: string): string {
  if (!inputPath) return inputPath;
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function normalizeStremioAddons(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((url) => url.replace(/\/manifest\.json$/i, '').replace(/\/+$/, ''));
}

function parseIntOrDefault(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeIntOrDefault(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

const isWindows = process.platform === 'win32';

export const config: ServerConfig = {
  port: parseIntOrDefault(process.env.PORT, 3000),
  host: process.env.HOST?.trim() || '0.0.0.0',
  dbPath: expandTilde(process.env.DB_PATH?.trim() || './data/enderstv.db'),
  tmdbApiKey: process.env.TMDB_API_KEY?.trim() || '',
  omdbApiKey: process.env.OMDB_API_KEY?.trim() || '',
  stremioAddonUrls: normalizeStremioAddons(process.env.STREMIO_ADDON_URLS),
  iptvM3uUrl:
    process.env.IPTV_M3U_URL?.trim() || 'https://iptv-org.github.io/iptv/languages/eng.m3u',
  iptvEpgUrl: process.env.IPTV_EPG_URL?.trim() || '',
  iptvMaxChannels: parseIntOrDefault(process.env.IPTV_MAX_CHANNELS, 150),
  streamHttpHost: process.env.STREAM_HTTP_HOST?.trim() || '127.0.0.1',
  streamHttpPort: parseIntOrDefault(process.env.STREAM_HTTP_PORT, 8888),
  torrentTmpDir: expandTilde(
    process.env.TORRENT_TMP_DIR?.trim() || path.join(os.tmpdir(), 'enderstv-streams'),
  ),
  mpvIpcPath: expandTilde(
    process.env.MPV_IPC_PATH?.trim() ||
      (isWindows ? '\\\\.\\pipe\\enderstv-mpvsocket' : '/tmp/mpvsocket'),
  ),
  mpvBin: process.env.MPV_BIN?.trim() || 'mpv',
  chromiumBin: process.env.CHROMIUM_BIN?.trim() || 'chromium',
  kioskUrl: process.env.KIOSK_URL?.trim() || 'http://localhost:3000',
  spotifyUrl: process.env.SPOTIFY_URL?.trim() || 'https://open.spotify.com',
  tvProfilesDir: expandTilde(
    process.env.TV_PROFILES_DIR?.trim() || path.join(os.homedir(), '.config', 'tv-profiles'),
  ),
  esp32IrUrl: process.env.ESP32_IR_URL?.trim() || '',
  display: process.env.DISPLAY?.trim() || ':0',
  defaultUserName: process.env.DEFAULT_USER_NAME?.trim() || 'Ender',
  defaultUserPin: process.env.DEFAULT_USER_PIN?.trim() || '1234',
  guestUserName:
    process.env.GUEST_USER_NAME !== undefined ? process.env.GUEST_USER_NAME.trim() : 'Guest',
  guestUserPin: process.env.GUEST_USER_PIN?.trim() || '0000',
  idleLockMinutes: parseNonNegativeIntOrDefault(process.env.IDLE_LOCK_MINUTES, 30),
};
