import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ApiError,
  fetchAuthStatus,
  lockTv,
  unlockTv,
  type AppId,
  type DpadAction,
  type PlayerCommandName,
  type PublicUser,
  type StateSyncPayload,
} from '../api/client';
import {
  ArrowBackIcon,
  AudioTrackIcon,
  BackspaceKeyIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CloseIcon,
  HomeIcon,
  LockIcon,
  PauseIcon,
  PlayIcon,
  PrismDeltaLogo,
  SearchIcon,
  SkipBackIcon,
  SkipForwardIcon,
  StopIcon,
  SubtitlesIcon,
  VolumeOffIcon,
  VolumeOnIcon,
} from '../components/Icons';
import { ACCENT_THEMES, type AccentThemeId } from '../data/themes';

const ACCENT_ORDER: AccentThemeId[] = ['iris', 'cyan', 'crimson'];
const ACCENT_STORAGE_KEY = 'enderstv-accent-theme';
const SESSION_TOKEN_STORAGE_KEY = 'enderstv-remote-session-token';

type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting';

interface RemoteSyncState {
  activeApp: AppId;
  status: StateSyncPayload['status'];
  timePos: number;
  duration: number;
  paused: boolean;
  volume: number;
  nowPlaying: StateSyncPayload['nowPlaying'];
  tvConnected: boolean;
}

const INITIAL_SYNC_STATE: RemoteSyncState = {
  activeApp: 'enderstv',
  status: 'idle',
  timePos: 0,
  duration: 0,
  paused: false,
  volume: 100,
  nowPlaying: null,
  tvConnected: false,
};

function readStoredAccent(): AccentThemeId {
  if (typeof window === 'undefined') return 'iris';
  try {
    const saved = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    if (saved === 'iris' || saved === 'cyan' || saved === 'crimson') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'iris';
}

function readStoredSessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(SESSION_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function persistSessionToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      window.localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function readScannedNonce(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('nonce')?.trim() || null;
  } catch {
    return null;
  }
}

function getUserAccentColor(accentKey: string): string {
  if (accentKey in ACCENT_THEMES) {
    return ACCENT_THEMES[accentKey as AccentThemeId].primary;
  }
  return 'var(--accent)';
}

function formatClockTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function triggerHaptic(ms = 15): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // ignore unsupported vibration errors
  }
}

export function RemoteController() {
  const [accentTheme, setAccentTheme] = useState<AccentThemeId>(readStoredAccent);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [wakeLockActive, setWakeLockActive] = useState(false);

  // Auth & Lock states
  const [authLoaded, setAuthLoaded] = useState(false);
  const [tvLocked, setTvLocked] = useState(true);
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [activeUser, setActiveUser] = useState<PublicUser | null>(null);
  const [serverLockNonce, setServerLockNonce] = useState('');
  const [scannedNonce, setScannedNonce] = useState<string | null>(readScannedNonce);
  const [sessionToken, setSessionToken] = useState<string | null>(readStoredSessionToken);
  const [wsAuthenticated, setWsAuthenticated] = useState(false);

  // Step 1 & Step 2 PIN keypad states
  const [selectedUser, setSelectedUser] = useState<PublicUser | null>(null);
  const [pinDigits, setPinDigits] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [shakePin, setShakePin] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [nonceExpiredBanner, setNonceExpiredBanner] = useState(false);

  // Remote Deck & Playback states
  const [remoteState, setRemoteState] = useState<RemoteSyncState>(INITIAL_SYNC_STATE);
  const [searchText, setSearchText] = useState('');
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const [dragVolume, setDragVolume] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const sessionTokenRef = useRef<string | null>(sessionToken);
  const textDebounceRef = useRef<number | null>(null);
  const volumeThrottleRef = useRef<number>(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    sessionTokenRef.current = sessionToken;
  }, [sessionToken]);

  // Apply OLED bioluminescent accent CSS variables & persist choice
  useEffect(() => {
    const theme = ACCENT_THEMES[accentTheme];
    const root = document.documentElement;
    root.style.setProperty('--accent', theme.primary);
    root.style.setProperty('--accent-glow', theme.glow);
    root.style.setProperty('--accent-secondary', theme.secondary);
    try {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, accentTheme);
    } catch {
      // ignore storage errors
    }
  }, [accentTheme]);

  // Keep screen awake with Screen Wake Lock API while /remote is active
  useEffect(() => {
    let released = false;
    let sentinel: WakeLockSentinel | null = null;

    const acquireWakeLock = async () => {
      if (released || document.visibilityState !== 'visible') return;
      const wakeLockApi = (
        navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinel> };
        }
      ).wakeLock;
      if (!wakeLockApi) return;

      try {
        const nextSentinel = await wakeLockApi.request('screen');
        if (released) {
          await nextSentinel.release().catch(() => {});
          return;
        }
        sentinel = nextSentinel;
        setWakeLockActive(true);
        nextSentinel.addEventListener('release', () => {
          if (!released) setWakeLockActive(false);
        });
      } catch {
        setWakeLockActive(false);
      }
    };

    void acquireWakeLock();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void acquireWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, []);

  // Load initial lock state & user list
  const refreshAuthStatus = useCallback(async () => {
    try {
      const status = await fetchAuthStatus();
      setTvLocked(status.locked);
      setActiveUser(status.activeUser);
      setServerLockNonce(status.lockNonce);
      setUsers(status.users);
      if (status.locked) {
        persistSessionToken(null);
        setSessionToken(null);
        setWsAuthenticated(false);
      }
    } catch {
      // WS frames & retries will synchronize when server is reachable
    } finally {
      setAuthLoaded(true);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchAuthStatus()
      .then((status) => {
        if (cancelled) return;
        setTvLocked(status.locked);
        setActiveUser(status.activeUser);
        setServerLockNonce(status.lockNonce);
        setUsers(status.users);
        if (status.locked) {
          persistSessionToken(null);
          setSessionToken(null);
          setWsAuthenticated(false);
        }
      })
      .catch(() => {
        // WS frames & retries will synchronize when server is reachable
      })
      .finally(() => {
        if (!cancelled) {
          setAuthLoaded(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Cooldown timer tick for 429 lockout feedback
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  // Connect to /ws?role=remote with exponential auto-reconnect backoff + AUTH handshake
  useEffect(() => {
    let closedByUnmount = false;
    let reconnectTimer: number | null = null;
    let backoffMs = 1000;

    const connect = () => {
      if (closedByUnmount) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?role=remote`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        setConnectionStatus('reconnecting');
        reconnectTimer = window.setTimeout(connect, backoffMs);
        backoffMs = Math.min(backoffMs * 2, 8000);
        return;
      }

      wsRef.current = ws;

      ws.onopen = () => {
        if (closedByUnmount) return;
        backoffMs = 1000;
        setConnectionStatus('connected');
        if (sessionTokenRef.current) {
          ws.send(JSON.stringify({ type: 'AUTH', sessionToken: sessionTokenRef.current }));
        }
      };

      ws.onmessage = (event) => {
        try {
          const raw = JSON.parse(String(event.data)) as {
            type?: string;
            locked?: boolean;
            activeUser?: PublicUser | null;
            lockNonce?: string;
            message?: string;
            payload?: Partial<StateSyncPayload>;
          } & Partial<StateSyncPayload>;

          if (raw.type === 'AUTH_STATE') {
            const nextLocked = Boolean(raw.locked);
            setTvLocked(nextLocked);
            setActiveUser(raw.activeUser ?? null);
            if (typeof raw.lockNonce === 'string') {
              setServerLockNonce(raw.lockNonce);
            }
            if (nextLocked) {
              persistSessionToken(null);
              setSessionToken(null);
              setWsAuthenticated(false);
              setSelectedUser(null);
              setPinDigits('');
            } else if (sessionTokenRef.current && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'AUTH', sessionToken: sessionTokenRef.current }));
            }
            return;
          }

          if (raw.type === 'AUTH_OK') {
            setWsAuthenticated(true);
            if (raw.activeUser) setActiveUser(raw.activeUser);
            return;
          }

          if (raw.type === 'AUTH_REQUIRED') {
            setWsAuthenticated(false);
            if (typeof raw.lockNonce === 'string') {
              setServerLockNonce(raw.lockNonce);
            }
            if (raw.locked) {
              setTvLocked(true);
              setActiveUser(null);
            }
            persistSessionToken(null);
            setSessionToken(null);
            return;
          }

          if (raw.type === 'STATE_SYNC' || raw.type === 'STATE') {
            const p = raw.payload ?? raw;
            setRemoteState((prev) => ({
              activeApp: p.activeApp ?? prev.activeApp,
              status: p.status ?? prev.status,
              timePos: typeof p.timePos === 'number' ? p.timePos : prev.timePos,
              duration: typeof p.duration === 'number' ? p.duration : prev.duration,
              paused: typeof p.paused === 'boolean' ? p.paused : prev.paused,
              volume: typeof p.volume === 'number' ? p.volume : prev.volume,
              nowPlaying: p.nowPlaying !== undefined ? p.nowPlaying : prev.nowPlaying,
              tvConnected:
                typeof p.tvConnected === 'boolean' ? p.tvConnected : prev.tvConnected,
            }));
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (closedByUnmount) return;
        setConnectionStatus('reconnecting');
        setWsAuthenticated(false);
        reconnectTimer = window.setTimeout(connect, backoffMs);
        backoffMs = Math.min(backoffMs * 2, 8000);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      closedByUnmount = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (textDebounceRef.current !== null) {
        window.clearTimeout(textDebounceRef.current);
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(payload));
  }, []);

  const triggerPinShake = useCallback(() => {
    setShakePin(false);
    window.requestAnimationFrame(() => setShakePin(true));
  }, []);

  const submitPinUnlock = useCallback(
    async (user: PublicUser, pin: string) => {
      if (isUnlocking || cooldownSec > 0) return;

      const challengeNonce = scannedNonce ?? serverLockNonce;
      setIsUnlocking(true);
      setPinError(null);
      setNonceExpiredBanner(false);

      try {
        const res = await unlockTv({
          userId: user.id,
          pin,
          lockNonce: challengeNonce,
        });

        persistSessionToken(res.sessionToken);
        setSessionToken(res.sessionToken);
        sessionTokenRef.current = res.sessionToken;
        setActiveUser(res.activeUser);
        setTvLocked(false);
        setScannedNonce(null);
        setPinDigits('');
        setSelectedUser(null);

        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'AUTH', sessionToken: res.sessionToken }));
        }
      } catch (err) {
        triggerHaptic(35);
        triggerPinShake();
        setPinDigits('');

        if (err instanceof ApiError) {
          setPinError(err.message);
          if (err.status === 409) {
            setNonceExpiredBanner(true);
            setScannedNonce(null);
            if (typeof err.data?.lockNonce === 'string') {
              setServerLockNonce(err.data.lockNonce);
            }
            void refreshAuthStatus();
          } else if (err.status === 429 && typeof err.data?.retryAfterSec === 'number') {
            setCooldownSec(err.data.retryAfterSec);
          }
        } else {
          setPinError((err as Error).message || 'Could not unlock TV');
        }
      } finally {
        setIsUnlocking(false);
      }
    },
    [
      cooldownSec,
      isUnlocking,
      refreshAuthStatus,
      scannedNonce,
      serverLockNonce,
      triggerPinShake,
    ],
  );

  const handleDigitPress = (digit: string) => {
    if (!selectedUser || isUnlocking || cooldownSec > 0) return;
    if (pinDigits.length >= 4) return;
    triggerHaptic(15);
    setPinError(null);
    const nextPin = `${pinDigits}${digit}`;
    setPinDigits(nextPin);

    if (nextPin.length === 4) {
      void submitPinUnlock(selectedUser, nextPin);
    }
  };

  const handlePinBackspace = () => {
    if (isUnlocking || pinDigits.length === 0) return;
    triggerHaptic(12);
    setPinDigits((prev) => prev.slice(0, -1));
  };

  const handlePinClear = () => {
    if (isUnlocking) return;
    triggerHaptic(12);
    setPinDigits('');
    setPinError(null);
  };

  const handleCycleAccent = () => {
    triggerHaptic(10);
    setAccentTheme((prev) => {
      const idx = ACCENT_ORDER.indexOf(prev);
      return ACCENT_ORDER[(idx + 1) % ACCENT_ORDER.length];
    });
  };

  const handleLockFromRemote = async () => {
    triggerHaptic(20);
    try {
      if (sessionToken) {
        await lockTv(sessionToken);
      }
    } catch {
      // ignore errors and clear local session anyway
    } finally {
      persistSessionToken(null);
      setSessionToken(null);
      setWsAuthenticated(false);
      setTvLocked(true);
      setActiveUser(null);
      setSelectedUser(null);
      setPinDigits('');
      void refreshAuthStatus();
    }
  };

  const handleSwitchApp = (app: 'enderstv' | 'youtube' | 'spotify') => {
    triggerHaptic(15);
    setRemoteState((prev) => ({ ...prev, activeApp: app }));
    sendWs({ type: 'APP_SWITCH', app });
  };

  const handleDpad = (key: DpadAction) => {
    triggerHaptic(15);
    sendWs({ type: 'DPAD', key });
  };

  const handlePlayerCmd = (
    cmd: PlayerCommandName,
    value?: number,
    mode?: 'relative' | 'absolute',
  ) => {
    triggerHaptic(15);
    sendWs({ type: 'PLAYER_CMD', cmd, value, mode });
  };

  const handleSearchChange = (nextValue: string) => {
    setSearchText(nextValue);
    if (textDebounceRef.current !== null) {
      window.clearTimeout(textDebounceRef.current);
    }
    textDebounceRef.current = window.setTimeout(() => {
      sendWs({ type: 'TEXT_INPUT', text: nextValue });
    }, 150);
  };

  const handleSearchClear = () => {
    triggerHaptic(12);
    if (textDebounceRef.current !== null) {
      window.clearTimeout(textDebounceRef.current);
      textDebounceRef.current = null;
    }
    setSearchText('');
    sendWs({ type: 'TEXT_INPUT', text: '' });
    searchInputRef.current?.focus();
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    triggerHaptic(15);
    if (textDebounceRef.current !== null) {
      window.clearTimeout(textDebounceRef.current);
      textDebounceRef.current = null;
    }
    sendWs({ type: 'TEXT_INPUT', text: searchText, submit: true });
    searchInputRef.current?.blur();
  };

  const showMpvDeck =
    remoteState.activeApp === 'mpv' ||
    remoteState.duration > 0 ||
    remoteState.status !== 'idle';

  const duration = Math.max(0, remoteState.duration);
  const displayedTime = Math.min(
    duration > 0 ? duration : Number.MAX_SAFE_INTEGER,
    Math.max(0, scrubValue ?? remoteState.timePos),
  );
  const progressPercent = duration > 0 ? Math.min(100, (displayedTime / duration) * 100) : 0;
  const displayedVolume = dragVolume ?? remoteState.volume;
  const volumePercent = Math.min(100, Math.max(0, (displayedVolume / 130) * 100));

  const commitSeek = (targetSeconds: number) => {
    setScrubValue(null);
    sendWs({ type: 'PLAYER_CMD', cmd: 'seek', value: targetSeconds, mode: 'absolute' });
  };

  const handleVolumeChange = (nextVol: number) => {
    setDragVolume(nextVol);
    const now = Date.now();
    if (now - volumeThrottleRef.current >= 90) {
      volumeThrottleRef.current = now;
      sendWs({ type: 'PLAYER_CMD', cmd: 'setVolume', value: nextVol });
    }
  };

  const commitVolume = (nextVol: number) => {
    setDragVolume(null);
    sendWs({ type: 'PLAYER_CMD', cmd: 'setVolume', value: nextVol });
  };

  const statusTone =
    connectionStatus === 'connected'
      ? { dot: 'bg-emerald-400', label: 'Connected' }
      : { dot: 'bg-amber-400 animate-pulse', label: 'Reconnecting' };

  const isAuthenticatedRemote = !tvLocked && Boolean(sessionToken);

  return (
    <div
      className="relative flex min-h-dvh w-full flex-col overflow-x-hidden bg-[#040407] text-white"
      style={{
        paddingTop: 'max(1rem, env(safe-area-inset-top))',
        paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))',
      }}
    >
      {/* Subtle Eclipse Horizon Ambient Glow */}
      <div
        className="pointer-events-none fixed inset-x-0 -top-24 h-64 opacity-70"
        style={{
          background:
            'radial-gradient(65% 100% at 50% 0%, color-mix(in oklab, var(--accent) 26%, transparent) 0%, transparent 75%)',
        }}
        aria-hidden="true"
      />

      <main className="relative z-10 mx-auto flex w-full max-w-md flex-1 flex-col gap-4 px-4">
        {/* Top Bar: Brand, Connection Status, Lock TV & Accent Sync */}
        <header className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2.5">
            <PrismDeltaLogo className="h-7 w-7 shrink-0" />
            <div>
              <h1 className="font-display text-base font-semibold tracking-tight text-white">
                endersTV
              </h1>
              <p className="font-tech text-[10px] uppercase tracking-[0.16em] text-[var(--ink-dim)]">
                {isAuthenticatedRemote && activeUser
                  ? `Remote · ${activeUser.name}`
                  : 'Phone Unlock'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {wakeLockActive && (
              <span
                className="hidden rounded-full border border-white/10 bg-white/[0.04] px-2 py-1 font-tech text-[10px] text-[var(--ink-silver)] min-[360px]:inline-flex"
                title="Screen Wake Lock active"
              >
                Awake
              </span>
            )}

            <div
              className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-[#0b0c15] px-3 py-1.5 font-tech text-[11px] font-medium text-white"
              role="status"
              aria-live="polite"
            >
              <span className={`h-2 w-2 rounded-full ${statusTone.dot}`} aria-hidden="true" />
              <span>{statusTone.label}</span>
              {connectionStatus === 'connected' && isAuthenticatedRemote && (
                <span className="text-[var(--ink-dim)]">
                  · {wsAuthenticated ? (remoteState.tvConnected ? 'TV On' : 'Idle') : 'Syncing'}
                </span>
              )}
            </div>

            {isAuthenticatedRemote && (
              <button
                type="button"
                onClick={() => void handleLockFromRemote()}
                aria-label="Lock TV"
                title="Lock TV"
                className="remote-pad-btn flex h-8 w-8 items-center justify-center rounded-full border border-rose-400/30 bg-rose-500/15 text-rose-200 transition-transform active:scale-90"
              >
                <LockIcon className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={handleCycleAccent}
              aria-label={`Cycle accent theme (current: ${ACCENT_THEMES[accentTheme].label})`}
              title={ACCENT_THEMES[accentTheme].label}
              className="remote-pad-btn flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-[#0b0c15] transition-transform active:scale-90"
            >
              <span
                className="h-3.5 w-3.5 rounded-full shadow-[0_0_12px_var(--accent)]"
                style={{ backgroundColor: ACCENT_THEMES[accentTheme].primary }}
                aria-hidden="true"
              />
            </button>
          </div>
        </header>

        {/* Locked / Unauthenticated Screen: Step 1 User Picker -> Step 2 4-Digit PIN Keypad */}
        {!isAuthenticatedRemote ? (
          <section
            aria-label="TV Unlock Authentication"
            className="flex flex-1 flex-col justify-center py-4"
          >
            {!authLoaded ? (
              <div className="flex flex-col items-center gap-3 text-center">
                <div
                  className="h-8 w-8 animate-spin rounded-full border-2 border-white/15 border-t-[var(--accent)]"
                  aria-hidden="true"
                />
                <p className="font-tech text-xs text-[var(--ink-silver)]">
                  Connecting to endersTV...
                </p>
              </div>
            ) : !selectedUser ? (
              /* Step 1 — Profile Selector */
              <div className="flex flex-col items-center">
                <div className="mb-6 flex flex-col items-center text-center">
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/15 bg-[#090a12] shadow-[0_0_24px_-6px_var(--accent)]">
                    <LockIcon className="h-5 w-5" style={{ color: 'var(--accent)' }} />
                  </div>
                  <h2 className="font-display text-2xl font-semibold text-white">
                    Who&apos;s watching?
                  </h2>
                  <p className="mt-1 text-xs text-[var(--ink-silver)]">
                    Choose a profile and enter your 4-digit PIN to unlock the TV
                  </p>
                </div>

                {nonceExpiredBanner && (
                  <div className="mb-4 w-full rounded-2xl border border-amber-400/30 bg-amber-500/10 px-4 py-2.5 text-center text-xs text-amber-200">
                    Old QR challenge expired — synced with current TV lock screen.
                  </div>
                )}

                <div className="grid w-full grid-cols-1 gap-3">
                  {users.map((user) => {
                    const ringColor = getUserAccentColor(user.avatar_accent);
                    return (
                      <button
                        key={user.id}
                        type="button"
                        onClick={() => {
                          triggerHaptic(15);
                          setSelectedUser(user);
                          setPinDigits('');
                          setPinError(null);
                        }}
                        className="remote-pad-btn flex min-h-[76px] w-full items-center gap-4 rounded-[24px] border border-white/12 bg-[#090a12] px-5 py-4 text-left shadow-[0_14px_38px_rgba(0,0,0,0.65)] transition-transform active:scale-97"
                      >
                        <span
                          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-2 bg-[#111322] font-display text-lg font-semibold text-white"
                          style={{
                            borderColor: ringColor,
                            boxShadow: `0 0 22px -6px ${ringColor}`,
                          }}
                        >
                          {user.name.slice(0, 1).toUpperCase()}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-display text-lg font-semibold text-white">
                            {user.name}
                          </p>
                          <p className="font-tech text-[11px] text-[var(--ink-dim)]">
                            Tap to enter 4-digit PIN
                          </p>
                        </div>
                        <ChevronRightIcon className="h-5 w-5 shrink-0 text-[var(--ink-silver)]" />
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              /* Step 2 — 4-Digit PIN Keypad */
              <div className="flex flex-col items-center">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic(12);
                    setSelectedUser(null);
                    setPinDigits('');
                    setPinError(null);
                  }}
                  className="remote-pad-btn mb-4 inline-flex items-center gap-1.5 self-start rounded-full border border-white/12 bg-[#090a12] px-3.5 py-1.5 text-xs font-medium text-[var(--ink-silver)] active:scale-95 active:text-white"
                >
                  <ArrowBackIcon className="h-3.5 w-3.5" />
                  <span>Profiles</span>
                </button>

                <span
                  className="flex h-14 w-14 items-center justify-center rounded-full border-2 bg-[#111322] font-display text-xl font-semibold text-white"
                  style={{
                    borderColor: getUserAccentColor(selectedUser.avatar_accent),
                    boxShadow: `0 0 26px -6px ${getUserAccentColor(selectedUser.avatar_accent)}`,
                  }}
                >
                  {selectedUser.name.slice(0, 1).toUpperCase()}
                </span>

                <h2 className="mt-3 font-display text-xl font-semibold text-white">
                  {selectedUser.name}
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ink-silver)]">
                  Enter 4-digit PIN to unlock TV
                </p>

                {/* 4 Glowing PIN Dots */}
                <div
                  className={`mt-5 flex items-center gap-4 ${shakePin ? 'animate-pin-shake' : ''}`}
                  onAnimationEnd={() => setShakePin(false)}
                  aria-label={`${pinDigits.length} of 4 PIN digits entered`}
                >
                  {[0, 1, 2, 3].map((idx) => {
                    const filled = idx < pinDigits.length;
                    const accent = getUserAccentColor(selectedUser.avatar_accent);
                    return (
                      <span
                        key={idx}
                        className="h-4 w-4 rounded-full border transition-all duration-150"
                        style={
                          filled
                            ? {
                                borderColor: accent,
                                backgroundColor: accent,
                                boxShadow: `0 0 16px ${accent}`,
                                transform: 'scale(1.12)',
                              }
                            : {
                                borderColor: 'rgba(255,255,255,0.25)',
                                backgroundColor: 'rgba(255,255,255,0.04)',
                              }
                        }
                      />
                    );
                  })}
                </div>

                {/* Error & Cooldown Feedback */}
                <div className="mt-3 min-h-[22px] text-center">
                  {cooldownSec > 0 ? (
                    <p className="font-tech text-xs text-rose-300">
                      Too many attempts · Wait {cooldownSec}s
                    </p>
                  ) : pinError ? (
                    <p className="text-xs font-medium text-rose-300">{pinError}</p>
                  ) : isUnlocking ? (
                    <p className="font-tech text-xs text-[var(--ink-silver)]">Verifying PIN...</p>
                  ) : null}
                </div>

                {/* 3x4 Tactile OLED Keypad */}
                <div className="mt-4 grid grid-cols-3 gap-3.5">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      disabled={isUnlocking || cooldownSec > 0}
                      onClick={() => handleDigitPress(digit)}
                      className="remote-pad-btn flex h-[68px] w-[68px] items-center justify-center rounded-full border border-white/12 bg-[#0b0c15] font-display text-2xl font-medium text-white shadow-[0_10px_24px_rgba(0,0,0,0.55)] transition-transform active:scale-92 active:bg-white/[0.14] disabled:opacity-40"
                    >
                      {digit}
                    </button>
                  ))}

                  <button
                    type="button"
                    disabled={isUnlocking}
                    onClick={handlePinClear}
                    className="remote-pad-btn flex h-[68px] w-[68px] items-center justify-center rounded-full border border-white/8 bg-white/[0.03] font-tech text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-silver)] transition-transform active:scale-92 active:text-white disabled:opacity-40"
                  >
                    Clear
                  </button>

                  <button
                    type="button"
                    disabled={isUnlocking || cooldownSec > 0}
                    onClick={() => handleDigitPress('0')}
                    className="remote-pad-btn flex h-[68px] w-[68px] items-center justify-center rounded-full border border-white/12 bg-[#0b0c15] font-display text-2xl font-medium text-white shadow-[0_10px_24px_rgba(0,0,0,0.55)] transition-transform active:scale-92 active:bg-white/[0.14] disabled:opacity-40"
                  >
                    0
                  </button>

                  <button
                    type="button"
                    disabled={isUnlocking || pinDigits.length === 0}
                    onClick={handlePinBackspace}
                    aria-label="Backspace PIN digit"
                    className="remote-pad-btn flex h-[68px] w-[68px] items-center justify-center rounded-full border border-white/8 bg-white/[0.03] text-[var(--ink-silver)] transition-transform active:scale-92 active:text-white disabled:opacity-35"
                  >
                    <BackspaceKeyIcon className="h-5 w-5" />
                  </button>
                </div>
              </div>
            )}
          </section>
        ) : (
          /* Authenticated Full Remote Controller */
          <>
            {/* Three Prominent App-Launcher Pills */}
            <section aria-label="TV App Switcher">
              <div className="grid grid-cols-3 gap-2 rounded-2xl border border-white/10 bg-[#090a12] p-1.5">
                {(
                  [
                    { id: 'enderstv', label: 'endersTV' },
                    { id: 'youtube', label: 'YouTube' },
                    { id: 'spotify', label: 'Spotify' },
                  ] as const
                ).map((app) => {
                  const active = remoteState.activeApp === app.id;
                  return (
                    <button
                      key={app.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleSwitchApp(app.id)}
                      className={`remote-pad-btn min-h-[44px] rounded-xl px-2 text-xs font-semibold transition-all active:scale-95 ${
                        active
                          ? 'border border-white/30 text-white shadow-[0_0_24px_-4px_var(--accent)]'
                          : 'border border-transparent text-[var(--ink-silver)] hover:bg-white/[0.04] hover:text-white'
                      }`}
                      style={
                        active
                          ? {
                              background:
                                'linear-gradient(135deg, color-mix(in oklab, var(--accent) 42%, #0e101c), color-mix(in oklab, var(--accent-glow) 22%, #090a12))',
                            }
                          : undefined
                      }
                    >
                      {app.label}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Phone Keyboard Input Bar */}
            <section aria-label="TV Keyboard Input">
              <form
                onSubmit={handleSearchSubmit}
                className="flex items-center gap-2 rounded-2xl border border-white/12 bg-[#090a12] px-3.5 py-2 focus-within:border-[var(--accent)] focus-within:shadow-[0_0_20px_-6px_var(--accent)]"
              >
                <SearchIcon className="h-4 w-4 shrink-0 text-[var(--ink-silver)]" />
                <input
                  ref={searchInputRef}
                  type="search"
                  inputMode="search"
                  enterKeyHint="search"
                  value={searchText}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  placeholder={
                    remoteState.activeApp === 'enderstv'
                      ? 'Search endersTV movies, series, anime...'
                      : `Type text to ${remoteState.activeApp}...`
                  }
                  aria-label="Send text input to TV"
                  className="min-h-[36px] flex-1 bg-transparent text-sm text-white placeholder:text-[var(--ink-dim)] focus:outline-none [&::-webkit-search-cancel-button]:hidden"
                />
                {searchText.length > 0 && (
                  <button
                    type="button"
                    onClick={handleSearchClear}
                    aria-label="Clear search text"
                    className="remote-pad-btn flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[var(--ink-silver)] active:scale-90 active:text-white"
                  >
                    <CloseIcon className="h-3.5 w-3.5" />
                  </button>
                )}
              </form>
            </section>

            {/* Tactile Touch D-Pad + BACK / HOME */}
            <section
              aria-label="Directional Remote Pad"
              className="flex flex-1 flex-col items-center justify-center py-2"
            >
              <div className="relative flex h-[268px] w-[268px] items-center justify-center rounded-full border border-white/12 bg-[radial-gradient(circle_at_center,#101222_0%,#070810_72%)] shadow-[0_24px_70px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.08)]">
                <div
                  className="pointer-events-none absolute inset-4 rounded-full border border-white/[0.05]"
                  aria-hidden="true"
                />

                <button
                  type="button"
                  onClick={() => handleDpad('UP')}
                  aria-label="Navigate Up"
                  className="remote-pad-btn absolute top-2.5 left-1/2 flex h-16 w-24 -translate-x-1/2 items-center justify-center rounded-t-full rounded-b-2xl text-[var(--ink-silver)] transition-all hover:bg-white/[0.05] active:scale-95 active:bg-white/[0.12] active:text-white"
                >
                  <ChevronUpIcon className="h-7 w-7" />
                </button>

                <button
                  type="button"
                  onClick={() => handleDpad('DOWN')}
                  aria-label="Navigate Down"
                  className="remote-pad-btn absolute bottom-2.5 left-1/2 flex h-16 w-24 -translate-x-1/2 items-center justify-center rounded-b-full rounded-t-2xl text-[var(--ink-silver)] transition-all hover:bg-white/[0.05] active:scale-95 active:bg-white/[0.12] active:text-white"
                >
                  <ChevronDownIcon className="h-7 w-7" />
                </button>

                <button
                  type="button"
                  onClick={() => handleDpad('LEFT')}
                  aria-label="Navigate Left"
                  className="remote-pad-btn absolute top-1/2 left-2.5 flex h-24 w-16 -translate-y-1/2 items-center justify-center rounded-l-full rounded-r-2xl text-[var(--ink-silver)] transition-all hover:bg-white/[0.05] active:scale-95 active:bg-white/[0.12] active:text-white"
                >
                  <ChevronLeftIcon className="h-7 w-7" />
                </button>

                <button
                  type="button"
                  onClick={() => handleDpad('RIGHT')}
                  aria-label="Navigate Right"
                  className="remote-pad-btn absolute top-1/2 right-2.5 flex h-24 w-16 -translate-y-1/2 items-center justify-center rounded-r-full rounded-l-2xl text-[var(--ink-silver)] transition-all hover:bg-white/[0.05] active:scale-95 active:bg-white/[0.12] active:text-white"
                >
                  <ChevronRightIcon className="h-7 w-7" />
                </button>

                <button
                  type="button"
                  onClick={() => handleDpad('SELECT')}
                  aria-label="Select"
                  className="remote-pad-btn relative z-10 flex h-24 w-24 items-center justify-center rounded-full border border-white/30 font-display text-sm font-semibold tracking-wide text-white shadow-[0_0_32px_-4px_var(--accent)] transition-transform active:scale-92"
                  style={{
                    background:
                      'radial-gradient(circle at 35% 30%, color-mix(in oklab, var(--accent) 52%, #191b2d), #0c0d18 85%)',
                  }}
                >
                  OK
                </button>
              </div>

              <div className="mt-5 grid w-full max-w-[296px] grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => handleDpad('BACK')}
                  className="remote-pad-btn flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border border-white/12 bg-[#090a12] px-4 text-sm font-medium text-white shadow-[0_8px_24px_rgba(0,0,0,0.45)] transition-transform active:scale-95 active:bg-white/[0.1]"
                >
                  <ArrowBackIcon className="h-4 w-4 text-[var(--ink-silver)]" />
                  <span>Back</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleDpad('HOME')}
                  className="remote-pad-btn flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border border-white/12 bg-[#090a12] px-4 text-sm font-medium text-white shadow-[0_8px_24px_rgba(0,0,0,0.45)] transition-transform active:scale-95 active:bg-white/[0.1]"
                >
                  <HomeIcon className="h-4 w-4 text-[var(--accent)]" />
                  <span>Home</span>
                </button>
              </div>
            </section>

            {/* Context-Aware mpv Now-Playing Deck */}
            {showMpvDeck && (
              <section
                aria-label="Now Playing Controls"
                className="rounded-[26px] border border-white/14 bg-[#0b0c16]/92 p-4 shadow-[0_24px_70px_rgba(0,0,0,0.88)] backdrop-blur-xl"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: 'var(--accent)' }}
                        aria-hidden="true"
                      />
                      <span className="font-tech text-[10px] uppercase tracking-[0.16em] text-[var(--ink-dim)]">
                        mpv · {remoteState.paused ? 'Paused' : remoteState.status}
                      </span>
                    </div>
                    <h2 className="mt-0.5 truncate font-display text-base font-semibold text-white">
                      {remoteState.nowPlaying?.title ?? 'Now Playing'}
                    </h2>
                    {remoteState.nowPlaying?.season && remoteState.nowPlaying?.episode && (
                      <p className="font-tech text-[11px] text-[var(--ink-silver)]">
                        S{remoteState.nowPlaying.season} · E{remoteState.nowPlaying.episode}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => handlePlayerCmd('stop')}
                    aria-label="Stop Playback"
                    className="remote-pad-btn inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full border border-rose-400/30 bg-rose-500/15 px-3 text-xs font-medium text-rose-200 transition-transform active:scale-95"
                  >
                    <StopIcon className="h-3.5 w-3.5" />
                    <span>Stop</span>
                  </button>
                </div>

                <div className="mt-4">
                  <input
                    type="range"
                    aria-label="Seek timeline"
                    min={0}
                    max={duration > 0 ? duration : 1}
                    step={1}
                    value={displayedTime}
                    disabled={duration <= 0}
                    onChange={(e) => setScrubValue(Number(e.target.value))}
                    onPointerUp={(e) => commitSeek(Number(e.currentTarget.value))}
                    onPointerCancel={() => setScrubValue(null)}
                    onKeyUp={(e) => {
                      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                        commitSeek(Number(e.currentTarget.value));
                      }
                    }}
                    className="remote-range w-full disabled:opacity-40"
                    style={{
                      background: `linear-gradient(to right, var(--accent) ${progressPercent}%, rgba(255,255,255,0.14) ${progressPercent}%)`,
                    }}
                  />
                  <div className="mt-1.5 flex items-center justify-between font-tech text-[11px] tabular-nums text-[var(--ink-silver)]">
                    <span>{formatClockTime(displayedTime)}</span>
                    <span>{duration > 0 ? formatClockTime(duration) : 'LIVE'}</span>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-center gap-4">
                  <button
                    type="button"
                    onClick={() => handlePlayerCmd('seek', -15, 'relative')}
                    aria-label="Rewind 15 seconds"
                    className="remote-pad-btn flex min-h-[48px] items-center gap-1 rounded-full border border-white/12 bg-white/[0.06] px-4 text-xs font-semibold text-white transition-transform active:scale-95"
                  >
                    <SkipBackIcon className="h-4 w-4" />
                    <span>-15s</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handlePlayerCmd('togglePause')}
                    aria-label={remoteState.paused ? 'Play' : 'Pause'}
                    className="remote-pad-btn flex h-14 w-14 items-center justify-center rounded-full bg-white text-[#050508] shadow-[0_0_28px_-4px_var(--accent)] transition-transform active:scale-92"
                  >
                    {remoteState.paused ? (
                      <PlayIcon className="ml-0.5 h-6 w-6" />
                    ) : (
                      <PauseIcon className="h-6 w-6" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => handlePlayerCmd('seek', 30, 'relative')}
                    aria-label="Forward 30 seconds"
                    className="remote-pad-btn flex min-h-[48px] items-center gap-1 rounded-full border border-white/12 bg-white/[0.06] px-4 text-xs font-semibold text-white transition-transform active:scale-95"
                  >
                    <span>+30s</span>
                    <SkipForwardIcon className="h-4 w-4" />
                  </button>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handlePlayerCmd('cycleSubtitle')}
                    className="remote-pad-btn flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-[var(--ink-silver)] transition-transform active:scale-95 active:text-white"
                  >
                    <SubtitlesIcon className="h-4 w-4" />
                    <span>Subtitles</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handlePlayerCmd('cycleAudio')}
                    className="remote-pad-btn flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-[var(--ink-silver)] transition-transform active:scale-95 active:text-white"
                  >
                    <AudioTrackIcon className="h-4 w-4" />
                    <span>Audio Track</span>
                  </button>
                </div>

                <div className="mt-3 flex items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2">
                  <button
                    type="button"
                    aria-label={displayedVolume === 0 ? 'Restore volume' : 'Mute volume'}
                    onClick={() => commitVolume(displayedVolume === 0 ? 100 : 0)}
                    className="remote-pad-btn flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--ink-silver)] active:text-white"
                  >
                    {displayedVolume === 0 ? (
                      <VolumeOffIcon className="h-4 w-4" />
                    ) : (
                      <VolumeOnIcon className="h-4 w-4" />
                    )}
                  </button>

                  <input
                    type="range"
                    aria-label="Volume"
                    min={0}
                    max={130}
                    step={1}
                    value={displayedVolume}
                    onChange={(e) => handleVolumeChange(Number(e.target.value))}
                    onPointerUp={(e) => commitVolume(Number(e.currentTarget.value))}
                    onPointerCancel={() => setDragVolume(null)}
                    className="remote-range flex-1"
                    style={{
                      background: `linear-gradient(to right, var(--accent-secondary) ${volumePercent}%, rgba(255,255,255,0.14) ${volumePercent}%)`,
                    }}
                  />

                  <span className="w-10 text-right font-tech text-[11px] tabular-nums text-[var(--ink-silver)]">
                    {Math.round(displayedVolume)}%
                  </span>
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
