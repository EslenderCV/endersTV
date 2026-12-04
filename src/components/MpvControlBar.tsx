import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { sendPlayerCommand, type PlaybackState } from '../api/client';
import { scrollSpatialIntoView } from '../utils/spatial';
import {
  CloseIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SubtitlesIcon,
} from './Icons';

interface MpvControlBarProps {
  playback: PlaybackState;
  onStateUpdate: (next: PlaybackState) => void;
}

function formatSec(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function ControlDockButton({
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
      title={label}
      onClick={() => {
        focusSelf();
        onPress();
      }}
      className={`flex h-9 items-center justify-center rounded-full px-3 text-xs font-medium ${
        primary
          ? 'bg-white text-[#050508] hover:bg-white/90'
          : 'border border-[var(--border-faint)] bg-white/[0.06] text-white hover:border-[var(--border-bright)] hover:bg-white/[0.14]'
      } ${focused ? 'spatial-focused' : ''}`}
    >
      {children}
    </button>
  );
}

export function MpvControlBar({ playback, onStateUpdate }: MpvControlBarProps) {
  const { ref, focusKey } = useFocusable<HTMLElement>({
    focusKey: 'MPV_CONTROL_BAR',
    trackChildren: true,
    saveLastFocusedChild: true,
  });

  if (playback.status === 'idle' || !playback.nowPlaying) {
    return null;
  }

  const runCmd = async (
    command: 'togglePause' | 'seek' | 'cycleSubtitle' | 'cycleAudio' | 'stop',
    value?: number,
  ) => {
    try {
      const res = await sendPlayerCommand(command, value, 'relative');
      onStateUpdate(res.state);
    } catch {
      // state sync via WS handles disconnection/exit
    }
  };

  const progressPct =
    playback.duration > 0
      ? Math.min(100, Math.round((playback.timePos / playback.duration) * 100))
      : 0;

  return (
    <FocusContext.Provider value={focusKey}>
      <aside
        ref={ref}
        aria-label="Active mpv playback controls"
        className="fixed right-4 bottom-4 left-4 z-40 mx-auto flex max-w-4xl flex-col gap-2 rounded-2xl border border-[var(--border-bright)] bg-[#090a14]/92 px-4 py-3 shadow-[0_24px_70px_rgba(0,0,0,0.88)] backdrop-blur-xl sm:flex-row sm:items-center sm:justify-between lg:left-[248px]"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className="live-dot h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: 'var(--accent)' }}
              aria-hidden="true"
            />
            <span className="truncate font-display text-sm font-semibold text-white">
              {playback.nowPlaying.title}
            </span>
            <span className="shrink-0 font-tech text-[11px] text-[var(--ink-silver)]">
              {formatSec(playback.timePos)}
              {playback.duration > 0 ? ` / ${formatSec(playback.duration)}` : ''}
            </span>
          </div>

          <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/12">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${progressPct}%`,
                background: 'linear-gradient(90deg, var(--accent), var(--accent-secondary))',
              }}
            />
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <ControlDockButton
            focusKey="MPV_REWIND"
            label="Seek back 10 seconds"
            onPress={() => void runCmd('seek', -10)}
          >
            <SkipBackIcon className="h-3.5 w-3.5" />
          </ControlDockButton>

          <ControlDockButton
            focusKey="MPV_PLAY_PAUSE"
            label={playback.paused ? 'Resume mpv playback' : 'Pause mpv playback'}
            primary
            onPress={() => void runCmd('togglePause')}
          >
            {playback.paused ? (
              <PlayIcon className="h-3.5 w-3.5 translate-x-[0.5px]" />
            ) : (
              <PauseIcon className="h-3.5 w-3.5" />
            )}
          </ControlDockButton>

          <ControlDockButton
            focusKey="MPV_FORWARD"
            label="Seek forward 10 seconds"
            onPress={() => void runCmd('seek', 10)}
          >
            <SkipForwardIcon className="h-3.5 w-3.5" />
          </ControlDockButton>

          <ControlDockButton
            focusKey="MPV_SUB"
            label="Cycle subtitles"
            onPress={() => void runCmd('cycleSubtitle')}
          >
            <SubtitlesIcon className="h-3.5 w-3.5" />
          </ControlDockButton>

          <ControlDockButton
            focusKey="MPV_AUDIO"
            label="Cycle audio track"
            onPress={() => void runCmd('cycleAudio')}
          >
            <span className="font-tech text-[10px]">AUD</span>
          </ControlDockButton>

          <ControlDockButton
            focusKey="MPV_STOP"
            label="Stop mpv playback"
            onPress={() => void runCmd('stop')}
          >
            <CloseIcon className="h-3.5 w-3.5 text-rose-300" />
          </ControlDockButton>
        </div>
      </aside>
    </FocusContext.Provider>
  );
}
