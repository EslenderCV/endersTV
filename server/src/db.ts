import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

export const TTL_TRENDING_SEARCH_MS = 12 * 60 * 60 * 1000; // 12 hours
export const TTL_DETAILS_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const TTL_LIVE_EPG_MS = 60 * 60 * 1000; // 1 hour

export interface WatchlistRecord {
  mediaId: string;
  mediaType: string;
  metadata: Record<string, unknown>;
  addedAt: number;
}

export interface WatchProgressInput {
  mediaId: string;
  season?: number;
  episode?: number;
  positionSec: number;
  durationSec: number;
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
  metadata?: Record<string, unknown> | null;
}

export interface PublicUser {
  id: string;
  name: string;
  avatar_accent: string;
}

export interface UserRecord extends PublicUser {
  pin_hash: string;
  pin_salt: string;
  created_at: number;
}

export class EnderDb {
  private readonly db: Database.Database;
  private readonly inflight = new Map<string, Promise<unknown>>();
  private purgeTimer: NodeJS.Timeout | null = null;

  constructor(dbPath: string = config.dbPath) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');

    this.initSchema();
    this.purgeExpiredCache();

    // Periodically clean expired cache entries without holding the event loop open
    this.purgeTimer = setInterval(() => {
      try {
        this.purgeExpiredCache();
      } catch {
        // ignore if DB already closing
      }
    }, 30 * 60 * 1000);
    this.purgeTimer.unref();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS api_cache (
        cache_key TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_api_cache_expires_at
        ON api_cache (expires_at);

      CREATE TABLE IF NOT EXISTS my_list (
        media_id TEXT PRIMARY KEY,
        media_type TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        added_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS watch_progress (
        media_id TEXT NOT NULL,
        season INTEGER NOT NULL DEFAULT 0,
        episode INTEGER NOT NULL DEFAULT 0,
        position_sec REAL NOT NULL,
        duration_sec REAL NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (media_id, season, episode)
      );

      CREATE INDEX IF NOT EXISTS idx_watch_progress_updated_at
        ON watch_progress (updated_at DESC);

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        avatar_accent TEXT NOT NULL,
        pin_hash TEXT NOT NULL,
        pin_salt TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_user_id
        ON sessions (user_id);
    `);
  }

  getCache<T>(key: string): T | null {
    const now = Date.now();
    const row = this.db
      .prepare('SELECT payload, expires_at FROM api_cache WHERE cache_key = ?')
      .get(key) as { payload: string; expires_at: number } | undefined;

    if (!row) return null;
    if (row.expires_at <= now) {
      this.db.prepare('DELETE FROM api_cache WHERE cache_key = ?').run(key);
      return null;
    }

    try {
      return JSON.parse(row.payload) as T;
    } catch {
      return null;
    }
  }

  setCache<T>(key: string, payload: T, ttlMs: number): void {
    const expiresAt = Date.now() + Math.max(0, ttlMs);
    this.db
      .prepare(
        `INSERT INTO api_cache (cache_key, payload, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           payload = excluded.payload,
           expires_at = excluded.expires_at`,
      )
      .run(key, JSON.stringify(payload), expiresAt);
  }

  purgeExpiredCache(): number {
    const info = this.db
      .prepare('DELETE FROM api_cache WHERE expires_at <= ?')
      .run(Date.now());
    return info.changes;
  }

  async withCache<T>(key: string, ttlMs: number, fetcher: () => Promise<T>): Promise<T> {
    const cached = this.getCache<T>(key);
    if (cached !== null) {
      return cached;
    }

    const existing = this.inflight.get(key) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }

    const promise = (async () => {
      try {
        const value = await fetcher();
        this.setCache(key, value, ttlMs);
        return value;
      } finally {
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, promise);
    return promise;
  }

  getWatchlist(): WatchlistRecord[] {
    const rows = this.db
      .prepare('SELECT media_id, media_type, metadata_json, added_at FROM my_list ORDER BY added_at DESC')
      .all() as Array<{
      media_id: string;
      media_type: string;
      metadata_json: string;
      added_at: number;
    }>;

    return rows.map((row) => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(row.metadata_json) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      return {
        mediaId: row.media_id,
        mediaType: row.media_type,
        metadata: parsed,
        addedAt: row.added_at,
      };
    });
  }

  addToWatchlist(
    mediaId: string,
    mediaType: string,
    metadata: Record<string, unknown> = {},
  ): WatchlistRecord {
    const addedAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO my_list (media_id, media_type, metadata_json, added_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(media_id) DO UPDATE SET
           media_type = excluded.media_type,
           metadata_json = excluded.metadata_json,
           added_at = excluded.added_at`,
      )
      .run(mediaId, mediaType, JSON.stringify(metadata), addedAt);

    return { mediaId, mediaType, metadata, addedAt };
  }

  removeFromWatchlist(mediaId: string): boolean {
    const info = this.db.prepare('DELETE FROM my_list WHERE media_id = ?').run(mediaId);
    return info.changes > 0;
  }

  upsertWatchProgress(input: WatchProgressInput): WatchProgressRecord {
    const season = Math.max(0, Math.floor(input.season ?? 0));
    const episode = Math.max(0, Math.floor(input.episode ?? 0));
    const durationSec = Math.max(0, Number(input.durationSec) || 0);
    const rawPos = Math.max(0, Number(input.positionSec) || 0);
    const ratio = durationSec > 0 ? rawPos / durationSec : 0;
    const completed = durationSec > 0 && ratio >= 0.9;
    const positionSec = completed ? durationSec : rawPos;
    const percent =
      durationSec > 0 ? Math.min(100, Math.round((positionSec / durationSec) * 100)) : 0;
    const updatedAt = Date.now();

    this.db
      .prepare(
        `INSERT INTO watch_progress (media_id, season, episode, position_sec, duration_sec, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(media_id, season, episode) DO UPDATE SET
           position_sec = excluded.position_sec,
           duration_sec = excluded.duration_sec,
           updated_at = excluded.updated_at`,
      )
      .run(input.mediaId, season, episode, positionSec, durationSec, updatedAt);

    return {
      mediaId: input.mediaId,
      season,
      episode,
      positionSec,
      durationSec,
      percent,
      completed,
      updatedAt,
    };
  }

  getWatchProgress(options?: { includeCompleted?: boolean }): WatchProgressRecord[] {
    const includeCompleted = options?.includeCompleted ?? false;
    const rows = this.db
      .prepare(
        `SELECT wp.media_id, wp.season, wp.episode, wp.position_sec, wp.duration_sec, wp.updated_at,
                ml.metadata_json AS watchlist_meta
         FROM watch_progress wp
         LEFT JOIN my_list ml ON ml.media_id = wp.media_id
         ORDER BY wp.updated_at DESC`,
      )
      .all() as Array<{
      media_id: string;
      season: number;
      episode: number;
      position_sec: number;
      duration_sec: number;
      updated_at: number;
      watchlist_meta: string | null;
    }>;

    const records: WatchProgressRecord[] = [];
    for (const row of rows) {
      const ratio = row.duration_sec > 0 ? row.position_sec / row.duration_sec : 0;
      const completed = row.duration_sec > 0 && ratio >= 0.9;
      if (!includeCompleted && completed) {
        continue;
      }

      let metadata: Record<string, unknown> | null = null;
      if (row.watchlist_meta) {
        try {
          metadata = JSON.parse(row.watchlist_meta) as Record<string, unknown>;
        } catch {
          metadata = null;
        }
      }

      records.push({
        mediaId: row.media_id,
        season: row.season,
        episode: row.episode,
        positionSec: row.position_sec,
        durationSec: row.duration_sec,
        percent:
          row.duration_sec > 0
            ? Math.min(100, Math.round((row.position_sec / row.duration_sec) * 100))
            : 0,
        completed,
        updatedAt: row.updated_at,
        metadata,
      });
    }

    return records;
  }

  getResumePosition(mediaId: string, season = 0, episode = 0): number {
    const row = this.db
      .prepare(
        `SELECT position_sec, duration_sec
         FROM watch_progress
         WHERE media_id = ? AND season = ? AND episode = ?`,
      )
      .get(mediaId, Math.max(0, season), Math.max(0, episode)) as
      | { position_sec: number; duration_sec: number }
      | undefined;

    if (!row) return 0;
    if (row.position_sec <= 5) return 0;
    if (row.duration_sec > 0 && row.position_sec >= 0.9 * row.duration_sec) return 0;
    return Math.floor(row.position_sec);
  }

  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    return row.cnt;
  }

  getUsers(): PublicUser[] {
    return this.db
      .prepare('SELECT id, name, avatar_accent FROM users ORDER BY created_at ASC, name ASC')
      .all() as PublicUser[];
  }

  getUserById(id: string): UserRecord | null {
    const row = this.db
      .prepare(
        'SELECT id, name, avatar_accent, pin_hash, pin_salt, created_at FROM users WHERE id = ?',
      )
      .get(id) as UserRecord | undefined;
    return row ?? null;
  }

  createUser(user: UserRecord): PublicUser {
    this.db
      .prepare(
        `INSERT INTO users (id, name, avatar_accent, pin_hash, pin_salt, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        user.id,
        user.name,
        user.avatar_accent,
        user.pin_hash,
        user.pin_salt,
        user.created_at,
      );
    return {
      id: user.id,
      name: user.name,
      avatar_accent: user.avatar_accent,
    };
  }

  updateUserPin(id: string, pinHash: string, pinSalt: string): boolean {
    const info = this.db
      .prepare('UPDATE users SET pin_hash = ?, pin_salt = ? WHERE id = ?')
      .run(pinHash, pinSalt, id);
    return info.changes > 0;
  }

  createSession(tokenHash: string, userId: string, expiresAt: number): void {
    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL)`,
      )
      .run(tokenHash, userId, Date.now(), expiresAt);
  }

  getActiveSession(tokenHash: string): { userId: string; expiresAt: number } | null {
    const now = Date.now();
    const row = this.db
      .prepare(
        `SELECT user_id, expires_at
         FROM sessions
         WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
      )
      .get(tokenHash, now) as { user_id: string; expires_at: number } | undefined;
    if (!row) return null;
    return { userId: row.user_id, expiresAt: row.expires_at };
  }

  revokeAllSessions(): void {
    this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL')
      .run(Date.now());
  }

  close(): void {
    if (this.purgeTimer) {
      clearInterval(this.purgeTimer);
      this.purgeTimer = null;
    }
    this.db.close();
  }
}
