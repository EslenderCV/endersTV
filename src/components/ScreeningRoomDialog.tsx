import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { saveWatchProgress } from '../api/client';
import { closeTopLayerDialog, formatTimecode } from '../utils/modernWeb';
import { scrollSpatialIntoView } from '../utils/spatial';
import {
  CloseIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
} from './Icons';

export interface FallbackPlaybackTarget {
  mediaId: string;
  title: string;
  type: 'movie' | 'series' | 'anime' | 'live';
  season?: number;
  episode?: number;
  backdrop?: string;
  poster?: string;
  streamUrl?: string;
  resumeSec?: number;
  fallbackReason?: string;
}

interface ScreeningRoomDialogProps {
  target: FallbackPlaybackTarget | null;
  onClose: () => void;
}

function FallbackButton({
  focusKey,
  label,
  primary,
  onPress,
  children,
}: {
  focusKey: string;
  label: string;
  primary?: boolean;
  onPress: () => void;
  children: React.ReactNode;
}) {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    focusKey,
    onEnterPress: onPress,
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      onClick={() => {
        focusSelf();
        onPress();
      }}
      className={`flex h-10 items-center justify-center rounded-full px-3.5 text-xs font-medium ${
        primary
          ? 'bg-white text-[#050508] hover:bg-white/90'
          : 'border border-white/15 bg-white/[0.08] text-white hover:bg-white/[0.16]'
      } ${focused ? 'spatial-focused' : ''}`}
    >
      {children}
    </button>
  );
}

function FallbackPlayerBody({
  target,
  onRequestClose,
}: {
  target: FallbackPlaybackTarget;
  onRequestClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hudTimerRef = useRef<number | null>(null);
  const isBrowserVideo = Boolean(
    target.streamUrl && /^https?:\/\//i.test(target.streamUrl) && !target.streamUrl.endsWith('.m3u8'),
  );

  const [isPlaying, setIsPlaying] = useState(true);
  const [currentSec, setCurrentSec] = useState(target.resumeSec ?? 0);
  const [durationSec, setDurationSec] = useState(5400);
  const [hudActive, setHudActive] = useState(true);

  const { ref: modalRef, focusKey, focusSelf } = useFocusable<HTMLDivElement>({
    focusKey: 'FALLBACK_PLAYER_MODAL',
    isFocusBoundary: true,
    trackChildren: true,
    preferredChildFocusKey: 'FALLBACK_PLAY_PAUSE',
  });

  useEffect(() => {
    const id = window.requestAnimationFrame(() => focusSelf());
    return () => window.cancelAnimationFrame(id);
  }, [focusSelf]);

  const persistProgress = useCallback(
    (pos: number, dur: number) => {
      if (target.type === 'live' || dur <= 0) return;
      void saveWatchProgress({
        mediaId: target.mediaId,
        season: target.season ?? 0,
        episode: target.episode ?? 0,
        positionSec: pos,
        durationSec: dur,
      }).catch(() => {});
    },
    [target.episode, target.mediaId, target.season, target.type],
  );

  // Simulated timer when rendering visual backdrop fallback
  useEffect(() => {
    if (isBrowserVideo || !isPlaying) return;
    const interval = window.setInterval(() => {
      setCurrentSec((prev) => (prev + 0.25 >= durationSec ? durationSec : prev + 0.25));
    }, 250);
    return () => window.clearInterval(interval);
  }, [isBrowserVideo, isPlaying, durationSec]);

  const wakeHud = useCallback(() => {
    setHudActive(true);
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current);
    }
    if (isPlaying) {
      hudTimerRef.current = window.setTimeout(() => setHudActive(false), 2800);
    }
  }, [isPlaying]);

  useEffect(() => {
    return () => {
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current);
      }
    };
  }, []);

  const togglePlay = () => {
    if (isBrowserVideo && videoRef.current) {
      if (videoRef.current.paused) {
        void videoRef.current.play();
        setIsPlaying(true);
      } else {
        videoRef.current.pause();
        setIsPlaying(false);
        persistProgress(videoRef.current.currentTime, videoRef.current.duration || durationSec);
      }
    } else {
      setIsPlaying((p) => {
        const next = !p;
        if (!next) persistProgress(currentSec, durationSec);
        return next;
      });
    }
    wakeHud();
  };

  const seekBy = (delta: number) => {
    if (isBrowserVideo && videoRef.current) {
      const next = Math.max(0, Math.min(videoRef.current.duration || durationSec, videoRef.current.currentTime + delta));
      videoRef.current.currentTime = next;
      setCurrentSec(next);
    } else {
      setCurrentSec((s) => Math.max(0, Math.min(durationSec, s + delta)));
    }
    wakeHud();
  };

  const handleClose = () => {
    persistProgress(currentSec, durationSec);
    onRequestClose();
  };

  const hudVisible = !isPlaying || hudActive;
  const progressPct = durationSec > 0 ? Math.min(100, (currentSec / durationSec) * 100) : 0;

  return (
    <FocusContext.Provider value={focusKey}>
      <div
        ref={modalRef}
        onPointerMove={wakeHud}
        className="relative flex h-full w-full flex-col items-center justify-center bg-[#020204] select-none"
      >
        <header
          className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-4 px-6 py-5 transition-opacity duration-500 ${
            hudVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
          style={{
            background:
              'linear-gradient(to bottom var(--in-oklab), rgba(2,2,4,0.92) 0%, transparent 100%)',
          }}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 font-tech text-[10px] font-semibold text-amber-300">
                Browser Fallback Player
              </span>
              {target.fallbackReason && (
                <span className="truncate text-[11px] text-[var(--ink-silver)]">
                  mpv unavailable ({target.fallbackReason})
                </span>
              )}
            </div>
            <h1 id="fallback-player-title" className="mt-1 truncate font-display text-xl font-semibold text-white">
              {target.title}
            </h1>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <span className="hidden rounded-full border border-white/10 bg-black/50 px-3 py-1 font-tech text-xs text-white sm:inline-block">
              {formatTimecode(currentSec)}
            </span>
            <FallbackButton
              focusKey="FALLBACK_CLOSE"
              label="Close fallback player"
              onPress={handleClose}
            >
              <CloseIcon className="h-4 w-4" />
            </FallbackButton>
          </div>
        </header>

        {/* Center Video / Visual Backdrop Stage */}
        <div className="relative aspect-[16/9] w-[min(94vw,1280px)] max-h-[78dvh] overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl">
          {isBrowserVideo ? (
            <video
              ref={videoRef}
              src={target.streamUrl}
              autoPlay
              playsInline
              onLoadedMetadata={() => {
                const v = videoRef.current;
                if (!v) return;
                if (Number.isFinite(v.duration) && v.duration > 0) {
                  setDurationSec(v.duration);
                }
                if (target.resumeSec && target.resumeSec > 0) {
                  v.currentTime = target.resumeSec;
                }
              }}
              onTimeUpdate={() => {
                if (videoRef.current) setCurrentSec(videoRef.current.currentTime);
              }}
              onEnded={() => {
                setIsPlaying(false);
                persistProgress(durationSec, durationSec);
              }}
              className="h-full w-full object-contain bg-black"
            />
          ) : (
            <>
              {(target.backdrop || target.poster) && (
                <img
                  src={target.backdrop || target.poster}
                  alt={target.title}
                  className={`projection-motion h-full w-full object-cover ${
                    isPlaying ? 'is-playing' : ''
                  }`}
                />
              )}
              <div className="absolute inset-0 bg-black/35 flex items-center justify-center p-6 text-center">
                <div className="max-w-md rounded-2xl border border-white/15 bg-black/70 px-6 py-4 backdrop-blur-md">
                  <p className="font-display text-base font-semibold text-white">
                    Native `mpv` required for torrent / MKV streams
                  </p>
                  <p className="mt-1 text-xs text-[var(--ink-silver)]">
                    Start the local `enderstv-server` with `mpv` installed on Linux/Pi for full-screen hardware playback. Progress is saved in browser fallback mode.
                  </p>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Bottom Scrubber & Controls */}
        <footer
          className={`absolute inset-x-0 bottom-0 z-20 px-6 pt-8 pb-6 transition-opacity duration-500 ${
            hudVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
          style={{
            background:
              'linear-gradient(to top var(--in-oklab), rgba(2,2,4,0.94) 0%, transparent 100%)',
          }}
        >
          <div className="mx-auto max-w-4xl">
            <div className="relative flex h-6 items-center">
              <div className="pointer-events-none absolute inset-x-0 h-1 rounded-full bg-white/20">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${progressPct}%`,
                    background: 'linear-gradient(90deg, var(--accent), var(--accent-secondary))',
                  }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(1, Math.floor(durationSec))}
                value={Math.floor(currentSec)}
                aria-label="Fallback playback timeline"
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (isBrowserVideo && videoRef.current) {
                    videoRef.current.currentTime = val;
                  }
                  setCurrentSec(val);
                  wakeHud();
                }}
                className="cinema-scrubber relative z-10 h-6 w-full"
              />
            </div>

            <div className="mt-2 flex items-center justify-center gap-3">
              <FallbackButton
                focusKey="FALLBACK_REWIND"
                label="Seek back 10 seconds"
                onPress={() => seekBy(-10)}
              >
                <SkipBackIcon className="h-4 w-4" />
              </FallbackButton>

              <FallbackButton
                focusKey="FALLBACK_PLAY_PAUSE"
                label={isPlaying ? 'Pause' : 'Play'}
                primary
                onPress={togglePlay}
              >
                {isPlaying ? (
                  <PauseIcon className="h-4 w-4" />
                ) : (
                  <PlayIcon className="h-4 w-4 translate-x-[1px]" />
                )}
              </FallbackButton>

              <FallbackButton
                focusKey="FALLBACK_FORWARD"
                label="Seek forward 10 seconds"
                onPress={() => seekBy(10)}
              >
                <SkipForwardIcon className="h-4 w-4" />
              </FallbackButton>
            </div>
          </div>
        </footer>
      </div>
    </FocusContext.Provider>
  );
}

export function ScreeningRoomDialog({ target, onClose }: ScreeningRoomDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (target) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      void closeTopLayerDialog(dialog);
    }
  }, [target]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      void closeTopLayerDialog(dialog);
    };

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
    };
  }, [onClose]);

  const requestClose = () => {
    void closeTopLayerDialog(dialogRef.current);
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'closerequest' } as Record<string, string>)}
      aria-labelledby={target ? 'fallback-player-title' : undefined}
      aria-label={target ? undefined : 'Fallback Player'}
      className="oled-dialog screening-dialog overflow-hidden"
    >
      {target && (
        <FallbackPlayerBody
          key={`${target.mediaId}:${target.season ?? 0}:${target.episode ?? 0}`}
          target={target}
          onRequestClose={requestClose}
        />
      )}
    </dialog>
  );
}
