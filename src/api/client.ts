export interface UnifiedMedia {
  id: string; // e.g., "tmdb:movie:123" or "anilist:anime:456"
  externalIds: { tmdb?: number; imdb?: string; anilist?: number; mal?: number };
  type: 'movie' | 'series' | 'anime';
  title: string;
  poster: string;
  backdrop: string;
  overview: string;
  year: number;
  rating?: number;
}

export interface EpisodeInfo {
  episodeNumber: number;
  seasonNumber: number;
  title: string;
  overview: string;
  runtimeMinutes?: number;
  still?: string;
  airDate?: string;
}

export interface SeasonInfo {
  seasonNumber: number;
  name: string;
  episodeCount: number;
  episodes: EpisodeInfo[];
}

export interface MediaDetails extends UnifiedMedia {
  genres: string[];
  runtimeMinutes?: number;
  status?: string;
  tagline?: string;
  cast: string[];
  director?: string;
  omdbRatings?: {
    imdbRating?: string;
    imdbVotes?: string;
    rottenTomatoes?: string;
    metacritic?: string;
  };
  seasons?: SeasonInfo[];
}

export interface LiveTvProgram {
  title: string;
  description?: string;
  startIso: string;
  stopIso: string;
}

export interface LiveTvChannel {
  id: string;
  channelNumber: string;
  tvgId: string;
  name: string;
  logo?: string;
  category: string;
  streamUrl: string;
  nowPlaying: LiveTvProgram | null;
  nextUp: LiveTvProgram | null;
  progressPercent: number;
}

export interface HomeCatalogResponse {
  hero: UnifiedMedia[];
  movies: UnifiedMedia[];
  series: UnifiedMedia[];
  anime: UnifiedMedia[];
  warnings: string[];
}

export interface WatchlistRecord {
  mediaId: string;
  mediaType: string;
  metadata: Partial<UnifiedMedia> & Record<string, unknown>;
  addedAt: number;
}

export interface WatchProgressRecord {
  mediaId: string;
  season: number;
  episode: number;
  positionSec: number;
  durationSec: number;
  percent: number;
  completed: boolean;
  updatedAt: number;
  metadata?: (Partial<UnifiedMedia> & Record<string, unknown>) | null;
}

export interface StreamOption {
  id: string;
  addonName: string;
  title: string;
  resolution: '2160p' | '1080p' | '720p' | '480p' | 'unknown';
  resolutionScore: number;
  sizeBytes: number;
  sizeLabel: string;
  seeds: number;
  kind: 'http' | 'torrent';
  url?: string;
  infoHash?: string;
  fileIdx?: number;
  sources?: string[];
}

export interface NowPlayingMeta {
  mediaId: string;
  title: string;
  type: 'movie' | 'series' | 'anime' | 'live';
  season?: number;
  episode?: number;
  poster?: string;
  backdrop?: string;
}

export interface PlaybackState {
  status: 'idle' | 'loading' | 'playing' | 'paused';
  timePos: number;
  duration: number;
  paused: boolean;
  volume: number;
  nowPlaying: NowPlayingMeta | null;
  streamSource: string | null;
  error?: string;
}

export interface PlayRequest {
  mediaId: string;
  title: string;
  type: 'movie' | 'series' | 'anime' | 'live';
  season?: number;
  episode?: number;
  poster?: string;
  backdrop?: string;
  url?: string;
  infoHash?: string;
  fileIdx?: number;
  sources?: string[];
  resumeSec?: number;
}

export type AppId = 'enderstv' | 'youtube' | 'spotify' | 'mpv';
export type DpadAction = 'UP' | 'DOWN' | 'LEFT' | 'RIGHT' | 'SELECT' | 'BACK' | 'HOME';
export type PlayerCommandName =
  | 'pause'
  | 'play'
  | 'togglePause'
  | 'seek'
  | 'cycleSubtitle'
  | 'cycleAudio'
  | 'setVolume'
  | 'stop';

export interface StateSyncPayload {
  activeApp: AppId;
  status: PlaybackState['status'];
  timePos: number;
  duration: number;
  paused: boolean;
  volume: number;
  nowPlaying: NowPlayingMeta | null;
  tvConnected: boolean;
}

export interface PublicUser {
  id: string;
  name: string;
  avatar_accent: string;
}

export interface AuthStatusResponse {
  locked: boolean;
  activeUser: PublicUser | null;
  lockNonce: string;
  users: PublicUser[];
}

export interface AuthStatePayload {
  locked: boolean;
  activeUser: PublicUser | null;
  lockNonce: string;
  sessionToken?: string;
}

export interface UnlockResult {
  sessionToken: string;
  activeUser: PublicUser;
}

export type TvWsIncomingMessage =
  | { type: 'STATE_SYNC'; payload: StateSyncPayload }
  | { type: 'STATE'; payload: StateSyncPayload }
  | ({ type: 'AUTH_STATE' } & AuthStatePayload)
  | { type: 'DPAD'; action?: DpadAction; key?: DpadAction }
  | { type: 'TEXT_INPUT'; text: string; submit?: boolean }
  | { type: 'PONG' }
  | { type: 'ERROR'; message: string };

export interface HealthResponse {
  ok: boolean;
  service?: string;
  locked?: boolean;
  activeApp: AppId;
  lanUrls?: string[];
  timestamp?: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly data?: Record<string, unknown>;

  constructor(message: string, status: number, data?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

let activeApiSessionToken: string | null = null;

export function setApiSessionToken(token: string | null): void {
  activeApiSessionToken = token;
}

export function getApiSessionToken(): string | null {
  return activeApiSessionToken;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
  };

  if (activeApiSessionToken) {
    headers.Authorization = `Bearer ${activeApiSessionToken}`;
  }

  if (init?.headers) {
    const incoming = new Headers(init.headers);
    incoming.forEach((value, key) => {
      headers[key] = value;
    });
  }

  const res = await fetch(url, {
    ...init,
    headers,
  });

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let errData: Record<string, unknown> | undefined;
    try {
      const errBody = (await res.json()) as Record<string, unknown>;
      errData = errBody;
      if (typeof errBody.error === 'string') message = errBody.error;
      else if (typeof errBody.message === 'string') message = errBody.message;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(message, res.status, errData);
  }

  return (await res.json()) as T;
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health');
}

export function fetchAuthStatus(): Promise<AuthStatusResponse> {
  return requestJson<AuthStatusResponse>('/api/auth/status');
}

export function unlockTv(payload: {
  userId: string;
  pin: string;
  lockNonce: string;
}): Promise<UnlockResult> {
  return requestJson<UnlockResult>('/api/auth/unlock', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function lockTv(
  tokenOverride?: string,
): Promise<{ ok: boolean; locked: boolean; lockNonce: string }> {
  return requestJson<{ ok: boolean; locked: boolean; lockNonce: string }>('/api/auth/lock', {
    method: 'POST',
    headers: tokenOverride ? { Authorization: `Bearer ${tokenOverride}` } : undefined,
  });
}

export function changeUserPin(
  payload: { currentPin: string; newPin: string },
  tokenOverride?: string,
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/auth/change-pin', {
    method: 'POST',
    headers: tokenOverride ? { Authorization: `Bearer ${tokenOverride}` } : undefined,
    body: JSON.stringify(payload),
  });
}

export function fetchHomeCatalog(): Promise<HomeCatalogResponse> {
  return requestJson<HomeCatalogResponse>('/api/catalog/home');
}

export function searchCatalog(
  query: string,
): Promise<{ results: UnifiedMedia[]; warnings: string[] }> {
  return requestJson<{ results: UnifiedMedia[]; warnings: string[] }>(
    `/api/search?q=${encodeURIComponent(query)}`,
  );
}

export function fetchMediaDetails(
  type: UnifiedMedia['type'],
  id: string,
): Promise<MediaDetails> {
  return requestJson<MediaDetails>(
    `/api/details/${encodeURIComponent(type)}/${encodeURIComponent(id)}`,
  );
}

export function fetchLiveTv(): Promise<{
  channels: LiveTvChannel[];
  epgSource: string | null;
  warnings: string[];
}> {
  return requestJson('/api/livetv');
}

export function fetchWatchlist(): Promise<{ items: WatchlistRecord[] }> {
  return requestJson<{ items: WatchlistRecord[] }>('/api/watchlist');
}

export function addWatchlistItem(item: UnifiedMedia): Promise<{ item: WatchlistRecord }> {
  return requestJson<{ item: WatchlistRecord }>('/api/watchlist', {
    method: 'POST',
    body: JSON.stringify({
      mediaId: item.id,
      mediaType: item.type,
      metadata: item,
    }),
  });
}

export function removeWatchlistItem(mediaId: string): Promise<{ ok: boolean; mediaId: string }> {
  return requestJson<{ ok: boolean; mediaId: string }>(
    `/api/watchlist/${encodeURIComponent(mediaId)}`,
    { method: 'DELETE' },
  );
}

export function fetchWatchProgress(
  includeCompleted = false,
): Promise<{ items: WatchProgressRecord[] }> {
  const qs = includeCompleted ? '?includeCompleted=true' : '';
  return requestJson<{ items: WatchProgressRecord[] }>(`/api/progress${qs}`);
}

export function saveWatchProgress(payload: {
  mediaId: string;
  season?: number;
  episode?: number;
  positionSec: number;
  durationSec: number;
}): Promise<{ item: WatchProgressRecord }> {
  return requestJson<{ item: WatchProgressRecord }>('/api/progress', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchStreams(
  type: UnifiedMedia['type'],
  imdbId: string,
  season?: number,
  episode?: number,
): Promise<{ streams: StreamOption[]; warnings: string[] }> {
  const base = `/api/streams/${encodeURIComponent(type)}/${encodeURIComponent(imdbId)}`;
  const url =
    typeof season === 'number' && typeof episode === 'number' && season > 0 && episode > 0
      ? `${base}/${season}/${episode}`
      : base;
  return requestJson<{ streams: StreamOption[]; warnings: string[] }>(url);
}

export function startMpvPlayback(
  payload: PlayRequest,
): Promise<{ ok: boolean; state: PlaybackState }> {
  return requestJson<{ ok: boolean; state: PlaybackState }>('/api/play', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function sendPlayerCommand(
  command: PlayerCommandName,
  value?: number,
  mode?: 'relative' | 'absolute',
): Promise<{ state: PlaybackState }> {
  return requestJson<{ state: PlaybackState }>('/api/player/command', {
    method: 'POST',
    body: JSON.stringify({ command, value, mode }),
  });
}

export function switchApp(app: AppId): Promise<{
  ok: boolean;
  activeApp: AppId;
  method?: string;
  warning?: string;
}> {
  return requestJson('/api/apps/switch', {
    method: 'POST',
    body: JSON.stringify({ app }),
  });
}

export function connectTvWebSocket(handlers: {
  onStateSync?: (payload: StateSyncPayload) => void;
  onAuthState?: (state: AuthStatePayload) => void;
  onDpad?: (action: DpadAction) => void;
  onTextInput?: (text: string, submit: boolean) => void;
}): () => void {
  if (typeof window === 'undefined') return () => {};

  let ws: WebSocket | null = null;
  let closedByCaller = false;
  let reconnectTimer: number | null = null;

  const connect = () => {
    if (closedByCaller) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws?role=tv`;

    try {
      ws = new WebSocket(url);
    } catch {
      reconnectTimer = window.setTimeout(connect, 3000);
      return;
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as TvWsIncomingMessage;
        if (msg.type === 'AUTH_STATE') {
          handlers.onAuthState?.({
            locked: Boolean(msg.locked),
            activeUser: msg.activeUser ?? null,
            lockNonce: typeof msg.lockNonce === 'string' ? msg.lockNonce : '',
            ...(typeof msg.sessionToken === 'string' ? { sessionToken: msg.sessionToken } : {}),
          });
        } else if (msg.type === 'STATE_SYNC' || msg.type === 'STATE') {
          handlers.onStateSync?.(msg.payload);
        } else if (msg.type === 'DPAD') {
          const action = msg.action ?? msg.key;
          if (action) handlers.onDpad?.(action);
        } else if (msg.type === 'TEXT_INPUT') {
          handlers.onTextInput?.(msg.text, Boolean(msg.submit));
        }
      } catch {
        // ignore malformed WS frames
      }
    };

    ws.onclose = () => {
      ws = null;
      if (!closedByCaller) {
        reconnectTimer = window.setTimeout(connect, 3000);
      }
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    closedByCaller = true;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
    }
    ws?.close();
  };
}
