import { ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import { EnderDb, type PublicUser } from '../db.js';

const PIN_RE = /^\d{4}$/;
const MAX_FAILED_ATTEMPTS = 5;
const COOLDOWN_MS = 60_000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export function isValidPinFormat(pin: unknown): pin is string {
  return typeof pin === 'string' && PIN_RE.test(pin);
}

export function hashPin(pin: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPin(pin: string, storedHash: string, storedSalt: string): boolean {
  if (!pin || !storedHash || !storedSalt) return false;
  try {
    const derived = crypto.scryptSync(pin, storedSalt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

interface RateLimitEntry {
  failures: number;
  cooldownUntil: number;
}

export type UnlockResult =
  | {
      ok: true;
      sessionToken: string;
      activeUser: PublicUser;
    }
  | {
      ok: false;
      statusCode: 400 | 401 | 409 | 429;
      error: string;
      remainingAttempts?: number;
      retryAfterSec?: number;
      lockNonce?: string;
    };

export type ChangePinResult =
  | { ok: true }
  | { ok: false; statusCode: 400 | 401 | 404; error: string };

export interface AuthStatusSnapshot {
  locked: boolean;
  activeUser: PublicUser | null;
  lockNonce: string;
  users: PublicUser[];
}

export interface AuthStateEvent {
  locked: boolean;
  activeUser: PublicUser | null;
  lockNonce: string;
  reason?: string;
}

export interface AuthServiceOptions {
  idleLockMinutes?: number;
  enableSuspendMonitor?: boolean;
}

export class AuthService extends EventEmitter {
  private readonly signingKey = crypto.randomBytes(32);
  private readonly rateLimits = new Map<string, RateLimitEntry>();
  private readonly idleLockMinutes: number;

  private locked = true;
  private activeUser: PublicUser | null = null;
  private unlockToken: string | null = null;
  private lockNonce: string = crypto.randomBytes(16).toString('base64url');

  private idleTimer: NodeJS.Timeout | null = null;
  private dbusProc: ChildProcess | null = null;
  private onLockHandler: (() => Promise<void>) | null = null;
  private playbackActiveCheck: (() => boolean) | null = null;

  constructor(
    private readonly db: EnderDb,
    options: AuthServiceOptions = {},
  ) {
    super();
    this.idleLockMinutes =
      options.idleLockMinutes !== undefined ? options.idleLockMinutes : config.idleLockMinutes;

    this.seedDefaultUsers();

    if (options.enableSuspendMonitor !== false) {
      this.startSuspendMonitor();
    }
  }

  private seedDefaultUsers(): void {
    if (this.db.countUsers() > 0) return;

    const now = Date.now();
    const defaultPin = isValidPinFormat(config.defaultUserPin) ? config.defaultUserPin : '1234';
    const primaryCreds = hashPin(defaultPin);
    this.db.createUser({
      id: 'ender',
      name: config.defaultUserName || 'Ender',
      avatar_accent: 'iris',
      pin_hash: primaryCreds.hash,
      pin_salt: primaryCreds.salt,
      created_at: now,
    });

    if (config.guestUserName) {
      const guestPin = isValidPinFormat(config.guestUserPin) ? config.guestUserPin : '0000';
      const guestCreds = hashPin(guestPin);
      this.db.createUser({
        id: 'guest',
        name: config.guestUserName,
        avatar_accent: 'cyan',
        pin_hash: guestCreds.hash,
        pin_salt: guestCreds.salt,
        created_at: now + 1,
      });
    }
  }

  setOnLockHandler(handler: () => Promise<void>): void {
    this.onLockHandler = handler;
  }

  setPlaybackActiveCheck(checker: () => boolean): void {
    this.playbackActiveCheck = checker;
  }

  isLocked(): boolean {
    return this.locked;
  }

  getActiveUser(): PublicUser | null {
    return this.activeUser ? { ...this.activeUser } : null;
  }

  getLockNonce(): string {
    return this.lockNonce;
  }

  getUnlockToken(): string | null {
    return this.locked ? null : this.unlockToken;
  }

  getStatus(): AuthStatusSnapshot {
    return {
      locked: this.locked,
      activeUser: this.getActiveUser(),
      lockNonce: this.lockNonce,
      users: this.db.getUsers(),
    };
  }

  private generateSessionToken(): string {
    const rawId = crypto.randomBytes(24).toString('base64url');
    const sig = crypto.createHmac('sha256', this.signingKey).update(rawId).digest('base64url');
    return `${rawId}.${sig}`;
  }

  private verifySignature(token: string): boolean {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
    const expectedSig = crypto
      .createHmac('sha256', this.signingKey)
      .update(parts[0])
      .digest('base64url');
    const providedBuf = Buffer.from(parts[1], 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (providedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
  }

  verifySessionToken(token: string | undefined): PublicUser | null {
    if (this.locked || !token) return null;
    if (!this.verifySignature(token)) return null;

    if (this.unlockToken && token === this.unlockToken && this.activeUser) {
      return this.getActiveUser();
    }

    const session = this.db.getActiveSession(sha256Hex(token));
    if (!session) return null;

    if (this.activeUser && this.activeUser.id === session.userId) {
      return this.getActiveUser();
    }

    const userRow = this.db.getUserById(session.userId);
    if (!userRow) return null;
    return {
      id: userRow.id,
      name: userRow.name,
      avatar_accent: userRow.avatar_accent,
    };
  }

  private checkRateLimit(keys: string[]): { blocked: boolean; retryAfterSec: number } {
    const now = Date.now();
    let maxCooldownUntil = 0;

    for (const key of keys) {
      const entry = this.rateLimits.get(key);
      if (!entry) continue;
      if (entry.cooldownUntil > now) {
        maxCooldownUntil = Math.max(maxCooldownUntil, entry.cooldownUntil);
      } else if (entry.cooldownUntil > 0 && entry.cooldownUntil <= now) {
        this.rateLimits.delete(key);
      }
    }

    if (maxCooldownUntil > now) {
      return {
        blocked: true,
        retryAfterSec: Math.max(1, Math.ceil((maxCooldownUntil - now) / 1000)),
      };
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  private recordFailure(keys: string[]): { remainingAttempts: number; retryAfterSec?: number } {
    const now = Date.now();
    let maxFailures = 0;

    for (const key of keys) {
      const existing = this.rateLimits.get(key);
      const nextFailures =
        existing && existing.cooldownUntil <= now ? existing.failures + 1 : 1;
      const cooldownUntil = nextFailures >= MAX_FAILED_ATTEMPTS ? now + COOLDOWN_MS : 0;
      this.rateLimits.set(key, { failures: nextFailures, cooldownUntil });
      maxFailures = Math.max(maxFailures, nextFailures);
    }

    const remainingAttempts = Math.max(0, MAX_FAILED_ATTEMPTS - maxFailures);
    return remainingAttempts === 0
      ? { remainingAttempts: 0, retryAfterSec: Math.ceil(COOLDOWN_MS / 1000) }
      : { remainingAttempts };
  }

  private clearRateLimits(keys: string[]): void {
    for (const key of keys) {
      this.rateLimits.delete(key);
    }
  }

  unlock(input: {
    userId?: string;
    pin?: string;
    lockNonce?: string;
    ip?: string;
  }): UnlockResult {
    const userId = input.userId?.trim() ?? '';
    const pin = input.pin?.trim() ?? '';
    const ip = input.ip?.trim() || 'unknown';
    const limitKeys = [`${ip}:${userId || 'anon'}`, `${ip}:*`];

    const rateState = this.checkRateLimit(limitKeys);
    if (rateState.blocked) {
      return {
        ok: false,
        statusCode: 429,
        error: `Too many failed attempts. Try again in ${rateState.retryAfterSec}s.`,
        retryAfterSec: rateState.retryAfterSec,
        remainingAttempts: 0,
      };
    }

    if (!input.lockNonce || input.lockNonce !== this.lockNonce) {
      return {
        ok: false,
        statusCode: 409,
        error: 'Lock challenge expired. Scan the current TV QR code to continue.',
        lockNonce: this.lockNonce,
      };
    }

    if (!userId || !isValidPinFormat(pin)) {
      const failInfo = this.recordFailure(limitKeys);
      return {
        ok: false,
        statusCode: failInfo.retryAfterSec ? 429 : 400,
        error: 'Select a profile and enter a 4-digit PIN.',
        ...failInfo,
      };
    }

    const userRow = this.db.getUserById(userId);
    if (!userRow || !verifyPin(pin, userRow.pin_hash, userRow.pin_salt)) {
      const failInfo = this.recordFailure(limitKeys);
      return {
        ok: false,
        statusCode: failInfo.retryAfterSec ? 429 : 401,
        error: failInfo.retryAfterSec
          ? `Too many failed attempts. Locked out for ${failInfo.retryAfterSec}s.`
          : `Incorrect PIN (${failInfo.remainingAttempts} ${
              failInfo.remainingAttempts === 1 ? 'attempt' : 'attempts'
            } remaining).`,
        ...failInfo,
      };
    }

    this.clearRateLimits(limitKeys);

    const publicUser: PublicUser = {
      id: userRow.id,
      name: userRow.name,
      avatar_accent: userRow.avatar_accent,
    };

    const sessionToken = this.generateSessionToken();
    this.db.createSession(sha256Hex(sessionToken), publicUser.id, Date.now() + SESSION_TTL_MS);

    this.locked = false;
    this.activeUser = publicUser;
    this.unlockToken = sessionToken;
    this.touchActivity();

    this.emit('authState', {
      locked: false,
      activeUser: this.getActiveUser(),
      lockNonce: this.lockNonce,
      reason: 'unlock',
    } satisfies AuthStateEvent);

    return {
      ok: true,
      sessionToken,
      activeUser: publicUser,
    };
  }

  async lock(reason = 'manual'): Promise<void> {
    this.clearIdleTimer();
    this.locked = true;
    this.activeUser = null;
    this.unlockToken = null;
    this.lockNonce = crypto.randomBytes(16).toString('base64url');
    this.db.revokeAllSessions();

    if (this.onLockHandler) {
      await this.onLockHandler().catch(() => {});
    }

    this.emit('authState', {
      locked: true,
      activeUser: null,
      lockNonce: this.lockNonce,
      reason,
    } satisfies AuthStateEvent);
  }

  changePin(input: {
    userId: string;
    currentPin?: string;
    newPin?: string;
  }): ChangePinResult {
    const currentPin = input.currentPin?.trim() ?? '';
    const newPin = input.newPin?.trim() ?? '';

    if (!isValidPinFormat(currentPin) || !isValidPinFormat(newPin)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Both current and new PIN must be 4 digits.',
      };
    }

    const userRow = this.db.getUserById(input.userId);
    if (!userRow) {
      return { ok: false, statusCode: 404, error: 'User profile not found.' };
    }

    if (!verifyPin(currentPin, userRow.pin_hash, userRow.pin_salt)) {
      return { ok: false, statusCode: 401, error: 'Current PIN is incorrect.' };
    }

    const next = hashPin(newPin);
    this.db.updateUserPin(userRow.id, next.hash, next.salt);
    return { ok: true };
  }

  touchActivity(): void {
    this.clearIdleTimer();
    if (this.locked || this.idleLockMinutes <= 0) return;

    const timeoutMs = this.idleLockMinutes * 60_000;
    this.idleTimer = setTimeout(() => {
      if (this.locked) return;
      if (this.playbackActiveCheck?.()) {
        this.touchActivity();
        return;
      }
      void this.lock('idle');
    }, timeoutMs);
    this.idleTimer.unref();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private startSuspendMonitor(): void {
    if (process.platform !== 'linux') return;

    try {
      const child = spawn(
        'dbus-monitor',
        [
          '--system',
          "type='signal',interface='org.freedesktop.login1.Manager',member='PrepareForSleep'",
        ],
        {
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );

      let sawPrepareForSleep = false;
      let buffer = '';

      child.stdout?.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let idx = buffer.indexOf('\n');
        while (idx >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);

          if (line.includes('member=PrepareForSleep')) {
            sawPrepareForSleep = true;
          } else if (sawPrepareForSleep && line.includes('boolean false')) {
            sawPrepareForSleep = false;
            void this.lock('resume');
          } else if (sawPrepareForSleep && line.includes('boolean true')) {
            sawPrepareForSleep = false;
          }

          idx = buffer.indexOf('\n');
        }
      });

      child.on('error', () => {
        this.dbusProc = null;
      });
      child.unref();
      this.dbusProc = child;
    } catch {
      this.dbusProc = null;
    }
  }

  close(): void {
    this.clearIdleTimer();
    if (this.dbusProc) {
      try {
        this.dbusProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.dbusProc = null;
    }
  }
}
