import { ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import WebTorrent, { type Torrent, type TorrentFile } from 'webtorrent';
import { config } from '../config.js';
import { EnderDb } from '../db.js';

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

const VIDEO_EXT_RE = /\.(mkv|mp4|avi|mov|webm|m4v|ts)$/i;

function parseResolution(text: string): {
  resolution: StreamOption['resolution'];
  score: number;
} {
  if (/(?:2160p|4k|uhd)/i.test(text)) return { resolution: '2160p', score: 4 };
  if (/1080p/i.test(text)) return { resolution: '1080p', score: 3 };
  if (/720p/i.test(text)) return { resolution: '720p', score: 2 };
  if (/480p/i.test(text)) return { resolution: '480p', score: 1 };
  return { resolution: 'unknown', score: 0 };
}

function parseSize(text: string, hintBytes?: number): { sizeBytes: number; sizeLabel: string } {
  if (typeof hintBytes === 'number' && Number.isFinite(hintBytes) && hintBytes > 0) {
    const gb = hintBytes / (1024 * 1024 * 1024);
    const label = gb >= 1 ? `${gb.toFixed(2)} GB` : `${Math.round(hintBytes / (1024 * 1024))} MB`;
    return { sizeBytes: hintBytes, sizeLabel: label };
  }

  const match = /([\d.]+)\s*(TB|GB|MB)/i.exec(text);
  if (!match) return { sizeBytes: 0, sizeLabel: '' };
  const value = Number.parseFloat(match[1]);
  const unit = match[2].toUpperCase();
  const mult =
    unit === 'TB'
      ? 1024 ** 4
      : unit === 'GB'
        ? 1024 ** 3
        : 1024 ** 2;
  return {
    sizeBytes: Math.round(value * mult),
    sizeLabel: `${value.toFixed(unit === 'MB' ? 0 : 2)} ${unit}`,
  };
}

function parseSeeds(text: string): number {
  const match = /(?:👤|seeds?:?\s*)(\d+)/i.exec(text);
  return match ? Number.parseInt(match[1], 10) : 0;
}

export function parseStremioStreams(
  rawStreams: Array<Record<string, unknown>>,
  addonName: string,
): StreamOption[] {
  const options: StreamOption[] = [];

  for (let idx = 0; idx < rawStreams.length; idx += 1) {
    const raw = rawStreams[idx];
    const url = typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : undefined;
    const infoHash =
      typeof raw.infoHash === 'string' && raw.infoHash.trim()
        ? raw.infoHash.trim().toLowerCase()
        : undefined;
    if (!url && !infoHash) continue;

    const namePart = typeof raw.name === 'string' ? raw.name.trim() : '';
    const titlePart =
      typeof raw.title === 'string'
        ? raw.title.trim()
        : typeof raw.description === 'string'
          ? raw.description.trim()
          : '';
    const combined = `${namePart} ${titlePart}`.trim();

    const { resolution, score } = parseResolution(combined);
    const hints = (raw.behaviorHints ?? {}) as { videoSize?: number };
    const { sizeBytes, sizeLabel } = parseSize(combined, hints.videoSize);
    const seeds = parseSeeds(combined);
    const fileIdx =
      typeof raw.fileIdx === 'number' && Number.isInteger(raw.fileIdx) ? raw.fileIdx : undefined;
    const sources = Array.isArray(raw.sources)
      ? (raw.sources.filter((s): s is string => typeof s === 'string'))
      : undefined;

    options.push({
      id: `${addonName}:${infoHash ?? 'http'}:${fileIdx ?? idx}`,
      addonName,
      title: titlePart || namePart || (url ? 'Direct Stream' : `Torrent ${infoHash?.slice(0, 8)}`),
      resolution,
      resolutionScore: score,
      sizeBytes,
      sizeLabel,
      seeds,
      kind: url ? 'http' : 'torrent',
      ...(url ? { url } : {}),
      ...(infoHash ? { infoHash } : {}),
      ...(fileIdx !== undefined ? { fileIdx } : {}),
      ...(sources ? { sources } : {}),
    });
  }

  return sortStreamOptions(options);
}

export function sortStreamOptions(options: StreamOption[]): StreamOption[] {
  return [...options].sort((a, b) => {
    if (b.resolutionScore !== a.resolutionScore) {
      return b.resolutionScore - a.resolutionScore;
    }
    if (a.kind !== b.kind) {
      return a.kind === 'http' ? -1 : 1;
    }
    if (b.seeds !== a.seeds) {
      return b.seeds - a.seeds;
    }
    return a.sizeBytes - b.sizeBytes;
  });
}

function getContentTypeForFile(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.avi')) return 'video/x-msvideo';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  return 'application/octet-stream';
}

interface PendingIpcCall {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class PlayerService extends EventEmitter {
  private mpvProcess: ChildProcess | null = null;
  private ipcSocket: net.Socket | null = null;
  private ipcBuffer = '';
  private nextRequestId = 1;
  private readonly pendingIpc = new Map<number, PendingIpcCall>();
  private pollTimer: NodeJS.Timeout | null = null;

  // Torrent ring buffer state
  private wtClient: WebTorrent | null = null;
  private activeTorrent: Torrent | null = null;
  private activeTorrentFile: TorrentFile | null = null;
  private activeSessionDir: string | null = null;
  private streamServer: http.Server | null = null;

  private state: PlaybackState = {
    status: 'idle',
    timePos: 0,
    duration: 0,
    paused: false,
    volume: 100,
    nowPlaying: null,
    streamSource: null,
  };

  constructor(private readonly db: EnderDb) {
    super();
  }

  getState(): PlaybackState {
    return { ...this.state };
  }

  private updateState(patch: Partial<PlaybackState>): void {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.getState());
  }

  async resolveStreams(
    rawType: string,
    imdbId: string,
    season?: number,
    episode?: number,
  ): Promise<{ streams: StreamOption[]; warnings: string[] }> {
    const warnings: string[] = [];
    if (config.stremioAddonUrls.length === 0) {
      return {
        streams: [],
        warnings: ['STREMIO_ADDON_URLS is not configured'],
      };
    }

    const stremioType = rawType === 'movie' ? 'movie' : 'series';
    const resourceId =
      stremioType === 'series' && season && episode
        ? `${imdbId}:${season}:${episode}`
        : imdbId;

    const settled = await Promise.allSettled(
      config.stremioAddonUrls.map(async (baseUrl) => {
        const addonName = new URL(baseUrl).hostname;
        const endpoint = `${baseUrl}/stream/${stremioType}/${encodeURIComponent(resourceId)}.json`;
        const res = await fetch(endpoint, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) {
          throw new Error(`${addonName} HTTP ${res.status}`);
        }
        const json = (await res.json()) as { streams?: Array<Record<string, unknown>> };
        return parseStremioStreams(json.streams ?? [], addonName);
      }),
    );

    const collected: StreamOption[] = [];
    for (const entry of settled) {
      if (entry.status === 'fulfilled') {
        collected.push(...entry.value);
      } else {
        warnings.push(String(entry.reason));
      }
    }

    return {
      streams: sortStreamOptions(collected),
      warnings,
    };
  }

  private async ensureStreamServer(): Promise<void> {
    if (this.streamServer) return;

    const server = http.createServer((req, res) => {
      const reqUrl = req.url?.split('?')[0];
      if (reqUrl !== '/stream') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const file = this.activeTorrentFile;
      if (!file) {
        res.writeHead(503);
        res.end('No active torrent stream');
        return;
      }

      const total = file.length;
      const contentType = getContentTypeForFile(file.name);
      const rangeHeader = req.headers.range;

      if (rangeHeader) {
        const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
        if (!match) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        const start = Number.parseInt(match[1], 10);
        const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
        if (start >= total || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }

        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Type': contentType,
        });

        if (req.method === 'HEAD') {
          res.end();
          return;
        }

        const stream = file.createReadStream({ start, end });
        stream.on('error', () => {
          if (!res.destroyed) res.destroy();
        });
        req.on('close', () => {
          const destroyable = stream as NodeJS.ReadableStream & { destroy?: () => void };
          destroyable.destroy?.();
        });
        stream.pipe(res);
        return;
      }

      res.writeHead(200, {
        'Content-Length': String(total),
        'Accept-Ranges': 'bytes',
        'Content-Type': contentType,
      });

      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      const stream = file.createReadStream();
      stream.on('error', () => {
        if (!res.destroyed) res.destroy();
      });
      req.on('close', () => {
        const destroyable = stream as NodeJS.ReadableStream & { destroy?: () => void };
        destroyable.destroy?.();
      });
      stream.pipe(res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.streamHttpPort, config.streamHttpHost, () => {
        server.off('error', reject);
        resolve();
      });
    });

    this.streamServer = server;
  }

  private async startTorrentRingBuffer(
    infoHash: string,
    fileIdx?: number,
    sources?: string[],
  ): Promise<string> {
    await this.cleanupTorrent();
    await this.ensureStreamServer();

    if (!this.wtClient) {
      this.wtClient = new WebTorrent();
      this.wtClient.on('error', (err) => {
        this.updateState({ error: err instanceof Error ? err.message : String(err) });
      });
    }

    const sessionDir = path.join(
      config.torrentTmpDir,
      `session-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    );
    fs.mkdirSync(sessionDir, { recursive: true });
    this.activeSessionDir = sessionDir;

    const trackers = (sources ?? [])
      .filter((s) => s.startsWith('tracker:'))
      .map((s) => s.slice('tracker:'.length));

    const magnetParts = [`magnet:?xt=urn:btih:${infoHash}`];
    for (const tr of trackers) {
      magnetParts.push(`tr=${encodeURIComponent(tr)}`);
    }
    const magnetUri = magnetParts.join('&');

    const torrent = await new Promise<Torrent>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Timed out waiting for torrent metadata'));
      }, 30_000);

      const added = this.wtClient!.add(
        magnetUri,
        { path: sessionDir, announce: trackers },
        (readyTorrent) => {
          clearTimeout(timeout);
          resolve(readyTorrent);
        },
      );

      added.once('error', (err) => {
        clearTimeout(timeout);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });

    this.activeTorrent = torrent;

    // Deselect all files first, then prioritize only the chosen video file
    for (const f of torrent.files) {
      f.deselect();
    }

    let selected: TorrentFile | undefined;
    if (typeof fileIdx === 'number' && torrent.files[fileIdx]) {
      selected = torrent.files[fileIdx];
    } else {
      const videoFiles = torrent.files.filter((f) => VIDEO_EXT_RE.test(f.name));
      const pool = videoFiles.length > 0 ? videoFiles : torrent.files;
      selected = [...pool].sort((a, b) => b.length - a.length)[0];
    }

    if (!selected) {
      throw new Error('No playable file found inside torrent');
    }

    selected.select(1);
    this.activeTorrentFile = selected;

    return `http://${config.streamHttpHost}:${config.streamHttpPort}/stream`;
  }

  private async cleanupTorrent(): Promise<void> {
    this.activeTorrentFile = null;

    if (this.activeTorrent) {
      const torrent = this.activeTorrent;
      this.activeTorrent = null;
      await new Promise<void>((resolve) => {
        torrent.destroy({ destroyStore: true }, () => resolve());
      });
    }

    if (this.activeSessionDir) {
      const dir = this.activeSessionDir;
      this.activeSessionDir = null;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }

  private removeStaleSocket(): void {
    if (process.platform === 'win32') return;
    try {
      if (fs.existsSync(config.mpvIpcPath)) {
        fs.unlinkSync(config.mpvIpcPath);
      }
    } catch {
      // ignore
    }
  }

  private async connectMpvIpc(): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (!this.mpvProcess) {
        throw new Error('mpv process exited before IPC connected');
      }

      try {
        const socket = await new Promise<net.Socket>((resolve, reject) => {
          const conn = net.createConnection(config.mpvIpcPath);
          const onError = (err: Error) => {
            conn.removeListener('connect', onConnect);
            reject(err);
          };
          const onConnect = () => {
            conn.removeListener('error', onError);
            resolve(conn);
          };
          conn.once('error', onError);
          conn.once('connect', onConnect);
        });

        this.ipcSocket = socket;
        this.ipcBuffer = '';

        socket.on('data', (chunk) => {
          this.ipcBuffer += chunk.toString('utf8');
          let newlineIdx = this.ipcBuffer.indexOf('\n');
          while (newlineIdx >= 0) {
            const line = this.ipcBuffer.slice(0, newlineIdx).trim();
            this.ipcBuffer = this.ipcBuffer.slice(newlineIdx + 1);
            if (line) {
              this.handleIpcMessage(line);
            }
            newlineIdx = this.ipcBuffer.indexOf('\n');
          }
        });

        socket.on('close', () => {
          this.rejectAllPendingIpc(new Error('mpv IPC socket closed'));
          this.ipcSocket = null;
        });

        socket.on('error', () => {
          // handled on close
        });

        return;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }

    throw new Error(`Could not connect to mpv IPC at ${config.mpvIpcPath}`);
  }

  private handleIpcMessage(line: string): void {
    try {
      const msg = JSON.parse(line) as {
        request_id?: number;
        error?: string;
        data?: unknown;
      };
      if (typeof msg.request_id === 'number') {
        const pending = this.pendingIpc.get(msg.request_id);
        if (pending) {
          this.pendingIpc.delete(msg.request_id);
          clearTimeout(pending.timer);
          if (msg.error && msg.error !== 'success') {
            pending.reject(new Error(`mpv error: ${msg.error}`));
          } else {
            pending.resolve(msg.data);
          }
        }
      }
    } catch {
      // ignore malformed IPC line
    }
  }

  private rejectAllPendingIpc(err: Error): void {
    for (const [id, pending] of this.pendingIpc.entries()) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this.pendingIpc.delete(id);
    }
  }

  private sendMpvCommand(command: unknown[]): Promise<unknown> {
    const socket = this.ipcSocket;
    if (!socket || socket.destroyed) {
      return Promise.reject(new Error('mpv IPC is not connected'));
    }

    const requestId = this.nextRequestId;
    this.nextRequestId += 1;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingIpc.delete(requestId);
        reject(new Error('mpv IPC command timed out'));
      }, 3000);

      this.pendingIpc.set(requestId, { resolve, reject, timer });
      const payload = JSON.stringify({ command, request_id: requestId }) + '\n';
      socket.write(payload);
    });
  }

  private startPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
    }

    const pollOnce = async () => {
      if (!this.ipcSocket || this.ipcSocket.destroyed) return;
      try {
        const [timePosRaw, durationRaw, pausedRaw, volumeRaw] = await Promise.all([
          this.sendMpvCommand(['get_property', 'time-pos']).catch(() => null),
          this.sendMpvCommand(['get_property', 'duration']).catch(() => null),
          this.sendMpvCommand(['get_property', 'pause']).catch(() => null),
          this.sendMpvCommand(['get_property', 'volume']).catch(() => null),
        ]);

        const timePos = typeof timePosRaw === 'number' ? timePosRaw : this.state.timePos;
        const duration = typeof durationRaw === 'number' ? durationRaw : this.state.duration;
        const paused = typeof pausedRaw === 'boolean' ? pausedRaw : this.state.paused;
        const volume = typeof volumeRaw === 'number' ? Math.round(volumeRaw) : this.state.volume;

        this.updateState({
          status: paused ? 'paused' : 'playing',
          timePos,
          duration,
          paused,
          volume,
        });

        this.persistCurrentProgress(timePos, duration);
      } catch {
        // ignore transient poll errors
      }
    };

    this.pollTimer = setInterval(() => {
      void pollOnce();
    }, 5000);
    this.pollTimer.unref();
  }

  private persistCurrentProgress(positionSec: number, durationSec: number): void {
    const nowPlaying = this.state.nowPlaying;
    if (!nowPlaying || nowPlaying.type === 'live') return;
    if (durationSec <= 0) return;

    this.db.upsertWatchProgress({
      mediaId: nowPlaying.mediaId,
      season: nowPlaying.season ?? 0,
      episode: nowPlaying.episode ?? 0,
      positionSec,
      durationSec,
    });
  }

  async play(request: PlayRequest): Promise<PlaybackState> {
    await this.stop({ emitStopped: false });

    const nowPlaying: NowPlayingMeta = {
      mediaId: request.mediaId,
      title: request.title,
      type: request.type,
      season: request.season,
      episode: request.episode,
      poster: request.poster,
      backdrop: request.backdrop,
    };

    this.updateState({
      status: 'loading',
      nowPlaying,
      timePos: 0,
      duration: 0,
      paused: false,
      error: undefined,
    });

    try {
      let streamUrl = request.url;
      if (!streamUrl && request.infoHash) {
        streamUrl = await this.startTorrentRingBuffer(
          request.infoHash,
          request.fileIdx,
          request.sources,
        );
      }

      if (!streamUrl) {
        throw new Error('Play request requires either a stream url or an infoHash');
      }

      const resumeSec =
        typeof request.resumeSec === 'number' && request.resumeSec > 0
          ? Math.floor(request.resumeSec)
          : request.type === 'live'
            ? 0
            : this.db.getResumePosition(
                request.mediaId,
                request.season ?? 0,
                request.episode ?? 0,
              );

      this.removeStaleSocket();

      const args = [
        '--fs',
        '--no-terminal',
        `--input-ipc-server=${config.mpvIpcPath}`,
      ];
      if (resumeSec > 0) {
        args.push(`--start=${resumeSec}`);
      }
      args.push(streamUrl);

      const child = spawn(config.mpvBin, args, {
        stdio: 'ignore',
        env: {
          ...process.env,
          DISPLAY: config.display,
        },
      });

      this.mpvProcess = child;

      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', () => resolve());
      });

      child.once('exit', () => {
        const exitedChild = child;
        if (this.mpvProcess !== exitedChild) return;
        this.handleProcessExit();
      });

      this.updateState({
        status: 'playing',
        streamSource: streamUrl,
        timePos: resumeSec,
      });

      await this.connectMpvIpc();
      this.startPolling();

      return this.getState();
    } catch (err) {
      const message = (err as Error).message;
      await this.cleanupTorrent();
      this.updateState({
        status: 'idle',
        nowPlaying: null,
        streamSource: null,
        error: message,
      });
      throw err;
    }
  }

  private handleProcessExit(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    this.persistCurrentProgress(this.state.timePos, this.state.duration);

    if (this.ipcSocket && !this.ipcSocket.destroyed) {
      this.ipcSocket.destroy();
    }
    this.ipcSocket = null;
    this.mpvProcess = null;
    this.removeStaleSocket();
    void this.cleanupTorrent();

    this.updateState({
      status: 'idle',
      timePos: 0,
      duration: 0,
      paused: false,
      nowPlaying: null,
      streamSource: null,
    });
    this.emit('stopped');
  }

  async pause(): Promise<PlaybackState> {
    return this.setPaused(true);
  }

  async setPaused(paused: boolean): Promise<PlaybackState> {
    await this.sendMpvCommand(['set_property', 'pause', paused]);
    this.updateState({ paused, status: paused ? 'paused' : 'playing' });
    return this.getState();
  }

  async togglePause(): Promise<PlaybackState> {
    await this.sendMpvCommand(['cycle', 'pause']);
    const nextPaused = !this.state.paused;
    this.updateState({ paused: nextPaused, status: nextPaused ? 'paused' : 'playing' });
    return this.getState();
  }

  async seek(seconds: number, mode: 'relative' | 'absolute' = 'relative'): Promise<PlaybackState> {
    await this.sendMpvCommand(['seek', seconds, mode]);
    const nextPos =
      mode === 'absolute'
        ? Math.max(0, seconds)
        : Math.max(0, this.state.timePos + seconds);
    this.updateState({ timePos: nextPos });
    return this.getState();
  }

  async cycleSubtitle(): Promise<void> {
    await this.sendMpvCommand(['cycle', 'sub']);
  }

  async cycleAudio(): Promise<void> {
    await this.sendMpvCommand(['cycle', 'audio']);
  }

  async setVolume(level: number): Promise<PlaybackState> {
    const clamped = Math.max(0, Math.min(130, Math.round(level)));
    await this.sendMpvCommand(['set_property', 'volume', clamped]);
    this.updateState({ volume: clamped });
    return this.getState();
  }

  async stop(options?: { emitStopped?: boolean }): Promise<PlaybackState> {
    const emitStopped = options?.emitStopped ?? true;

    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    this.persistCurrentProgress(this.state.timePos, this.state.duration);

    if (this.ipcSocket && !this.ipcSocket.destroyed) {
      try {
        await this.sendMpvCommand(['quit']);
      } catch {
        // ignore if socket already closed
      }
      this.ipcSocket.destroy();
    }
    this.ipcSocket = null;
    this.rejectAllPendingIpc(new Error('Playback stopped'));

    const child = this.mpvProcess;
    this.mpvProcess = null;
    if (child && !child.killed) {
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 1200);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
        try {
          child.kill('SIGTERM');
        } catch {
          clearTimeout(killTimer);
          resolve();
        }
      });
    }

    this.removeStaleSocket();
    await this.cleanupTorrent();

    this.updateState({
      status: 'idle',
      timePos: 0,
      duration: 0,
      paused: false,
      nowPlaying: null,
      streamSource: null,
    });

    if (emitStopped) {
      this.emit('stopped');
    }

    return this.getState();
  }

  async shutdown(): Promise<void> {
    await this.stop({ emitStopped: false });

    if (this.wtClient) {
      const client = this.wtClient;
      this.wtClient = null;
      await new Promise<void>((resolve) => {
        client.destroy(() => resolve());
      });
    }

    if (this.streamServer) {
      const srv = this.streamServer;
      this.streamServer = null;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }
}
