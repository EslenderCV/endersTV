import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useEffect, useRef } from 'react';
import type { WatchProgressRecord } from '../api/client';
import { scrollSpatialIntoView } from '../utils/spatial';
import { ChevronRightIcon, PlayIcon } from './Icons';

interface ContinueWatchingRowProps {
  items: WatchProgressRecord[];
  onResume: (record: WatchProgressRecord) => void;
  onSeeAll: () => void;
}

function formatRemaining(record: WatchProgressRecord): string {
  if (record.season > 0 && record.episode > 0) {
    return `S${record.season} · E${record.episode}`;
  }
  const remainingMin = Math.max(
    1,
    Math.round((record.durationSec - record.positionSec) / 60),
  );
  const hours = Math.floor(remainingMin / 60);
  const mins = remainingMin % 60;
  return hours > 0 ? `${hours}h ${mins}m left` : `${mins}m left`;
}

function ContinueWatchingCard({
  record,
  onResume,
}: {
  record: WatchProgressRecord;
  onResume: (record: WatchProgressRecord) => void;
}) {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    focusKey: `CW_CARD_${record.mediaId}_${record.season}_${record.episode}`,
    onEnterPress: () => onResume(record),
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  const meta = record.metadata ?? {};
  const title =
    typeof meta.title === 'string' && meta.title ? meta.title : record.mediaId;
  const backdrop =
    typeof meta.backdrop === 'string' && meta.backdrop
      ? meta.backdrop
      : typeof meta.poster === 'string'
        ? meta.poster
        : '';

  return (
    <article className="cw-slide">
      <button
        ref={ref}
        type="button"
        onClick={() => {
          focusSelf();
          onResume(record);
        }}
        aria-label={`Resume ${title} (${formatRemaining(record)})`}
        className={`spatial-focus-lift group relative block aspect-[16/9.2] w-full overflow-hidden rounded-[20px] border border-white/[0.08] bg-[#0c0d14] text-left shadow-[0_14px_36px_rgba(0,0,0,0.65)] transition-all duration-300 hover:-translate-y-0.5 hover:border-white/[0.22] ${
          focused ? 'spatial-focused' : ''
        }`}
      >
        {backdrop && (
          <img
            src={backdrop}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
          />
        )}

        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(to top var(--in-oklab), rgba(5,5,10,0.92) 0%, rgba(5,5,10,0.34) 48%, rgba(5,5,10,0.06) 100%)',
          }}
        />

        <div className="absolute inset-x-4 bottom-5 flex items-center gap-3">
          <span
            aria-hidden="true"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/25 bg-black/55 text-white backdrop-blur-md transition-all duration-200 group-hover:scale-108 group-hover:border-white group-hover:bg-white group-hover:text-[#050508]"
          >
            <PlayIcon className="h-3.5 w-3.5 translate-x-[1px]" />
          </span>

          <div className="min-w-0 flex-1">
            <p className="truncate text-[13.5px] font-semibold text-white">{title}</p>
            <p className="mt-0.5 truncate text-[11.5px] text-[var(--ink-silver)]">
              {formatRemaining(record)}
            </p>
          </div>
        </div>

        <span
          aria-hidden="true"
          className="absolute inset-x-4 bottom-2.5 h-[3.5px] overflow-hidden rounded-full bg-white/16"
        >
          <span
            className="block h-full rounded-full"
            style={{
              width: `${record.percent}%`,
              background: 'linear-gradient(90deg, var(--accent), var(--accent-secondary))',
              boxShadow: '0 0 10px var(--accent)',
            }}
          />
        </span>
      </button>
    </article>
  );
}

export function ContinueWatchingRow({
  items,
  onResume,
  onSeeAll,
}: ContinueWatchingRowProps) {
  const trackRef = useRef<HTMLDivElement>(null);

  const { ref: sectionRef, focusKey } = useFocusable<HTMLElement>({
    focusKey: 'ROW_CONTINUE_WATCHING',
    trackChildren: true,
    saveLastFocusedChild: true,
  });

  const {
    ref: seeAllRef,
    focused: seeAllFocused,
    focusSelf: focusSeeAll,
  } = useFocusable<HTMLButtonElement>({
    focusKey: 'CW_SEE_ALL',
    onEnterPress: onSeeAll,
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    if (typeof CSS !== 'undefined' && CSS.supports('animation-timeline', 'scroll()')) {
      return;
    }

    const first = track.firstElementChild;
    const last = track.lastElementChild;
    if (!first || !last) return;

    const obs = new IntersectionObserver(
      (entries) => {
        for (const { target, intersectionRatio } of entries) {
          if (target === first) track.classList.toggle('more-start', intersectionRatio < 1);
          if (target === last) track.classList.toggle('more-end', intersectionRatio < 1);
        }
      },
      { root: track, threshold: 1, rootMargin: '1px' },
    );

    obs.observe(first);
    obs.observe(last);
    return () => obs.disconnect();
  }, [items.length]);

  if (items.length === 0) return null;

  return (
    <FocusContext.Provider value={focusKey}>
      <section ref={sectionRef} aria-labelledby="cw-heading" className="mt-9">
        <div className="mb-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="section-accent-bar" aria-hidden="true" />
            <h2
              id="cw-heading"
              className="font-display text-[1.22rem] font-semibold tracking-[-0.01em] text-white"
            >
              Continue Watching
            </h2>
          </div>

          <button
            ref={seeAllRef}
            type="button"
            onClick={() => {
              focusSeeAll();
              onSeeAll();
            }}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-[var(--ink-silver)] hover:bg-white/[0.06] hover:text-white ${
              seeAllFocused ? 'spatial-focused text-white' : ''
            }`}
          >
            <span>See all</span>
            <ChevronRightIcon className="h-3.5 w-3.5" />
          </button>
        </div>

        <div
          ref={trackRef}
          role="group"
          aria-label="Continue Watching titles"
          className="fade-row-x cw-track"
        >
          {items.map((record) => (
            <ContinueWatchingCard
              key={`${record.mediaId}:${record.season}:${record.episode}`}
              record={record}
              onResume={onResume}
            />
          ))}
        </div>
      </section>
    </FocusContext.Provider>
  );
}
