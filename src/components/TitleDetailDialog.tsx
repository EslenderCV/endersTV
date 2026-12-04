import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchMediaDetails,
  fetchStreams,
  startMpvPlayback,
  type EpisodeInfo,
  type MediaDetails,
  type PlaybackState,
  type StreamOption,
  type UnifiedMedia,
} from '../api/client';
import { attachLightDismissFallback, closeTopLayerDialog } from '../utils/modernWeb';
import {
  pauseSpatialNav,
  resumeSpatialNav,
  scrollSpatialIntoView,
} from '../utils/spatial';
import { CheckIcon, CloseIcon, PlayIcon, PlusIcon, StarIcon } from './Icons';
import type { FallbackPlaybackTarget } from './ScreeningRoomDialog';

interface TitleDetailDialogProps {
  item: UnifiedMedia | null;
  initialSeason?: number;
  initialEpisode?: number;
  resumeSec?: number;
  inMyList: boolean;
  onClose: () => void;
  onToggleMyList: (item: UnifiedMedia) => void;
  onPlaybackStarted: (state: PlaybackState) => void;
  onFallbackPlay: (target: FallbackPlaybackTarget) => void;
}

function FocusablePillButton({
  focusKey,
  label,
  active,
  disabled,
  onPress,
  className,
  children,
}: {
  focusKey: string;
  label?: string;
  active?: boolean;
  disabled?: boolean;
  onPress: () => void;
  className?: string;
  children?: React.ReactNode;
}) {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    focusKey,
    focusable: !disabled,
    onEnterPress: () => {
      if (!disabled) onPress();
    },
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      aria-pressed={active}
      onClick={() => {
        focusSelf();
        onPress();
      }}
      className={`${className ?? ''} ${focused ? 'spatial-focused' : ''}`}
    >
      {children ?? label}
    </button>
  );
}

function StreamOptionButton({
  stream,
  launching,
  onSelect,
}: {
  stream: StreamOption;
  launching: boolean;
  onSelect: () => void;
}) {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    focusKey: `STREAM_${stream.id}`,
    focusable: !launching,
    onEnterPress: onSelect,
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  const resBadgeColor =
    stream.resolution === '2160p'
      ? 'bg-amber-400/20 text-amber-300 border-amber-400/35'
      : stream.resolution === '1080p'
        ? 'bg-indigo-400/20 text-indigo-200 border-indigo-400/35'
        : 'bg-white/10 text-white/80 border-white/15';

  return (
    <button
      ref={ref}
      type="button"
      disabled={launching}
      onClick={() => {
        focusSelf();
        onSelect();
      }}
      className={`group flex w-full items-center justify-between gap-4 rounded-2xl border border-[var(--border-faint)] bg-white/[0.03] px-4 py-3 text-left transition-colors hover:border-[var(--border-bright)] hover:bg-white/[0.08] ${
        focused ? 'spatial-focused border-white/40 bg-white/[0.1]' : ''
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-full border px-2.5 py-0.5 font-tech text-[10px] font-semibold uppercase ${resBadgeColor}`}
          >
            {stream.resolution === 'unknown' ? 'SD' : stream.resolution}
          </span>
          <span className="rounded-full bg-white/[0.07] px-2.5 py-0.5 font-tech text-[10px] uppercase text-[var(--ink-silver)]">
            {stream.kind === 'http' ? 'Direct HTTP' : 'Torrent Ring'}
          </span>
          {stream.sizeLabel && (
            <span className="font-tech text-[11px] text-[var(--ink-silver)]">
              {stream.sizeLabel}
            </span>
          )}
          {stream.seeds > 0 && (
            <span className="font-tech text-[11px] text-emerald-300/90">
              {stream.seeds} seeds
            </span>
          )}
          <span className="font-tech text-[10px] text-[var(--ink-dim)]">
            {stream.addonName}
          </span>
        </div>
        <p className="mt-1.5 truncate text-xs text-[#d6dbe8]">{stream.title}</p>
      </div>

      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/12 text-white group-hover:bg-white group-hover:text-[#050508]">
        <PlayIcon className="h-3.5 w-3.5 translate-x-[1px]" />
      </span>
    </button>
  );
}

function TitleDetailBody({
  item,
  initialSeason,
  initialEpisode,
  resumeSec,
  inMyList,
  onRequestClose,
  onToggleMyList,
  onPlaybackStarted,
  onFallbackPlay,
}: {
  item: UnifiedMedia;
  initialSeason: number;
  initialEpisode: number;
  resumeSec?: number;
  inMyList: boolean;
  onRequestClose: () => void;
  onToggleMyList: (item: UnifiedMedia) => void;
  onPlaybackStarted: (state: PlaybackState) => void;
  onFallbackPlay: (target: FallbackPlaybackTarget) => void;
}) {
  const { ref: modalRef, focusKey, focusSelf } = useFocusable<HTMLElement>({
    focusKey: 'DETAIL_MODAL',
    isFocusBoundary: true,
    trackChildren: true,
    preferredChildFocusKey: 'DETAIL_PLAY_PRIMARY',
  });

  const [details, setDetails] = useState<MediaDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(true);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  const [selectedSeason, setSelectedSeason] = useState(initialSeason);
  const [selectedEpisode, setSelectedEpisode] = useState(initialEpisode);

  const [streams, setStreams] = useState<StreamOption[]>([]);
  const [streamsLoading, setStreamsLoading] = useState(false);
  const [streamWarnings, setStreamWarnings] = useState<string[]>([]);
  const [manualUrl, setManualUrl] = useState('');

  const [launchingMpv, setLaunchingMpv] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);

  // Move spatial focus inside the modal on mount
  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      focusSelf();
    });
    return () => window.cancelAnimationFrame(id);
  }, [focusSelf]);

  // Fetch full details (/api/details/:type/:id)
  useEffect(() => {
    let cancelled = false;
    fetchMediaDetails(item.type, item.id)
      .then((data) => {
        if (cancelled) return;
        setDetails(data);
        setDetailsLoading(false);
        setDetailsError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setDetailsLoading(false);
        setDetailsError((err as Error).message);
      });

    return () => {
      cancelled = true;
    };
  }, [item.id, item.type]);

  const effectiveMedia = details ?? item;
  const imdbId = details?.externalIds.imdb ?? item.externalIds.imdb;
  const seasons = useMemo(() => details?.seasons ?? [], [details?.seasons]);
  const activeSeason = useMemo(
    () => seasons.find((s) => s.seasonNumber === selectedSeason) ?? seasons[0] ?? null,
    [seasons, selectedSeason],
  );

  // Resolve Stremio streams whenever imdbId or selected episode updates
  useEffect(() => {
    if (!imdbId) return;
    let cancelled = false;

    const loadStreams = async () => {
      setStreamsLoading(true);
      setStreamWarnings([]);
      try {
        const res = await fetchStreams(
          item.type,
          imdbId,
          item.type === 'movie' ? undefined : selectedSeason,
          item.type === 'movie' ? undefined : selectedEpisode,
        );
        if (cancelled) return;
        setStreams(res.streams);
        setStreamWarnings(res.warnings);
      } catch (err) {
        if (cancelled) return;
        setStreams([]);
        setStreamWarnings([(err as Error).message]);
      } finally {
        if (!cancelled) setStreamsLoading(false);
      }
    };

    void loadStreams();
    return () => {
      cancelled = true;
    };
  }, [imdbId, item.type, selectedSeason, selectedEpisode]);

  const launchMpvWithStream = async (option?: StreamOption, customHttpUrl?: string) => {
    const directUrl = customHttpUrl?.trim() || option?.url;
    const infoHash = option?.infoHash;

    if (!directUrl && !infoHash) {
      setPlayError('Select a stream below or paste a direct stream URL to launch mpv.');
      return;
    }

    setLaunchingMpv(true);
    setPlayError(null);

    const epSuffix =
      item.type !== 'movie' && selectedSeason > 0 && selectedEpisode > 0
        ? ` · S${selectedSeason}E${selectedEpisode}`
        : '';

    try {
      const res = await startMpvPlayback({
        mediaId: effectiveMedia.id,
        title: `${effectiveMedia.title}${epSuffix}`,
        type: effectiveMedia.type,
        season: item.type === 'movie' ? 0 : selectedSeason,
        episode: item.type === 'movie' ? 0 : selectedEpisode,
        poster: effectiveMedia.poster,
        backdrop: effectiveMedia.backdrop,
        url: directUrl,
        infoHash,
        fileIdx: option?.fileIdx,
        sources: option?.sources,
        resumeSec,
      });

      onPlaybackStarted(res.state);
      onRequestClose();
    } catch (err) {
      // Fallback to browser ScreeningRoomDialog if POST /api/play or mpv is unavailable
      onFallbackPlay({
        mediaId: effectiveMedia.id,
        title: `${effectiveMedia.title}${epSuffix}`,
        type: effectiveMedia.type,
        season: item.type === 'movie' ? 0 : selectedSeason,
        episode: item.type === 'movie' ? 0 : selectedEpisode,
        backdrop: effectiveMedia.backdrop,
        poster: effectiveMedia.poster,
        streamUrl: directUrl,
        resumeSec,
        fallbackReason: (err as Error).message,
      });
      onRequestClose();
    } finally {
      setLaunchingMpv(false);
    }
  };

  const topStream = streams[0];

  return (
    <FocusContext.Provider value={focusKey}>
      <article ref={modalRef} className="relative">
        {/* Top Widescreen Backdrop */}
        <div className="relative aspect-[16/7.6] w-full overflow-hidden bg-black">
          {(effectiveMedia.backdrop || effectiveMedia.poster) && (
            <img
              src={effectiveMedia.backdrop || effectiveMedia.poster}
              alt={`${effectiveMedia.title} backdrop`}
              className="h-full w-full object-cover"
            />
          )}
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'linear-gradient(to top var(--in-oklab), #090a12 4%, rgba(9,10,18,0.52) 52%, rgba(9,10,18,0.24) 100%)',
            }}
          />

          {/* Top Badges & Close */}
          <div className="absolute inset-x-5 top-5 flex items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {typeof effectiveMedia.rating === 'number' && effectiveMedia.rating > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/55 px-3 py-1 text-xs font-semibold text-amber-300 backdrop-blur-md">
                  <StarIcon className="h-3.5 w-3.5" />
                  <span>{effectiveMedia.rating.toFixed(1)}</span>
                </span>
              )}
              {details?.omdbRatings?.rottenTomatoes && (
                <span className="rounded-full border border-white/12 bg-black/55 px-3 py-1 text-xs font-medium text-rose-300 backdrop-blur-md">
                  🍅 {details.omdbRatings.rottenTomatoes}
                </span>
              )}
              <span className="rounded-full border border-white/12 bg-black/55 px-3 py-1 text-xs font-medium uppercase text-white/90 backdrop-blur-md">
                {effectiveMedia.type}
              </span>
              {imdbId && (
                <span className="rounded-full border border-white/12 bg-black/55 px-3 py-1 font-tech text-[11px] text-[var(--ink-silver)] backdrop-blur-md">
                  {imdbId}
                </span>
              )}
            </div>

            <FocusablePillButton
              focusKey="DETAIL_CLOSE"
              onPress={onRequestClose}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-white/18 bg-black/60 text-white backdrop-blur-md hover:bg-white/20"
            >
              <CloseIcon className="h-4 w-4" />
            </FocusablePillButton>
          </div>

          {/* Title Overlay */}
          <div className="absolute inset-x-6 bottom-4 sm:inset-x-8">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-silver)]">
              {effectiveMedia.year > 0 && <span>{effectiveMedia.year}</span>}
              {details?.runtimeMinutes && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{details.runtimeMinutes}m</span>
                </>
              )}
              {details?.director && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Dir. {details.director}</span>
                </>
              )}
            </div>
            <h1
              id="detail-dialog-title"
              className="mt-1 font-display text-3xl font-light tracking-[-0.02em] text-white sm:text-5xl"
            >
              {effectiveMedia.title}
            </h1>
          </div>
        </div>

        {/* Detail Body */}
        <div className="px-6 pt-4 pb-8 sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-faint)] pb-5">
            <div className="flex flex-wrap items-center gap-3">
              <FocusablePillButton
                focusKey="DETAIL_PLAY_PRIMARY"
                disabled={launchingMpv}
                onPress={() => void launchMpvWithStream(topStream, manualUrl)}
                className="inline-flex items-center gap-2 rounded-full bg-white px-7 py-2.5 text-sm font-semibold text-[#050508] shadow-[0_10px_28px_rgba(255,255,255,0.18)] hover:bg-white/90"
              >
                <PlayIcon className="h-4 w-4" />
                <span>
                  {launchingMpv
                    ? 'Launching mpv...'
                    : topStream
                      ? `Play ${topStream.resolution !== 'unknown' ? topStream.resolution : 'Best'} on mpv`
                      : 'Play on mpv'}
                </span>
              </FocusablePillButton>

              <FocusablePillButton
                focusKey="DETAIL_MYLIST"
                active={inMyList}
                onPress={() => onToggleMyList(effectiveMedia)}
                className={`inline-flex items-center gap-2 rounded-full border px-5 py-2.5 text-sm font-medium ${
                  inMyList
                    ? 'active-chip border-white/35 bg-white/15 text-white'
                    : 'border-[var(--border-bright)] bg-white/[0.05] text-white hover:bg-white/[0.12]'
                }`}
              >
                {inMyList ? (
                  <CheckIcon className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                ) : (
                  <PlusIcon className="h-4 w-4" />
                )}
                <span>{inMyList ? 'In My List' : 'Add to My List'}</span>
              </FocusablePillButton>
            </div>

            {details?.genres && details.genres.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {details.genres.slice(0, 4).map((g) => (
                  <span
                    key={g}
                    className="rounded-full border border-[var(--border-faint)] bg-white/[0.04] px-3 py-1 text-xs font-medium text-[var(--ink-silver)]"
                  >
                    {g}
                  </span>
                ))}
              </div>
            )}
          </div>

          {playError && (
            <div
              role="alert"
              className="mt-4 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
            >
              {playError}
            </div>
          )}

          {/* Overview + Cast */}
          <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-[1.45fr_0.85fr]">
            <div>
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--ink-dim)]">
                Overview
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[#cfd4e3]">
                {effectiveMedia.overview || 'No overview available.'}
              </p>
              {detailsError && (
                <p className="mt-2 text-xs text-amber-300/80">
                  Partial metadata loaded ({detailsError})
                </p>
              )}
            </div>

            <div>
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--ink-dim)]">
                Cast
              </h2>
              {detailsLoading ? (
                <p className="mt-2 text-xs text-[var(--ink-dim)]">Loading credits...</p>
              ) : details?.cast && details.cast.length > 0 ? (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {details.cast.slice(0, 6).map((person) => (
                    <span
                      key={person}
                      className="rounded-xl border border-[var(--border-faint)] bg-white/[0.04] px-3 py-1.5 text-xs text-white"
                    >
                      {person}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-xs text-[var(--ink-dim)]">Credits unavailable</p>
              )}
            </div>
          </div>

          {/* Series / Anime Seasons & Episodes */}
          {item.type !== 'movie' && seasons.length > 0 && (
            <div className="mt-7">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--ink-dim)]">
                  Seasons &amp; Episodes
                </h2>
                <div className="flex flex-wrap gap-1.5">
                  {seasons.map((season) => {
                    const isCurr = season.seasonNumber === (activeSeason?.seasonNumber ?? 1);
                    return (
                      <FocusablePillButton
                        key={season.seasonNumber}
                        focusKey={`SEASON_${season.seasonNumber}`}
                        active={isCurr}
                        onPress={() => {
                          setSelectedSeason(season.seasonNumber);
                          setSelectedEpisode(season.episodes[0]?.episodeNumber ?? 1);
                        }}
                        className={`rounded-full px-3 py-1 text-xs font-medium ${
                          isCurr
                            ? 'active-chip bg-white text-[#050508] font-semibold'
                            : 'border border-[var(--border-faint)] bg-white/[0.04] text-[var(--ink-silver)] hover:text-white'
                        }`}
                      >
                        {season.name}
                      </FocusablePillButton>
                    );
                  })}
                </div>
              </div>

              {activeSeason && (
                <div className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                  {activeSeason.episodes.map((ep: EpisodeInfo) => {
                    const isSelected =
                      ep.seasonNumber === selectedSeason && ep.episodeNumber === selectedEpisode;
                    return (
                      <FocusablePillButton
                        key={`${ep.seasonNumber}:${ep.episodeNumber}`}
                        focusKey={`EP_${ep.seasonNumber}_${ep.episodeNumber}`}
                        active={isSelected}
                        onPress={() => {
                          setSelectedSeason(ep.seasonNumber);
                          setSelectedEpisode(ep.episodeNumber);
                        }}
                        className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 text-left ${
                          isSelected
                            ? 'active-chip border-white/40 bg-white/[0.12] text-white'
                            : 'border-[var(--border-faint)] bg-white/[0.03] text-[var(--ink-silver)] hover:border-[var(--border-bright)] hover:text-white'
                        }`}
                      >
                        <span className="min-w-0 truncate text-xs font-medium">
                          <span
                            className="mr-2 font-tech"
                            style={{ color: 'var(--accent)' }}
                          >
                            E{String(ep.episodeNumber).padStart(2, '0')}
                          </span>
                          {ep.title}
                        </span>
                        {ep.runtimeMinutes && (
                          <span className="shrink-0 font-tech text-[10px] text-[var(--ink-dim)]">
                            {ep.runtimeMinutes}m
                          </span>
                        )}
                      </FocusablePillButton>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Stremio Stream Sources -> POST /api/play (native mpv) */}
          <div className="mt-7 border-t border-[var(--border-faint)] pt-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--ink-dim)]">
                  Available Streams · Native mpv
                </h2>
                {item.type !== 'movie' && (
                  <p className="mt-0.5 text-xs text-[var(--ink-silver)]">
                    Resolving streams for Season {selectedSeason}, Episode {selectedEpisode}
                  </p>
                )}
              </div>
              {streamsLoading && (
                <span className="font-tech text-[11px] text-[var(--accent)]">
                  Querying addons...
                </span>
              )}
            </div>

            {!imdbId && !detailsLoading ? (
              <p className="rounded-2xl border border-[var(--border-faint)] bg-white/[0.02] px-4 py-3 text-xs text-[var(--ink-silver)]">
                No IMDb ID resolved for this title (`{item.id}`), so Stremio addon lookup was skipped. You can still launch `mpv` with a direct stream URL below.
              </p>
            ) : streams.length > 0 ? (
              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {streams.slice(0, 12).map((stream) => (
                  <StreamOptionButton
                    key={stream.id}
                    stream={stream}
                    launching={launchingMpv}
                    onSelect={() => void launchMpvWithStream(stream)}
                  />
                ))}
              </div>
            ) : !streamsLoading ? (
              <p className="rounded-2xl border border-[var(--border-faint)] bg-white/[0.02] px-4 py-3 text-xs text-[var(--ink-silver)]">
                No addon streams returned{streamWarnings[0] ? ` (${streamWarnings[0]})` : ''}.
              </p>
            ) : null}

            {/* Direct URL fallback for local HTTP/HLS testing */}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <input
                type="url"
                value={manualUrl}
                onFocus={() => pauseSpatialNav()}
                onBlur={() => resumeSpatialNav()}
                onChange={(e) => setManualUrl(e.target.value)}
                placeholder="Optional: paste direct .mp4 / .mkv / .m3u8 URL to play in mpv..."
                aria-label="Direct stream URL for mpv"
                className="min-w-0 flex-1 rounded-xl border border-[var(--border-faint)] bg-black/40 px-3.5 py-2 text-xs text-white placeholder:text-[var(--ink-dim)] focus-visible:border-[var(--accent)] focus-visible:outline-none"
              />
              {manualUrl.trim() && (
                <button
                  type="button"
                  disabled={launchingMpv}
                  onClick={() => void launchMpvWithStream(undefined, manualUrl)}
                  className="rounded-xl bg-white px-4 py-2 text-xs font-semibold text-[#050508] hover:bg-white/90"
                >
                  Launch URL
                </button>
              )}
            </div>
          </div>
        </div>
      </article>
    </FocusContext.Provider>
  );
}

export function TitleDetailDialog({
  item,
  initialSeason = 1,
  initialEpisode = 1,
  resumeSec,
  inMyList,
  onClose,
  onToggleMyList,
  onPlaybackStarted,
  onFallbackPlay,
}: TitleDetailDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (item) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      void closeTopLayerDialog(dialog);
    }
  }, [item]);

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

    const detachFallback = attachLightDismissFallback(dialog, () => {
      void closeTopLayerDialog(dialog);
    });

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      detachFallback();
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
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={item ? 'detail-dialog-title' : undefined}
      aria-label={item ? undefined : 'Title details'}
      className="oled-dialog w-[min(94vw,880px)] max-h-[90dvh] overflow-y-auto rounded-[28px] border border-[var(--border-bright)] bg-[#090a12] shadow-[0_36px_110px_rgba(0,0,0,0.92)]"
    >
      {item && (
        <TitleDetailBody
          key={`${item.id}:${initialSeason}:${initialEpisode}`}
          item={item}
          initialSeason={initialSeason}
          initialEpisode={initialEpisode}
          resumeSec={resumeSec}
          inMyList={inMyList}
          onRequestClose={requestClose}
          onToggleMyList={onToggleMyList}
          onPlaybackStarted={onPlaybackStarted}
          onFallbackPlay={onFallbackPlay}
        />
      )}
    </dialog>
  );
}
