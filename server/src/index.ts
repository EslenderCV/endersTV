import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { EnderDb } from './db.js';
import { createRequireUnlockedHook } from './middleware/requireUnlocked.js';
import { registerAuthRoutes } from './routes/auth.js';
import { AuthService } from './services/auth.js';
import { MetadataService } from './services/metadata.js';
import { type AppId, WindowOrchestrator } from './services/orchestrator.js';
import { PlayerService, type PlayRequest } from './services/player.js';
import { attachWebSocketHub, type WebSocketHub } from './ws.js';

function isPrivateLanIpv4(ip: string): boolean {
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  if (ip.startsWith('172.')) {
    const second = Number.parseInt(ip.split('.')[1] ?? '', 10);
    return second >= 16 && second <= 31;
  }
  return false;
}

function getLanUrls(port: number): string[] {
  const interfaces = os.networkInterfaces();
  const privateIps: string[] = [];
  const otherIps: string[] = [];

  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const iface of entries) {
      if (iface.family === 'IPv4' && !iface.internal && iface.address) {
        if (isPrivateLanIpv4(iface.address)) {
          privateIps.push(iface.address);
        } else {
          otherIps.push(iface.address);
        }
      }
    }
  }

  return [...new Set([...privateIps, ...otherIps])].map((ip) => `http://${ip}:${port}`);
}

export interface ServerBundle {
  fastify: FastifyInstance;
  db: EnderDb;
  auth: AuthService;
  metadata: MetadataService;
  player: PlayerService;
  orchestrator: WindowOrchestrator;
  wsHub: WebSocketHub;
  closeAll: () => Promise<void>;
}

export async function buildServer(options?: {
  dbPath?: string;
  logger?: boolean;
  idleLockMinutes?: number;
  enableSuspendMonitor?: boolean;
}): Promise<ServerBundle> {
  const fastify = Fastify({
    logger: options?.logger ?? false,
  });

  await fastify.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  });

  const db = new EnderDb(options?.dbPath ?? config.dbPath);
  const auth = new AuthService(db, {
    idleLockMinutes: options?.idleLockMinutes,
    enableSuspendMonitor: options?.enableSuspendMonitor,
  });
  const metadata = new MetadataService(db);
  const player = new PlayerService(db);
  const orchestrator = new WindowOrchestrator();

  orchestrator.setStopMpvHandler(async () => {
    await player.stop({ emitStopped: false });
  });

  auth.setPlaybackActiveCheck(() => player.getState().status !== 'idle');
  auth.setOnLockHandler(async () => {
    await player.stop({ emitStopped: false });
    await orchestrator.closeExternalAppsAndFocusHome();
  });

  player.on('stopped', () => {
    if (orchestrator.getActiveApp() === 'mpv') {
      void orchestrator.switchApp('enderstv');
    }
  });

  // Public Auth Routes & Health Status
  registerAuthRoutes(fastify, auth);

  fastify.get('/api/health', async () => {
    return {
      ok: true,
      service: 'enderstv-server',
      arch: process.arch,
      platform: process.platform,
      locked: auth.isLocked(),
      activeApp: orchestrator.getActiveApp(),
      player: player.getState(),
      lanUrls: getLanUrls(config.port),
      timestamp: Date.now(),
    };
  });

  // Protected API Scope (423 Locked when locked; Bearer sessionToken required for mutations)
  const requireUnlocked = createRequireUnlockedHook(auth);
  await fastify.register(async (protectedApp) => {
    protectedApp.addHook('preHandler', requireUnlocked);

    // Metadata & Discovery
    protectedApp.get('/api/catalog/home', async () => {
      return metadata.getHomeCatalog();
    });

    protectedApp.get<{ Querystring: { q?: string } }>('/api/search', async (request, reply) => {
      const query = request.query.q ?? '';
      if (!query.trim()) {
        return reply.code(400).send({ error: 'Query parameter "q" is required' });
      }
      return metadata.search(query);
    });

    protectedApp.get<{ Params: { type: string; id: string } }>(
      '/api/details/:type/:id',
      async (request, reply) => {
        try {
          return await metadata.getDetails(request.params.type, request.params.id);
        } catch (err) {
          return reply.code(404).send({ error: (err as Error).message });
        }
      },
    );

    protectedApp.get('/api/livetv', async () => {
      return metadata.getLiveTv();
    });

    // Watchlist (SQLite my_list)
    protectedApp.get('/api/watchlist', async () => {
      return { items: db.getWatchlist() };
    });

    protectedApp.post<{
      Body: { mediaId?: string; mediaType?: string; metadata?: Record<string, unknown> };
    }>('/api/watchlist', async (request, reply) => {
      const { mediaId, mediaType, metadata: itemMeta } = request.body ?? {};
      if (!mediaId || !mediaType) {
        return reply.code(400).send({ error: 'mediaId and mediaType are required' });
      }
      const record = db.addToWatchlist(mediaId, mediaType, itemMeta ?? {});
      return reply.code(201).send({ item: record });
    });

    protectedApp.delete<{ Params: { id: string } }>('/api/watchlist/:id', async (request, reply) => {
      const removed = db.removeFromWatchlist(decodeURIComponent(request.params.id));
      if (!removed) {
        return reply.code(404).send({ error: 'Item not found in watchlist' });
      }
      return { ok: true, mediaId: request.params.id };
    });

    // Watch Progress (SQLite watch_progress)
    protectedApp.get<{ Querystring: { includeCompleted?: string } }>(
      '/api/progress',
      async (request) => {
        const includeCompleted = request.query.includeCompleted === 'true';
        return { items: db.getWatchProgress({ includeCompleted }) };
      },
    );

    protectedApp.post<{
      Body: {
        mediaId?: string;
        season?: number;
        episode?: number;
        positionSec?: number;
        durationSec?: number;
      };
    }>('/api/progress', async (request, reply) => {
      const body = request.body ?? {};
      if (
        !body.mediaId ||
        typeof body.positionSec !== 'number' ||
        typeof body.durationSec !== 'number'
      ) {
        return reply
          .code(400)
          .send({ error: 'mediaId, positionSec, and durationSec are required' });
      }
      const saved = db.upsertWatchProgress({
        mediaId: body.mediaId,
        season: body.season,
        episode: body.episode,
        positionSec: body.positionSec,
        durationSec: body.durationSec,
      });
      return { item: saved };
    });

    // Stremio Stream Resolver
    protectedApp.get<{ Params: { type: string; imdbId: string } }>(
      '/api/streams/:type/:imdbId',
      async (request) => {
        return player.resolveStreams(request.params.type, request.params.imdbId);
      },
    );

    protectedApp.get<{ Params: { type: string; imdbId: string; season: string; episode: string } }>(
      '/api/streams/:type/:imdbId/:season/:episode',
      async (request, reply) => {
        const season = Number.parseInt(request.params.season, 10);
        const episode = Number.parseInt(request.params.episode, 10);
        if (!Number.isFinite(season) || !Number.isFinite(episode)) {
          return reply.code(400).send({ error: 'season and episode must be integers' });
        }
        return player.resolveStreams(request.params.type, request.params.imdbId, season, episode);
      },
    );

    // Playback Bridge (mpv + Torrent Ring Buffer)
    protectedApp.post<{ Body: PlayRequest }>('/api/play', async (request, reply) => {
      const body = request.body;
      if (!body?.mediaId || !body?.title || (!body.url && !body.infoHash)) {
        return reply
          .code(400)
          .send({ error: 'mediaId, title, and either url or infoHash are required' });
      }

      try {
        orchestrator.markActiveApp('mpv');
        const state = await player.play(body);
        return { ok: true, state };
      } catch (err) {
        orchestrator.markActiveApp('enderstv');
        return reply.code(500).send({ error: (err as Error).message });
      }
    });

    protectedApp.post<{
      Body: {
        command:
          | 'pause'
          | 'play'
          | 'togglePause'
          | 'seek'
          | 'cycleSubtitle'
          | 'cycleAudio'
          | 'setVolume'
          | 'stop';
        value?: number;
        mode?: 'relative' | 'absolute';
      };
    }>('/api/player/command', async (request, reply) => {
      const { command, value, mode } = request.body ?? {};
      if (!command) {
        return reply.code(400).send({ error: 'command is required' });
      }

      try {
        if (command === 'pause') return { state: await player.pause() };
        if (command === 'play') return { state: await player.setPaused(false) };
        if (command === 'togglePause') return { state: await player.togglePause() };
        if (command === 'seek') return { state: await player.seek(value ?? 10, mode ?? 'relative') };
        if (command === 'cycleSubtitle') {
          await player.cycleSubtitle();
          return { state: player.getState() };
        }
        if (command === 'cycleAudio') {
          await player.cycleAudio();
          return { state: player.getState() };
        }
        if (command === 'setVolume') return { state: await player.setVolume(value ?? 100) };
        if (command === 'stop') return { state: await player.stop() };
        return reply.code(400).send({ error: `Unsupported player command "${String(command)}"` });
      } catch (err) {
        return reply.code(409).send({ error: (err as Error).message });
      }
    });

    // Multi-App Window Orchestrator & IR
    protectedApp.get('/api/apps/status', async () => {
      return {
        activeApp: orchestrator.getActiveApp(),
        player: player.getState(),
      };
    });

    protectedApp.post<{ Body: { app?: AppId } }>('/api/apps/switch', async (request, reply) => {
      const app = request.body?.app;
      if (!app || !['enderstv', 'youtube', 'spotify', 'mpv'].includes(app)) {
        return reply.code(400).send({
          error: 'app must be one of "enderstv", "youtube", "spotify", or "mpv"',
        });
      }
      return orchestrator.switchApp(app);
    });

    protectedApp.post<{ Body: { command?: string } }>('/api/ir', async (request, reply) => {
      const command = request.body?.command;
      if (!command) {
        return reply.code(400).send({ error: 'command is required' });
      }
      return orchestrator.sendIrCommand(command);
    });
  });

  // Serve built React 19 frontend from ../dist when available
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const frontendDistDir = path.resolve(__dirname, '..', '..', 'dist');
  const frontendIndex = path.join(frontendDistDir, 'index.html');

  if (fs.existsSync(frontendIndex)) {
    await fastify.register(fastifyStatic, {
      root: frontendDistDir,
      prefix: '/',
      wildcard: false,
    });

    fastify.setNotFoundHandler((request, reply) => {
      if (
        request.method === 'GET' &&
        !request.url.startsWith('/api/') &&
        !request.url.startsWith('/ws')
      ) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Route not found' });
    });
  }

  // Attach WebSocket Remote Hub at /ws on the underlying Node HTTP server
  const wsHub = attachWebSocketHub(fastify.server, { player, orchestrator, auth });

  const closeAll = async () => {
    auth.close();
    await player.shutdown();
    await wsHub.close();
    await fastify.close();
    db.close();
  };

  return { fastify, db, auth, metadata, player, orchestrator, wsHub, closeAll };
}

async function main(): Promise<void> {
  const bundle = await buildServer({ logger: true });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    bundle.fastify.log.info(`Received ${signal}, shutting down endersTV server...`);
    try {
      await bundle.closeAll();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await bundle.fastify.listen({ port: config.port, host: config.host });
}

const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  main().catch((err) => {
    console.error('Fatal error starting endersTV server:', err);
    process.exit(1);
  });
}
