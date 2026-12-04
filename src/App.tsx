import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addWatchlistItem,
  connectTvWebSocket,
  fetchAuthStatus,
  fetchHomeCatalog,
  fetchLiveTv,
  fetchWatchlist,
  fetchWatchProgress,
  lockTv,
  removeWatchlistItem,
  searchCatalog,
  setApiSessionToken,
  startMpvPlayback,
  type AppId,
  type HomeCatalogResponse,
  type LiveTvChannel,
  type PlaybackState,
  type PublicUser,
  type UnifiedMedia,
  type WatchlistRecord,
  type WatchProgressRecord,
} from './api/client';
import { ContinueWatchingRow } from './components/ContinueWatchingRow';
import { HeroBanner } from './components/HeroBanner';
import {
  CheckIcon,
  CloseIcon,
  InfoIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  StarIcon,
} from './components/Icons';
import { MpvControlBar } from './components/MpvControlBar';
import { PosterShelf } from './components/PosterShelf';
import { QrPairingBadge } from './components/QrPairingBadge';
import {
  ScreeningRoomDialog,
  type FallbackPlaybackTarget,
} from './components/ScreeningRoomDialog';
import { SettingsDialog, type PlayerPrefs } from './components/SettingsDialog';
import { Sidebar, type NavTab } from './components/Sidebar';
import { TitleDetailDialog } from './components/TitleDetailDialog';
import { TopClockBar } from './components/TopClockBar';
import { TvLockScreen } from './components/TvLockScreen';
import { ACCENT_THEMES, type AccentThemeId } from './data/themes';
import { RemoteController } from './pages/RemoteController';
import { runViewTransition } from './utils/modernWeb';
import {
  getCurrentFocusKey,
  initSpatialNavigation,
  navigateByDirection,
  pauseSpatialNav,
  resumeSpatialNav,
  scrollSpatialIntoView,
  setSpatialFocus,
} from './utils/spatial';

const ACCENT_STORAGE_KEY = 'enderstv-accent-theme';
const QR_STORAGE_KEY = 'enderstv-show-qr';

function loadInitialPrefs(): PlayerPrefs {
  let accentTheme: AccentThemeId = 'iris';
  let showPairingQr = true;
  if (typeof window !== 'undefined') {
    try {
      const savedAccent = window.localStorage.getItem(ACCENT_STORAGE_KEY);
      if (savedAccent === 'iris' || savedAccent === 'cyan' || savedAccent === 'crimson') {
        accentTheme = savedAccent;
      }
      const savedQr = window.localStorage.getItem(QR_STORAGE_KEY);
      if (savedQr === 'false') {
        showPairingQr = false;
      }
    } catch {
      // ignore storage access issues
    }
  }
  return {
    accentTheme,
    quality: '4K HDR',
    showPairingQr,
  };
}

function isRemotePath(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname;
  return p === '/remote' || p.startsWith('/remote/');
}

const SEARCH_TYPE_OPTIONS: Array<{ id: 'all' | UnifiedMedia['type']; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'movie', label: 'Movies' },
  { id: 'series', label: 'Series' },
  { id: 'anime', label: 'Anime' },
];

const INITIAL_PLAYBACK: PlaybackState = {
  status: 'idle',
  timePos: 0,
  duration: 0,
  paused: false,
  volume: 100,
  nowPlaying: null,
  streamSource: null,
};

interface DetailTarget {
  item: UnifiedMedia;
  season?: number;
  episode?: number;
  resumeSec?: number;
}

function parseMediaFromProgress(record: WatchProgressRecord): UnifiedMedia {
  const meta = record.metadata ?? {};
  const parts = record.mediaId.split(':');
  const source = parts[0];
  const rawType = parts[1];
  const rawIdNum = Number.parseInt(parts[2] ?? '', 10);

  const inferredType: UnifiedMedia['type'] =
    meta.type === 'series' || meta.type === 'anime' || meta.type === 'movie'
      ? meta.type
      : rawType === 'series' || rawType === 'anime'
        ? rawType
        : 'movie';

  const externalIds: UnifiedMedia['externalIds'] =
    meta.externalIds && typeof meta.externalIds === 'object'
      ? (meta.externalIds as UnifiedMedia['externalIds'])
      : {};

  if (Number.isFinite(rawIdNum)) {
    if (source === 'tmdb' && !externalIds.tmdb) externalIds.tmdb = rawIdNum;
    if (source === 'anilist' && !externalIds.anilist) externalIds.anilist = rawIdNum;
  }

  return {
    id: record.mediaId,
    externalIds,
    type: inferredType,
    title: typeof meta.title === 'string' && meta.title ? meta.title : record.mediaId,
    poster: typeof meta.poster === 'string' ? meta.poster : '',
    backdrop: typeof meta.backdrop === 'string' ? meta.backdrop : '',
    overview: typeof meta.overview === 'string' ? meta.overview : '',
    year: typeof meta.year === 'number' ? meta.year : 0,
    rating: typeof meta.rating === 'number' ? meta.rating : undefined,
  };
}

function watchlistRecordToMedia(record: WatchlistRecord): UnifiedMedia {
  const meta = record.metadata ?? {};
  const parts = record.mediaId.split(':');
  const source = parts[0];
  const rawIdNum = Number.parseInt(parts[2] ?? '', 10);

  const inferredType: UnifiedMedia['type'] =
    record.mediaType === 'series' || record.mediaType === 'anime'
      ? record.mediaType
      : 'movie';

  const externalIds: UnifiedMedia['externalIds'] =
    meta.externalIds && typeof meta.externalIds === 'object'
      ? (meta.externalIds as UnifiedMedia['externalIds'])
      : {};

  if (Number.isFinite(rawIdNum)) {
    if (source === 'tmdb' && !externalIds.tmdb) externalIds.tmdb = rawIdNum;
    if (source === 'anilist' && !externalIds.anilist) externalIds.anilist = rawIdNum;
  }

  return {
    id: record.mediaId,
    externalIds,
    type: inferredType,
    title: typeof meta.title === 'string' && meta.title ? meta.title : record.mediaId,
    poster: typeof meta.poster === 'string' ? meta.poster : '',
    backdrop: typeof meta.backdrop === 'string' ? meta.backdrop : '',
    overview: typeof meta.overview === 'string' ? meta.overview : '',
    year: typeof meta.year === 'number' ? meta.year : 0,
    rating: typeof meta.rating === 'number' ? meta.rating : undefined,
  };
}

function SpatialSection({
  focusKey: sectionKey,
  ariaLabelledBy,
  className,
  children,
}: {
  focusKey: string;
  ariaLabelledBy: string;
  className?: string;
  children: React.ReactNode;
}) {
  const { ref, focusKey } = useFocusable<HTMLElement>({
    focusKey: sectionKey,
    trackChildren: true,
    saveLastFocusedChild: true,
  });

  return (
    <FocusContext.Provider value={focusKey}>
      <section ref={ref} aria-labelledby={ariaLabelledBy} className={className}>
        {children}
      </section>
    </FocusContext.Provider>
  );
}

function FocusableActionButton({
  focusKey,
  onPress,
  active,
  className,
  children,
}: {
  focusKey: string;
  onPress: () => void;
  active?: boolean;
  className: string;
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
      aria-pressed={active}
      onClick={() => {
        focusSelf();
        onPress();
      }}
      className={`${className} ${focused ? 'spatial-focused' : ''}`}
    >
      {children}
    </button>
  );
}

function PosterGridCard({
  focusPrefix,
  item,
  inMyList,
  onOpenDetail,
  onToggleMyList,
}: {
  focusPrefix: string;
  item: UnifiedMedia;
  inMyList: boolean;
  onOpenDetail: (item: UnifiedMedia) => void;
  onToggleMyList: (item: UnifiedMedia) => void;
}) {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    focusKey: `${focusPrefix}_GRID_${item.id}`,
    onEnterPress: () => onOpenDetail(item),
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  return (
    <article
      className={`media-card group flex flex-col ${
        focused ? 'spatial-focused rounded-[22px]' : ''
      }`}
    >
      <div
        className={`spatial-focus-lift relative aspect-[2/3] w-full overflow-hidden rounded-[22px] border border-white/[0.08] bg-[#0c0d16] shadow-[0_18px_42px_rgba(0,0,0,0.72)] transition-all duration-300 group-hover:-translate-y-1.5 group-hover:border-white/[0.24] ${
          focused ? 'spatial-focused border-white/40' : ''
        }`}
      >
        <button
          ref={ref}
          type="button"
          onClick={() => {
            focusSelf();
            onOpenDetail(item);
          }}
          aria-label={`Open details for ${item.title}`}
          className="block h-full w-full text-left focus-visible:outline-none"
        >
          {item.poster ? (
            <img
              src={item.poster}
              alt={`${item.title} poster`}
              loading="lazy"
              className="h-full w-full object-cover transition-transform duration-700 ease-out group-hover:scale-106"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#121426] to-[#07070c] p-4 text-center">
              <span className="font-display text-lg font-medium text-white/80">
                {item.title}
              </span>
            </div>
          )}
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'linear-gradient(to top var(--in-oklab), rgba(4,4,8,0.88) 0%, rgba(4,4,8,0.12) 45%, transparent 100%)',
            }}
          />
        </button>

        <div className="pointer-events-none absolute inset-x-3.5 bottom-3.5">
          <p className="truncate font-display text-[15px] font-semibold text-white drop-shadow">
            {item.title}
          </p>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-silver)]">
            {item.year > 0 && <span>{item.year}</span>}
            {typeof item.rating === 'number' && item.rating > 0 && (
              <>
                {item.year > 0 && <span aria-hidden="true">·</span>}
                <span className="inline-flex items-center gap-0.5 font-medium text-amber-300">
                  <StarIcon className="h-2.5 w-2.5" />
                  {item.rating.toFixed(1)}
                </span>
              </>
            )}
          </div>

          <div className="card-hover-reveal mt-2.5 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenDetail(item)}
              className="pointer-events-auto inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-white py-1.5 text-[11px] font-semibold text-[#050508] hover:bg-white/90"
            >
              <PlayIcon className="h-3 w-3" />
              <span>Streams</span>
            </button>
            <button
              type="button"
              aria-pressed={inMyList}
              aria-label={inMyList ? `Remove ${item.title} from My List` : `Add ${item.title} to My List`}
              onClick={() => onToggleMyList(item)}
              className={`pointer-events-auto flex h-7 w-7 items-center justify-center rounded-full border backdrop-blur-md ${
                inMyList
                  ? 'active-chip border-white/40 bg-white/25 text-white'
                  : 'border-white/20 bg-black/55 text-white hover:bg-white/20'
              }`}
            >
              {inMyList ? <CheckIcon className="h-3.5 w-3.5" /> : <PlusIcon className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => onOpenDetail(item)}
              aria-label={`Details for ${item.title}`}
              className="pointer-events-auto flex h-7 w-7 items-center justify-center rounded-full border border-white/20 bg-black/55 text-white backdrop-blur-md hover:bg-white/20"
            >
              <InfoIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

function LiveChannelCard({
  channel,
  onTuneIn,
}: {
  channel: LiveTvChannel;
  onTuneIn: () => void;
}) {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    focusKey: `LIVETV_${channel.id}`,
    onEnterPress: onTuneIn,
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  return (
    <article
      className={`group overflow-hidden rounded-[24px] border border-white/[0.08] bg-[#0a0b13] p-5 shadow-[0_20px_50px_rgba(0,0,0,0.7)] transition-colors hover:border-white/[0.2] ${
        focused ? 'spatial-focused border-white/35' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3.5">
          {channel.logo ? (
            <img
              src={channel.logo}
              alt=""
              className="h-11 w-11 shrink-0 rounded-xl border border-white/10 bg-black/60 object-contain p-1.5"
            />
          ) : (
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] font-tech text-xs font-semibold text-white/80">
              {channel.channelNumber}
            </div>
          )}

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.07] px-2.5 py-0.5 font-tech text-[10px] font-semibold text-white">
                <span className="live-dot h-1.5 w-1.5 rounded-full bg-rose-500" aria-hidden="true" />
                {channel.channelNumber}
              </span>
              <span className="truncate text-[11px] text-[var(--ink-dim)]">
                {channel.category}
              </span>
            </div>
            <h2 className="mt-1 truncate font-display text-lg font-semibold text-white">
              {channel.name}
            </h2>
          </div>
        </div>

        <button
          ref={ref}
          type="button"
          onClick={() => {
            focusSelf();
            onTuneIn();
          }}
          className={`inline-flex shrink-0 items-center gap-2 rounded-full bg-white px-5 py-2.5 text-xs font-semibold text-[#050508] hover:bg-white/90 ${
            focused ? 'spatial-focused' : ''
          }`}
        >
          <PlayIcon className="h-3.5 w-3.5" />
          <span>Tune In</span>
        </button>
      </div>

      <div className="mt-4 border-t border-[var(--border-faint)] pt-3">
        <div className="flex items-baseline justify-between gap-3 text-xs">
          <span className="truncate font-medium text-white">
            {channel.nowPlaying ? channel.nowPlaying.title : 'Live Broadcast'}
          </span>
          {channel.nextUp && (
            <span className="shrink-0 truncate text-[11px] text-[var(--ink-dim)]">
              Next: {channel.nextUp.title}
            </span>
          )}
        </div>
        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/12">
          <div
            className="h-full rounded-full"
            style={{
              width: `${channel.progressPercent || 15}%`,
              background: 'linear-gradient(90deg, var(--accent), var(--accent-secondary))',
            }}
          />
        </div>
      </div>
    </article>
  );
}

function TvApp() {
  const { ref: appRootRef, focusKey: rootFocusKey } = useFocusable<HTMLDivElement>({
    focusKey: 'APP_ROOT',
    trackChildren: true,
    saveLastFocusedChild: true,
  });

  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [heroIndex, setHeroIndex] = useState(0);
  const [profileName, setProfileName] = useState('Ender');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Live backend catalog, watchlist & watch progress
  const [homeCatalog, setHomeCatalog] = useState<HomeCatalogResponse>({
    hero: [],
    movies: [],
    series: [],
    anime: [],
    warnings: [],
  });
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [backendError, setBackendError] = useState<string | null>(null);

  const [watchlistRecords, setWatchlistRecords] = useState<WatchlistRecord[]>([]);
  const [watchProgress, setWatchProgress] = useState<WatchProgressRecord[]>([]);

  // Live Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchTypeFilter, setSearchTypeFilter] =
    useState<'all' | UnifiedMedia['type']>('all');
  const [searchResults, setSearchResults] = useState<UnifiedMedia[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Live TV state
  const [liveChannels, setLiveChannels] = useState<LiveTvChannel[]>([]);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveLoadedOnce, setLiveLoadedOnce] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);

  // Overlays & Active Playback
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [fallbackPlayback, setFallbackPlayback] = useState<FallbackPlaybackTarget | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeApp, setActiveApp] = useState<AppId>('enderstv');
  const [playbackState, setPlaybackState] = useState<PlaybackState>(INITIAL_PLAYBACK);
  const lastFocusBeforeModalRef = useRef<string | null>(null);

  // TV Lock & Auth state (locked by default until server broadcasts AUTH_STATE)
  const [authLocked, setAuthLocked] = useState(true);
  const [lockNonce, setLockNonce] = useState('');
  const [activeUser, setActiveUser] = useState<PublicUser | null>(null);

  const [prefs, setPrefs] = useState<PlayerPrefs>(loadInitialPrefs);

  const myListIds = useMemo(
    () => new Set(watchlistRecords.map((r) => r.mediaId)),
    [watchlistRecords],
  );

  const myListMediaItems = useMemo(
    () => watchlistRecords.map(watchlistRecordToMedia),
    [watchlistRecords],
  );

  const heroItems = useMemo(() => {
    if (homeCatalog.hero.length > 0) return homeCatalog.hero;
    return [...homeCatalog.movies, ...homeCatalog.series, ...homeCatalog.anime].slice(0, 4);
  }, [homeCatalog]);

  const seriesAndAnime = useMemo(
    () => [...homeCatalog.series, ...homeCatalog.anime],
    [homeCatalog.series, homeCatalog.anime],
  );

  // Sync OLED accent CSS variables & persist remote-shared prefs
  useEffect(() => {
    const theme = ACCENT_THEMES[prefs.accentTheme];
    const root = document.documentElement;
    root.style.setProperty('--accent', theme.primary);
    root.style.setProperty('--accent-glow', theme.glow);
    root.style.setProperty('--accent-secondary', theme.secondary);
    try {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, prefs.accentTheme);
      window.localStorage.setItem(QR_STORAGE_KEY, String(prefs.showPairingQr));
    } catch {
      // ignore storage errors
    }
  }, [prefs.accentTheme, prefs.showPairingQr]);

  // Fetch initial lock & user status + pause spatial navigation while locked
  useEffect(() => {
    let cancelled = false;
    fetchAuthStatus()
      .then((status) => {
        if (cancelled) return;
        setAuthLocked(status.locked);
        setLockNonce(status.lockNonce);
        setActiveUser(status.activeUser);
        if (status.activeUser) {
          setProfileName(status.activeUser.name);
        }
      })
      .catch(() => {
        // WS connection will reconcile auth state once backend responds
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (authLocked) {
      pauseSpatialNav();
    } else {
      resumeSpatialNav();
    }
  }, [authLocked]);

  // Load catalog, watchlist & progress once unlocked
  useEffect(() => {
    if (authLocked) return;
    let cancelled = false;

    const loadInitial = async () => {
      const [catRes, watchRes, progRes] = await Promise.allSettled([
        fetchHomeCatalog(),
        fetchWatchlist(),
        fetchWatchProgress(),
      ]);
      if (cancelled) return;

      if (catRes.status === 'fulfilled') {
        setHomeCatalog(catRes.value);
        setBackendError(null);
      } else {
        setBackendError(
          `Backend unreachable (${(catRes.reason as Error)?.message ?? 'error'}). Start server on port 3000.`,
        );
      }
      setCatalogLoading(false);

      if (watchRes.status === 'fulfilled') {
        setWatchlistRecords(watchRes.value.items);
      }
      if (progRes.status === 'fulfilled') {
        setWatchProgress(progRes.value.items);
      }
    };

    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, [authLocked]);

  // Set initial spatial focus when unlocked
  useEffect(() => {
    if (authLocked) return;
    const timer = window.setTimeout(() => {
      const current = getCurrentFocusKey();
      if (!current || current === 'SN:ROOT') {
        setSpatialFocus(heroItems.length > 0 ? 'HERO_PLAY' : 'NAV_HOME');
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [authLocked, heroItems.length]);

  const refreshWatchProgress = useCallback(async () => {
    try {
      const res = await fetchWatchProgress();
      setWatchProgress(res.items);
    } catch {
      // ignore transient error
    }
  }, []);

  const loadLiveTvChannels = useCallback(async () => {
    setLiveLoading(true);
    setLiveError(null);
    try {
      const res = await fetchLiveTv();
      setLiveChannels(res.channels);
      setLiveLoadedOnce(true);
      if (res.channels.length === 0 && res.warnings.length > 0) {
        setLiveError(res.warnings[0]);
      }
    } catch (err) {
      setLiveError((err as Error).message);
    } finally {
      setLiveLoading(false);
    }
  }, []);

  // Debounced live search (/api/search?q=)
  useEffect(() => {
    if (activeTab !== 'search') return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchLoading(true);
      try {
        const res = await searchCatalog(trimmed);
        if (!cancelled) {
          setSearchResults(res.results);
        }
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeTab, searchQuery]);

  const toggleMyList = useCallback(
    async (item: UnifiedMedia) => {
      const exists = myListIds.has(item.id);
      try {
        if (exists) {
          await removeWatchlistItem(item.id);
          setWatchlistRecords((prev) => prev.filter((r) => r.mediaId !== item.id));
        } else {
          const res = await addWatchlistItem(item);
          setWatchlistRecords((prev) => [
            res.item,
            ...prev.filter((r) => r.mediaId !== item.id),
          ]);
        }
      } catch (err) {
        setBackendError((err as Error).message);
      }
    },
    [myListIds],
  );

  const openDetailModal = useCallback((target: DetailTarget) => {
    const currentFocus = getCurrentFocusKey();
    if (currentFocus && currentFocus !== 'SN:ROOT') {
      lastFocusBeforeModalRef.current = currentFocus;
    }
    setDetailTarget(target);
  }, []);

  const closeDetailModal = useCallback(() => {
    setDetailTarget(null);
    const restoreKey = lastFocusBeforeModalRef.current ?? 'HERO_PLAY';
    window.requestAnimationFrame(() => setSpatialFocus(restoreKey));
  }, []);

  const openSettingsModal = useCallback(() => {
    const currentFocus = getCurrentFocusKey();
    if (currentFocus && currentFocus !== 'SN:ROOT') {
      lastFocusBeforeModalRef.current = currentFocus;
    }
    setSettingsOpen(true);
  }, []);

  const closeSettingsModal = useCallback(() => {
    setSettingsOpen(false);
    const restoreKey = lastFocusBeforeModalRef.current ?? 'NAV_SETTINGS';
    window.requestAnimationFrame(() => setSpatialFocus(restoreKey));
  }, []);

  const closeFallbackPlayer = useCallback(() => {
    setFallbackPlayback(null);
    void refreshWatchProgress();
    const restoreKey = lastFocusBeforeModalRef.current ?? 'HERO_PLAY';
    window.requestAnimationFrame(() => setSpatialFocus(restoreKey));
  }, [refreshWatchProgress]);

  const handleSelectTab = useCallback(
    (tab: NavTab) => {
      runViewTransition(() => {
        setActiveTab(tab);
      });
      if (tab === 'live' && !liveLoadedOnce && !liveLoading) {
        void loadLiveTvChannels();
      }
    },
    [liveLoadedOnce, liveLoading, loadLiveTvChannels],
  );

  const handleBackNavigation = useCallback(() => {
    if (fallbackPlayback) {
      closeFallbackPlayer();
      return;
    }
    if (detailTarget) {
      closeDetailModal();
      return;
    }
    if (settingsOpen) {
      closeSettingsModal();
      return;
    }
    if (activeTab !== 'home') {
      handleSelectTab('home');
      window.requestAnimationFrame(() => setSpatialFocus('NAV_HOME'));
      return;
    }
    setSpatialFocus('NAV_HOME');
  }, [
    fallbackPlayback,
    detailTarget,
    settingsOpen,
    activeTab,
    closeFallbackPlayer,
    closeDetailModal,
    closeSettingsModal,
    handleSelectTab,
  ]);

  // Global Backspace / Escape + Cmd/Ctrl+K / '/' shortcuts
  useEffect(() => {
    if (authLocked) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        handleSelectTab('search');
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
        return;
      }

      if (isEditable) return;

      if (e.key === '/') {
        e.preventDefault();
        handleSelectTab('search');
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
      } else if (
        e.key === 'Backspace' ||
        (e.key === 'Escape' && !detailTarget && !settingsOpen && !fallbackPlayback)
      ) {
        e.preventDefault();
        handleBackNavigation();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    authLocked,
    detailTarget,
    settingsOpen,
    fallbackPlayback,
    handleBackNavigation,
    handleSelectTab,
  ]);

  // Connect TV role to /ws WebSocket hub for auth state, live mpv state & remote D-Pad routing
  const prevMpvStatusRef = useRef<PlaybackState['status']>('idle');
  const authLockedRef = useRef(true);
  useEffect(() => {
    authLockedRef.current = authLocked;
  }, [authLocked]);

  useEffect(() => {
    const disconnect = connectTvWebSocket({
      onAuthState: (state) => {
        setAuthLocked(state.locked);
        setLockNonce(state.lockNonce);
        setActiveUser(state.activeUser);

        if (!state.locked) {
          if (state.sessionToken) {
            setApiSessionToken(state.sessionToken);
          }
          if (state.activeUser) {
            setProfileName(state.activeUser.name);
          }
        } else {
          setApiSessionToken(null);
          setDetailTarget(null);
          setSettingsOpen(false);
          setFallbackPlayback(null);
          setMobileMenuOpen(false);
          setPlaybackState(INITIAL_PLAYBACK);
        }
      },
      onStateSync: (sync) => {
        setActiveApp(sync.activeApp);
        const wasActive = prevMpvStatusRef.current !== 'idle';
        prevMpvStatusRef.current = sync.status;

        setPlaybackState((prev) => ({
          ...prev,
          status: sync.status,
          timePos: sync.timePos,
          duration: sync.duration,
          paused: sync.paused,
          volume: sync.volume,
          nowPlaying: sync.nowPlaying,
        }));

        if (wasActive && sync.status === 'idle' && !authLockedRef.current) {
          void refreshWatchProgress();
        }
      },
      onDpad: (action) => {
        if (authLockedRef.current) return;
        if (action === 'UP') navigateByDirection('up', {});
        else if (action === 'DOWN') navigateByDirection('down', {});
        else if (action === 'LEFT') navigateByDirection('left', {});
        else if (action === 'RIGHT') navigateByDirection('right', {});
        else if (action === 'BACK') handleBackNavigation();
        else if (action === 'HOME') handleSelectTab('home');
        else if (action === 'SELECT') {
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }),
          );
        }
      },
      onTextInput: (text, submit) => {
        if (authLockedRef.current) return;
        setActiveTab('search');
        setSearchQuery(text);
        if (!text.trim()) {
          setSearchResults([]);
        }
        window.requestAnimationFrame(() => {
          if (submit) {
            searchInputRef.current?.blur();
            resumeSpatialNav();
            setSpatialFocus('SEARCH_FILTER_all');
          } else {
            searchInputRef.current?.focus();
          }
        });
      },
    });

    return disconnect;
  }, [handleBackNavigation, handleSelectTab, refreshWatchProgress]);

  const handleLockTv = useCallback(async () => {
    try {
      const res = await lockTv();
      setLockNonce(res.lockNonce);
    } catch {
      // ignore if already locked or token missing
    } finally {
      setApiSessionToken(null);
      setAuthLocked(true);
      setActiveUser(null);
      setDetailTarget(null);
      setSettingsOpen(false);
      setFallbackPlayback(null);
      setMobileMenuOpen(false);
      setPlaybackState(INITIAL_PLAYBACK);
    }
  }, []);

  const handleSurprisePick = useCallback(() => {
    const pool = [...homeCatalog.movies, ...homeCatalog.series, ...homeCatalog.anime];
    if (pool.length === 0) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    openDetailModal({ item: pick });
  }, [homeCatalog, openDetailModal]);

  const handleTuneLiveChannel = useCallback(async (ch: LiveTvChannel) => {
    try {
      const res = await startMpvPlayback({
        mediaId: ch.id,
        title: `${ch.channelNumber} · ${ch.name}`,
        type: 'live',
        url: ch.streamUrl,
        poster: ch.logo,
      });
      setPlaybackState(res.state);
    } catch (err) {
      setFallbackPlayback({
        mediaId: ch.id,
        title: `${ch.channelNumber} · ${ch.name}`,
        type: 'live',
        streamUrl: ch.streamUrl,
        poster: ch.logo,
        fallbackReason: (err as Error).message,
      });
    }
  }, []);

  const activeHeroItem = heroItems[heroIndex % Math.max(1, heroItems.length)];
  const displayedSearchResults = useMemo(() => {
    const base = searchQuery.trim() ? searchResults : homeCatalog.movies;
    if (searchTypeFilter === 'all') return base;
    return base.filter((m) => m.type === searchTypeFilter);
  }, [searchQuery, searchResults, homeCatalog.movies, searchTypeFilter]);

  return (
    <FocusContext.Provider value={rootFocusKey}>
      <div
        ref={appRootRef}
        className="relative flex min-h-dvh w-full bg-[var(--bg-void)] text-[var(--ink-white)]"
      >
        <div className="eclipse-horizon" aria-hidden="true" />

        <Sidebar
          activeTab={activeTab}
          myListCount={watchlistRecords.length}
          mobileOpen={mobileMenuOpen}
          profileName={profileName}
          activeUser={activeUser}
          onSelectTab={handleSelectTab}
          onOpenSettings={openSettingsModal}
          onSurprisePick={handleSurprisePick}
          onSwitchProfile={setProfileName}
          onLockTv={() => void handleLockTv()}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <div className="relative z-10 flex min-w-0 flex-1 flex-col px-5 pb-24 sm:px-8 lg:pr-10 lg:pl-4">
          <TopClockBar
            onOpenSearch={() => {
              handleSelectTab('search');
              window.requestAnimationFrame(() => searchInputRef.current?.focus());
            }}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
          />

          {(backendError || homeCatalog.warnings.length > 0) && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-400/25 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
              <span>{backendError ?? homeCatalog.warnings[0]}</span>
              <span className="font-tech text-[10px] text-amber-300/75">
                D-Pad: Arrows · Enter · Backspace
              </span>
            </div>
          )}

          <main className="flex-1">
            {activeTab === 'home' && (
              <>
                <HeroBanner
                  items={heroItems}
                  activeIndex={heroIndex}
                  isLoading={catalogLoading}
                  inMyList={activeHeroItem ? myListIds.has(activeHeroItem.id) : false}
                  onSelectIndex={(idx) => runViewTransition(() => setHeroIndex(idx))}
                  onPlay={(item) => openDetailModal({ item })}
                  onOpenDetail={(item) => openDetailModal({ item })}
                  onToggleMyList={(item) => void toggleMyList(item)}
                />

                <ContinueWatchingRow
                  items={watchProgress}
                  onResume={(record) =>
                    openDetailModal({
                      item: parseMediaFromProgress(record),
                      season: record.season || 1,
                      episode: record.episode || 1,
                      resumeSec: Math.floor(record.positionSec),
                    })
                  }
                  onSeeAll={() => handleSelectTab('mylist')}
                />

                <PosterShelf
                  id="movies-shelf"
                  focusKey="SHELF_MOVIES"
                  title="Trending Movies"
                  items={homeCatalog.movies}
                  myListIds={myListIds}
                  onOpenDetail={(item) => openDetailModal({ item })}
                  onToggleMyList={(item) => void toggleMyList(item)}
                  onSeeAll={() => handleSelectTab('movies')}
                />

                <PosterShelf
                  id="series-shelf"
                  focusKey="SHELF_SERIES"
                  title="Trending Series"
                  items={homeCatalog.series}
                  myListIds={myListIds}
                  onOpenDetail={(item) => openDetailModal({ item })}
                  onToggleMyList={(item) => void toggleMyList(item)}
                  onSeeAll={() => handleSelectTab('series')}
                />

                <PosterShelf
                  id="anime-shelf"
                  focusKey="SHELF_ANIME"
                  title="Trending Anime"
                  items={homeCatalog.anime}
                  myListIds={myListIds}
                  onOpenDetail={(item) => openDetailModal({ item })}
                  onToggleMyList={(item) => void toggleMyList(item)}
                  onSeeAll={() => handleSelectTab('series')}
                />
              </>
            )}

            {activeTab === 'search' && (
              <SpatialSection focusKey="TAB_SEARCH" ariaLabelledBy="stage-heading" className="pt-1">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <span className="section-accent-bar" aria-hidden="true" />
                    <h1
                      id="stage-heading"
                      tabIndex={-1}
                      className="font-display text-2xl font-semibold text-white"
                    >
                      Search Catalogue
                    </h1>
                  </div>

                  <FocusableActionButton
                    focusKey="SEARCH_SURPRISE"
                    onPress={handleSurprisePick}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-bright)] bg-white/[0.05] px-4 py-1.5 text-xs font-medium text-white hover:bg-white/[0.12]"
                  >
                    <SparklesIcon className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                    <span>Surprise Pick</span>
                  </FocusableActionButton>
                </div>

                {/* Live Search Input (pauses spatial nav while focused for typing/Backspace) */}
                <div className="mt-5 flex items-center gap-3 rounded-2xl border border-[var(--border-bright)] bg-[#0b0c15] px-4 py-3.5 focus-within:border-[var(--accent)]">
                  <SearchIcon className="h-5 w-5 shrink-0 text-[var(--ink-silver)]" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={searchQuery}
                    onFocus={() => pauseSpatialNav()}
                    onBlur={() => resumeSpatialNav()}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' || e.key === 'Enter') {
                        e.preventDefault();
                        searchInputRef.current?.blur();
                        resumeSpatialNav();
                        setSpatialFocus('SEARCH_FILTER_all');
                      }
                    }}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search TMDb movies, series, and AniList anime..."
                    aria-label="Search TMDb and AniList"
                    className="w-full bg-transparent text-sm text-white placeholder:text-[var(--ink-dim)] focus-visible:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search query"
                      className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--ink-silver)] hover:bg-white/10 hover:text-white"
                    >
                      <CloseIcon className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div
                  role="group"
                  aria-label="Filter by media type"
                  className="mt-4 flex flex-wrap items-center gap-2 py-1"
                >
                  {SEARCH_TYPE_OPTIONS.map((typeOpt) => {
                    const active = searchTypeFilter === typeOpt.id;
                    return (
                      <FocusableActionButton
                        key={typeOpt.id}
                        focusKey={`SEARCH_FILTER_${typeOpt.id}`}
                        active={active}
                        onPress={() => setSearchTypeFilter(typeOpt.id)}
                        className={`rounded-full px-4 py-1.5 text-xs font-medium ${
                          active
                            ? 'active-chip bg-white font-semibold text-[#050508]'
                            : 'border border-[var(--border-faint)] bg-white/[0.04] text-[var(--ink-silver)] hover:text-white'
                        }`}
                      >
                        {typeOpt.label}
                      </FocusableActionButton>
                    );
                  })}
                  {searchLoading && (
                    <span className="ml-2 font-tech text-xs text-[var(--accent)]">
                      Searching...
                    </span>
                  )}
                </div>

                {displayedSearchResults.length === 0 ? (
                  <div className="mt-10 rounded-3xl border border-dashed border-[var(--border-bright)] bg-white/[0.02] py-20 text-center">
                    <p className="font-display text-lg font-medium text-white">
                      {searchLoading ? 'Querying TMDb & AniList...' : 'No matching titles found'}
                    </p>
                    <p className="mt-1 text-xs text-[var(--ink-silver)]">
                      Try another title or switch media type filter.
                    </p>
                  </div>
                ) : (
                  <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
                    {displayedSearchResults.map((item) => (
                      <PosterGridCard
                        key={item.id}
                        focusPrefix="SEARCH"
                        item={item}
                        inMyList={myListIds.has(item.id)}
                        onOpenDetail={(target) => openDetailModal({ item: target })}
                        onToggleMyList={(target) => void toggleMyList(target)}
                      />
                    ))}
                  </div>
                )}
              </SpatialSection>
            )}

            {activeTab === 'movies' && (
              <SpatialSection focusKey="TAB_MOVIES" ariaLabelledBy="stage-heading" className="pt-1">
                <div className="mb-6 flex items-center gap-3">
                  <span className="section-accent-bar" aria-hidden="true" />
                  <h1
                    id="stage-heading"
                    tabIndex={-1}
                    className="font-display text-2xl font-semibold text-white"
                  >
                    Movies
                  </h1>
                  <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 font-tech text-[11px] text-[var(--ink-silver)]">
                    {homeCatalog.movies.length}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
                  {homeCatalog.movies.map((item) => (
                    <PosterGridCard
                      key={item.id}
                      focusPrefix="MOVIES"
                      item={item}
                      inMyList={myListIds.has(item.id)}
                      onOpenDetail={(target) => openDetailModal({ item: target })}
                      onToggleMyList={(target) => void toggleMyList(target)}
                    />
                  ))}
                </div>
              </SpatialSection>
            )}

            {activeTab === 'series' && (
              <SpatialSection focusKey="TAB_SERIES" ariaLabelledBy="stage-heading" className="pt-1">
                <div className="mb-6 flex items-center gap-3">
                  <span className="section-accent-bar" aria-hidden="true" />
                  <h1
                    id="stage-heading"
                    tabIndex={-1}
                    className="font-display text-2xl font-semibold text-white"
                  >
                    Series &amp; Anime
                  </h1>
                  <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 font-tech text-[11px] text-[var(--ink-silver)]">
                    {seriesAndAnime.length}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
                  {seriesAndAnime.map((item) => (
                    <PosterGridCard
                      key={item.id}
                      focusPrefix="SERIES"
                      item={item}
                      inMyList={myListIds.has(item.id)}
                      onOpenDetail={(target) => openDetailModal({ item: target })}
                      onToggleMyList={(target) => void toggleMyList(target)}
                    />
                  ))}
                </div>
              </SpatialSection>
            )}

            {activeTab === 'live' && (
              <SpatialSection focusKey="TAB_LIVE" ariaLabelledBy="stage-heading" className="pt-1">
                <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <span className="section-accent-bar" aria-hidden="true" />
                    <h1
                      id="stage-heading"
                      tabIndex={-1}
                      className="font-display text-2xl font-semibold text-white"
                    >
                      Live TV Channels
                    </h1>
                  </div>

                  <FocusableActionButton
                    focusKey="LIVETV_REFRESH"
                    onPress={() => void loadLiveTvChannels()}
                    className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-white/[0.05] px-4 py-1.5 font-tech text-[11px] text-white hover:bg-white/[0.12]"
                  >
                    <span className="live-dot h-2 w-2 rounded-full bg-rose-500" aria-hidden="true" />
                    <span>{liveLoading ? 'SYNCING EPG...' : 'REFRESH GUIDE'}</span>
                  </FocusableActionButton>
                </div>

                {liveError && (
                  <p className="mb-4 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                    {liveError}
                  </p>
                )}

                {liveLoading && liveChannels.length === 0 ? (
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                    {[1, 2, 3, 4].map((n) => (
                      <div
                        key={n}
                        className="h-36 animate-pulse rounded-[24px] border border-white/[0.06] bg-[#0a0b13]"
                      />
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                    {liveChannels.map((ch) => (
                      <LiveChannelCard
                        key={ch.id}
                        channel={ch}
                        onTuneIn={() => void handleTuneLiveChannel(ch)}
                      />
                    ))}
                  </div>
                )}
              </SpatialSection>
            )}

            {activeTab === 'mylist' && (
              <SpatialSection focusKey="TAB_MYLIST" ariaLabelledBy="stage-heading" className="pt-1">
                <div className="mb-6 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <span className="section-accent-bar" aria-hidden="true" />
                    <h1
                      id="stage-heading"
                      tabIndex={-1}
                      className="font-display text-2xl font-semibold text-white"
                    >
                      My List
                    </h1>
                    <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 font-tech text-[11px] text-[var(--ink-silver)]">
                      {myListMediaItems.length}
                    </span>
                  </div>
                </div>

                {myListMediaItems.length === 0 ? (
                  <div className="rounded-[28px] border border-dashed border-[var(--border-bright)] bg-white/[0.02] px-6 py-20 text-center">
                    <p className="font-display text-xl font-medium text-white">
                      Your list is currently empty
                    </p>
                    <p className="mt-1.5 text-xs text-[var(--ink-silver)]">
                      Save any movie, series, or anime to store it in your local SQLite watchlist.
                    </p>
                    <FocusableActionButton
                      focusKey="MYLIST_BROWSE_HOME"
                      onPress={() => handleSelectTab('home')}
                      className="mt-6 rounded-full bg-white px-6 py-2.5 text-xs font-semibold text-[#050508]"
                    >
                      Browse Home
                    </FocusableActionButton>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
                    {myListMediaItems.map((item) => (
                      <PosterGridCard
                        key={item.id}
                        focusPrefix="MYLIST"
                        item={item}
                        inMyList
                        onOpenDetail={(target) => openDetailModal({ item: target })}
                        onToggleMyList={(target) => void toggleMyList(target)}
                      />
                    ))}
                  </div>
                )}

                <ContinueWatchingRow
                  items={watchProgress}
                  onResume={(record) =>
                    openDetailModal({
                      item: parseMediaFromProgress(record),
                      season: record.season || 1,
                      episode: record.episode || 1,
                      resumeSec: Math.floor(record.positionSec),
                    })
                  }
                  onSeeAll={() => handleSelectTab('home')}
                />
              </SpatialSection>
            )}
          </main>
        </div>

        {/* Live mpv Playback Control Dock */}
        <MpvControlBar playback={playbackState} onStateUpdate={setPlaybackState} />

        {/* Home Screen Pairing QR Badge */}
        <QrPairingBadge
          visible={
            !authLocked &&
            prefs.showPairingQr &&
            activeTab === 'home' &&
            playbackState.status === 'idle' &&
            !detailTarget &&
            !settingsOpen &&
            !fallbackPlayback
          }
        />

        {/* Native Top-Layer Modals */}
        <TitleDetailDialog
          item={detailTarget?.item ?? null}
          initialSeason={detailTarget?.season}
          initialEpisode={detailTarget?.episode}
          resumeSec={detailTarget?.resumeSec}
          inMyList={detailTarget ? myListIds.has(detailTarget.item.id) : false}
          onClose={closeDetailModal}
          onToggleMyList={(item) => void toggleMyList(item)}
          onPlaybackStarted={(state) => setPlaybackState(state)}
          onFallbackPlay={(fallbackTarget) => setFallbackPlayback(fallbackTarget)}
        />

        <ScreeningRoomDialog target={fallbackPlayback} onClose={closeFallbackPlayer} />

        <SettingsDialog
          isOpen={settingsOpen}
          activeApp={activeApp}
          activeUser={activeUser}
          prefs={prefs}
          onChangePrefs={setPrefs}
          onLockTv={() => void handleLockTv()}
          onClose={closeSettingsModal}
        />

        {/* OLED TV Lock Screen Overlay */}
        <TvLockScreen locked={authLocked} lockNonce={lockNonce} />
      </div>
    </FocusContext.Provider>
  );
}

export function App() {
  const [isRemote, setIsRemote] = useState<boolean>(isRemotePath);

  useEffect(() => {
    const onPopState = () => setIsRemote(isRemotePath());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (isRemote) {
    return <RemoteController />;
  }

  initSpatialNavigation();
  return <TvApp />;
}

export default App;
