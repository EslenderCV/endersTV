import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import { EnderDb } from '../db.js';
import { buildServer } from '../index.js';
import { parseM3u, parseXmltvEpg } from '../services/metadata.js';
import { parseStremioStreams } from '../services/player.js';

test('EnderDb caches with TTL, manages my_list, and auto-completes watch_progress >= 90%', async () => {
  const db = new EnderDb(':memory:');
  try {
    // 1. api_cache TTL hit & expiry
    db.setCache('k1', { hello: 'world' }, 5000);
    assert.deepEqual(db.getCache('k1'), { hello: 'world' });

    db.setCache('k-expired', { stale: true }, 10);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(db.getCache('k-expired'), null);

    // 2. my_list CRUD
    db.addToWatchlist('tmdb:movie:101', 'movie', { title: 'Solaris Drift' });
    const list = db.getWatchlist();
    assert.equal(list.length, 1);
    assert.equal(list[0].mediaId, 'tmdb:movie:101');
    assert.equal(db.removeFromWatchlist('tmdb:movie:101'), true);
    assert.equal(db.getWatchlist().length, 0);

    // 3. watch_progress Continue Watching + >=90% completion rule
    const p1 = db.upsertWatchProgress({
      mediaId: 'tmdb:movie:202',
      positionSec: 1200,
      durationSec: 3600,
    });
    assert.equal(p1.completed, false);
    assert.equal(db.getResumePosition('tmdb:movie:202'), 1200);
    assert.equal(db.getWatchProgress().length, 1);

    const p2 = db.upsertWatchProgress({
      mediaId: 'tmdb:movie:202',
      positionSec: 3300, // 91.6%
      durationSec: 3600,
    });
    assert.equal(p2.completed, true);
    assert.equal(p2.positionSec, 3600);
    // Completed items excluded from Continue Watching by default
    assert.equal(db.getWatchProgress().length, 0);
    assert.equal(db.getWatchProgress({ includeCompleted: true }).length, 1);
    assert.equal(db.getResumePosition('tmdb:movie:202'), 0);
  } finally {
    db.close();
  }
});

test('parseM3u and parseXmltvEpg parse playlists and programme schedules', () => {
  const m3u = [
    '#EXTM3U url-tvg="https://example.com/epg.xml"',
    '#EXTINF:-1 tvg-id="SciFi.us" tvg-logo="https://img.test/sf.png" group-title="Sci-Fi",enders Sci-Fi HD',
    'https://stream.test/scifi/index.m3u8',
    '#EXTINF:-1 tvg-id="News.us" group-title="News",World News 24',
    'https://stream.test/news/index.m3u8',
  ].join('\n');

  const parsed = parseM3u(m3u, 50);
  assert.equal(parsed.epgUrl, 'https://example.com/epg.xml');
  assert.equal(parsed.channels.length, 2);
  assert.equal(parsed.channels[0].tvgId, 'SciFi.us');
  assert.equal(parsed.channels[0].category, 'Sci-Fi');

  const xmltv = `<?xml version="1.0" encoding="UTF-8"?>
  <tv>
    <programme start="20261204180000 +0000" stop="20261204200000 +0000" channel="SciFi.us">
      <title>Solaris Drift</title>
      <desc>Orbital acoustic feature.</desc>
    </programme>
  </tv>`;

  const epg = parseXmltvEpg(xmltv);
  const progs = epg.get('SciFi.us');
  assert.ok(progs && progs.length === 1);
  assert.equal(progs[0].title, 'Solaris Drift');
});

test('parseStremioStreams normalizes and sorts streams by quality and source type', () => {
  const streams = parseStremioStreams(
    [
      {
        name: 'Addon\n720p',
        title: 'Movie.720p.WEB-DL 👤 200 💾 1.4 GB',
        infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
      {
        name: 'Addon\n4K',
        title: 'Movie.2160p.REMUX 👤 45 💾 24.5 GB',
        infoHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
      {
        name: 'Direct\n2160p',
        title: 'Movie.4K.Direct 💾 12.0 GB',
        url: 'https://cdn.example.com/movie-4k.mkv',
      },
    ],
    'torrentio.test',
  );

  assert.equal(streams.length, 3);
  assert.equal(streams[0].kind, 'http');
  assert.equal(streams[0].resolution, '2160p');
  assert.equal(streams[1].infoHash, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(streams[2].resolution, '720p');
});

test('Fastify REST API and WebSocket /ws hub enforce TV lock, PIN unlock, rate limits, and DPAD routing', async () => {
  const bundle = await buildServer({
    dbPath: ':memory:',
    logger: false,
    idleLockMinutes: 0,
    enableSuspendMonitor: false,
  });
  try {
    const address = await bundle.fastify.listen({ port: 0, host: '127.0.0.1' });
    const baseUrl = address;
    const wsBase = baseUrl.replace(/^http/, 'ws');

    // Public health + auth status while locked
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      locked: boolean;
      activeApp: string;
      lanUrls: string[];
    };
    assert.equal(health.ok, true);
    assert.equal(health.locked, true);
    assert.equal(health.activeApp, 'enderstv');
    assert.ok(Array.isArray(health.lanUrls));

    const statusRes = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as {
      locked: boolean;
      activeUser: unknown;
      lockNonce: string;
      users: Array<Record<string, unknown>>;
    };
    assert.equal(statusJson.locked, true);
    assert.equal(statusJson.activeUser, null);
    assert.ok(statusJson.lockNonce.length > 0);
    assert.ok(statusJson.users.length >= 2);
    assert.equal('pin_hash' in statusJson.users[0], false);
    assert.equal('pin_salt' in statusJson.users[0], false);

    // Protected endpoints return 423 Locked before unlock
    const lockedWatch = await fetch(`${baseUrl}/api/watchlist`);
    assert.equal(lockedWatch.status, 423);
    const lockedCatalog = await fetch(`${baseUrl}/api/catalog/home`);
    assert.equal(lockedCatalog.status, 423);

    // WebSocket TV + Remote connection while locked
    const tvWs = new WebSocket(`${wsBase}/ws?role=tv`);
    const remoteWs = new WebSocket(`${wsBase}/ws?role=remote`);

    const tvMessages: Array<Record<string, unknown>> = [];
    const remoteMessages: Array<Record<string, unknown>> = [];

    tvWs.on('message', (buf) => tvMessages.push(JSON.parse(buf.toString('utf8'))));
    remoteWs.on('message', (buf) => remoteMessages.push(JSON.parse(buf.toString('utf8'))));

    await Promise.all([
      new Promise<void>((resolve) => tvWs.once('open', resolve)),
      new Promise<void>((resolve) => remoteWs.once('open', resolve)),
    ]);

    await new Promise((r) => setTimeout(r, 40));
    assert.ok(remoteMessages.some((m) => m.type === 'AUTH_STATE' && m.locked === true));

    // Unauthenticated remote command must be rejected with AUTH_REQUIRED and never reach TV
    remoteWs.send(JSON.stringify({ type: 'DPAD', key: 'RIGHT' }));
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(remoteMessages.some((m) => m.type === 'AUTH_REQUIRED'));
    assert.equal(tvMessages.some((m) => m.type === 'DPAD'), false);

    // Wrong lockNonce returns 409
    const staleRes = await fetch(`${baseUrl}/api/auth/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'ender', pin: '1234', lockNonce: 'stale-nonce' }),
    });
    assert.equal(staleRes.status, 409);

    // Rate limiting: 5 bad PINs trigger 429 cooldown
    for (let i = 1; i <= 4; i += 1) {
      const badRes = await fetch(`${baseUrl}/api/auth/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: 'guest',
          pin: '9999',
          lockNonce: statusJson.lockNonce,
        }),
      });
      assert.equal(badRes.status, 401);
    }
    // 5 bad PINs trigger 429 cooldown
    const fifthBadRes = await fetch(`${baseUrl}/api/auth/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 'guest',
        pin: '9999',
        lockNonce: statusJson.lockNonce,
      }),
    });
    assert.equal(fifthBadRes.status, 429);

    tvWs.close();
    remoteWs.close();
  } finally {
    await bundle.closeAll();
  }
});

test('Unlock issues sessionToken, authenticates REST + WS DPAD, changes PIN, and re-locks', async () => {
  const bundle = await buildServer({
    dbPath: ':memory:',
    logger: false,
    idleLockMinutes: 0,
    enableSuspendMonitor: false,
  });
  try {
    const address = await bundle.fastify.listen({ port: 0, host: '127.0.0.1' });
    const baseUrl = address;
    const wsBase = baseUrl.replace(/^http/, 'ws');

    const statusRes = await fetch(`${baseUrl}/api/auth/status`);
    const statusJson = (await statusRes.json()) as { lockNonce: string };

    const tvWs = new WebSocket(`${wsBase}/ws?role=tv`);
    const remoteWs = new WebSocket(`${wsBase}/ws?role=remote`);
    const tvMessages: Array<Record<string, unknown>> = [];
    const remoteMessages: Array<Record<string, unknown>> = [];
    tvWs.on('message', (buf) => tvMessages.push(JSON.parse(buf.toString('utf8'))));
    remoteWs.on('message', (buf) => remoteMessages.push(JSON.parse(buf.toString('utf8'))));

    await Promise.all([
      new Promise<void>((resolve) => tvWs.once('open', resolve)),
      new Promise<void>((resolve) => remoteWs.once('open', resolve)),
    ]);

    // Unlock with default PIN 1234
    const unlockRes = await fetch(`${baseUrl}/api/auth/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'ender', pin: '1234', lockNonce: statusJson.lockNonce }),
    });
    assert.equal(unlockRes.status, 200);
    const unlockData = (await unlockRes.json()) as {
      sessionToken: string;
      activeUser: { id: string; name: string };
    };
    assert.ok(unlockData.sessionToken.includes('.'));
    assert.equal(unlockData.activeUser.id, 'ender');

    await new Promise((r) => setTimeout(r, 40));
    assert.ok(
      tvMessages.some(
        (m) => m.type === 'AUTH_STATE' && m.locked === false && typeof m.sessionToken === 'string',
      ),
    );
    assert.ok(
      remoteMessages.some(
        (m) => m.type === 'AUTH_STATE' && m.locked === false && m.sessionToken === undefined,
      ),
    );

    // Mutations fail with 401 without Bearer sessionToken, succeed with it
    const unauthWatch = await fetch(`${baseUrl}/api/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mediaId: 'tmdb:movie:555',
        mediaType: 'movie',
        metadata: { title: 'Test Film' },
      }),
    });
    assert.equal(unauthWatch.status, 401);

    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${unlockData.sessionToken}`,
    };

    const postWatch = await fetch(`${baseUrl}/api/watchlist`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        mediaId: 'tmdb:movie:555',
        mediaType: 'movie',
        metadata: { title: 'Test Film' },
      }),
    });
    assert.equal(postWatch.status, 201);

    const getWatch = await fetch(`${baseUrl}/api/watchlist`, { headers: authHeaders });
    assert.equal(getWatch.status, 200);
    const watchData = (await getWatch.json()) as { items: Array<{ mediaId: string }> };
    assert.equal(watchData.items.length, 1);

    const postProgress = await fetch(`${baseUrl}/api/progress`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        mediaId: 'tmdb:movie:555',
        positionSec: 400,
        durationSec: 2000,
      }),
    });
    assert.equal(postProgress.status, 200);

    // Authenticate WebSocket remote -> DPAD routes to TV client
    remoteWs.send(JSON.stringify({ type: 'AUTH', sessionToken: unlockData.sessionToken }));
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(remoteMessages.some((m) => m.type === 'AUTH_OK'));

    remoteWs.send(JSON.stringify({ type: 'DPAD', action: 'RIGHT' }));
    remoteWs.send(JSON.stringify({ type: 'DPAD', key: 'UP' }));
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(tvMessages.some((m) => m.type === 'DPAD' && m.action === 'RIGHT'));
    assert.ok(tvMessages.some((m) => m.type === 'DPAD' && m.action === 'UP' && m.key === 'UP'));

    // Change PIN
    const pinRes = await fetch(`${baseUrl}/api/auth/change-pin`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ currentPin: '1234', newPin: '5678' }),
    });
    assert.equal(pinRes.status, 200);

    // Re-lock -> rotates lockNonce, broadcasts AUTH_STATE, blocks API with 423
    const lockRes = await fetch(`${baseUrl}/api/auth/lock`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${unlockData.sessionToken}` },
    });
    assert.equal(lockRes.status, 200);
    const lockJson = (await lockRes.json()) as { locked: boolean; lockNonce: string };
    assert.equal(lockJson.locked, true);
    assert.notEqual(lockJson.lockNonce, statusJson.lockNonce);

    const postLockWatch = await fetch(`${baseUrl}/api/watchlist`, { headers: authHeaders });
    assert.equal(postLockWatch.status, 423);

    // Verify new PIN 5678 unlocks with the rotated lockNonce
    const relockUnlockRes = await fetch(`${baseUrl}/api/auth/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'ender', pin: '5678', lockNonce: lockJson.lockNonce }),
    });
    assert.equal(relockUnlockRes.status, 200);

    tvWs.close();
    remoteWs.close();
  } finally {
    await bundle.closeAll();
  }
});
