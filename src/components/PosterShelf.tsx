import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { UnifiedMedia } from '../api/client';
import { scrollSpatialIntoView } from '../utils/spatial';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  InfoIcon,
  PlayIcon,
  PlusIcon,
  StarIcon,
} from './Icons';

interface PosterShelfProps {
  id: string;
  focusKey: string;
  title: string;
  items: UnifiedMedia[];
  myListIds: Set<string>;
  onOpenDetail: (item: UnifiedMedia) => void;
  onToggleMyList: (item: UnifiedMedia) => void;
  onSeeAll?: () => void;
}

function ShelfPosterCard({
  shelfKey,
  item,
  index,
  total,
  inList,
  onOpenDetail,
  onToggleMyList,
}: {
  shelfKey: string;
  item: UnifiedMedia;
  index: number;
  total: number;
  inList: boolean;
  onOpenDetail: (item: UnifiedMedia) => void;
  onToggleMyList: (item: UnifiedMedia) => void;
}) {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    focusKey: `${shelfKey}_CARD_${item.id}`,
    onEnterPress: () => onOpenDetail(item),
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  return (
    <article
      data-poster-slide
      role="group"
      aria-roledescription="slide"
      aria-label={`${index + 1} of ${total}: ${item.title}`}
      className={`popular-slide media-card group flex flex-col ${
        focused ? 'spatial-focused rounded-[22px]' : ''
      }`}
    >
      <div
        className={`spatial-focus-lift relative aspect-[2/3] w-full overflow-hidden rounded-[22px] border border-white/[0.08] bg-[#0c0d16] shadow-[0_18px_42px_rgba(0,0,0,0.72)] transition-all duration-300 group-hover:-translate-y-1.5 group-hover:border-white/[0.24] group-hover:shadow-[0_24px_54px_rgba(0,0,0,0.88)] ${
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
                'linear-gradient(to top var(--in-oklab), rgba(4,4,8,0.9) 0%, rgba(4,4,8,0.16) 46%, transparent 100%)',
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
              aria-pressed={inList}
              aria-label={inList ? `Remove ${item.title} from My List` : `Add ${item.title} to My List`}
              onClick={() => onToggleMyList(item)}
              className={`pointer-events-auto flex h-7 w-7 items-center justify-center rounded-full border backdrop-blur-md ${
                inList
                  ? 'active-chip border-white/40 bg-white/25 text-white'
                  : 'border-white/20 bg-black/55 text-white hover:bg-white/20'
              }`}
            >
              {inList ? <CheckIcon className="h-3.5 w-3.5" /> : <PlusIcon className="h-3.5 w-3.5" />}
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

export function PosterShelf({
  id,
  focusKey: shelfFocusKey,
  title,
  items,
  myListIds,
  onOpenDetail,
  onToggleMyList,
  onSeeAll,
}: PosterShelfProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const prevBtnRef = useRef<HTMLButtonElement>(null);
  const nextBtnRef = useRef<HTMLButtonElement>(null);

  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(items.length > 1);
  const [statusMessage, setStatusMessage] = useState('');

  const settledIdxRef = useRef(0);
  const hasInteractedRef = useRef(false);

  const { ref: sectionRef, focusKey } = useFocusable<HTMLElement>({
    focusKey: shelfFocusKey,
    trackChildren: true,
    saveLastFocusedChild: true,
  });

  const {
    ref: seeAllRef,
    focused: seeAllFocused,
    focusSelf: focusSeeAll,
  } = useFocusable<HTMLButtonElement>({
    focusKey: `${shelfFocusKey}_SEE_ALL`,
    onEnterPress: () => onSeeAll?.(),
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  const getSlides = useCallback(() => {
    const track = trackRef.current;
    if (!track) return [] as HTMLElement[];
    return Array.from(track.querySelectorAll<HTMLElement>('[data-poster-slide]'));
  }, []);

  const getNearestIndex = useCallback(() => {
    const track = trackRef.current;
    const slides = getSlides();
    if (!track || slides.length === 0) return 0;
    const left = track.scrollLeft;
    let closest = 0;
    let minDist = Number.POSITIVE_INFINITY;
    slides.forEach((el, idx) => {
      const dist = Math.abs(el.offsetLeft - left);
      if (dist < minDist) {
        minDist = dist;
        closest = idx;
      }
    });
    return closest;
  }, [getSlides]);

  const syncBounds = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    const nextCanPrev = track.scrollLeft > 4;
    const nextCanNext = track.scrollLeft < maxScroll - 4;

    if (!nextCanPrev && document.activeElement === prevBtnRef.current) {
      nextBtnRef.current?.focus();
    } else if (!nextCanNext && document.activeElement === nextBtnRef.current) {
      prevBtnRef.current?.focus();
    }

    setCanPrev(nextCanPrev);
    setCanNext(nextCanNext);
  }, []);

  const stepTrack = (direction: -1 | 1) => {
    const track = trackRef.current;
    const slides = getSlides();
    if (!track || slides.length === 0) return;

    hasInteractedRef.current = true;
    const current = getNearestIndex();
    const targetIdx = Math.max(0, Math.min(slides.length - 1, current + direction * 2));
    const slide = slides[targetIdx];
    if (!slide) return;

    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.scrollBy({
      left: slide.offsetLeft - track.scrollLeft,
      behavior: prefersReduced ? 'auto' : 'smooth',
    });
  };

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    let timer: number | null = null;
    const supportsScrollEnd = 'onscrollend' in window;

    const handleSettled = () => {
      syncBounds();
      const idx = getNearestIndex();
      if (hasInteractedRef.current && idx !== settledIdxRef.current && items[idx]) {
        setStatusMessage(`Showing ${idx + 1} of ${items.length}: ${items[idx].title}`);
      }
      settledIdxRef.current = idx;
    };

    const onScroll = () => {
      hasInteractedRef.current = true;
      syncBounds();
      if (!supportsScrollEnd) {
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(handleSettled, 130);
      }
    };

    track.addEventListener('scroll', onScroll, { passive: true });
    if (supportsScrollEnd) {
      track.addEventListener('scrollend', handleSettled);
    }

    const frame = window.requestAnimationFrame(syncBounds);
    return () => {
      window.cancelAnimationFrame(frame);
      track.removeEventListener('scroll', onScroll);
      if (supportsScrollEnd) {
        track.removeEventListener('scrollend', handleSettled);
      }
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [items, getNearestIndex, syncBounds]);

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
      <section
        ref={sectionRef}
        id={id}
        aria-roledescription="carousel"
        aria-label={title}
        className="mt-9"
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="section-accent-bar" aria-hidden="true" />
            <h2 className="font-display text-[1.22rem] font-semibold tracking-[-0.01em] text-white">
              {title}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              ref={prevBtnRef}
              type="button"
              disabled={!canPrev}
              onClick={() => stepTrack(-1)}
              aria-label={`Scroll ${title} left`}
              style={{ touchAction: 'manipulation' }}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-faint)] bg-white/[0.04] text-[var(--ink-silver)] hover:border-[var(--border-bright)] hover:bg-white/[0.1] hover:text-white"
            >
              <ChevronLeftIcon className="h-3.5 w-3.5" />
            </button>
            <button
              ref={nextBtnRef}
              type="button"
              disabled={!canNext}
              onClick={() => stepTrack(1)}
              aria-label={`Scroll ${title} right`}
              style={{ touchAction: 'manipulation' }}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-faint)] bg-white/[0.04] text-[var(--ink-silver)] hover:border-[var(--border-bright)] hover:bg-white/[0.1] hover:text-white"
            >
              <ChevronRightIcon className="h-3.5 w-3.5" />
            </button>

            {onSeeAll && (
              <button
                ref={seeAllRef}
                type="button"
                onClick={() => {
                  focusSeeAll();
                  onSeeAll();
                }}
                className={`ml-1 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-[var(--ink-silver)] hover:bg-white/[0.06] hover:text-white ${
                  seeAllFocused ? 'spatial-focused text-white' : ''
                }`}
              >
                <span>See all</span>
                <ChevronRightIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div
          ref={trackRef}
          role="group"
          aria-label={`${title} posters`}
          className="fade-row-x popular-track"
        >
          {items.map((item, idx) => (
            <ShelfPosterCard
              key={item.id}
              shelfKey={shelfFocusKey}
              item={item}
              index={idx}
              total={items.length}
              inList={myListIds.has(item.id)}
              onOpenDetail={onOpenDetail}
              onToggleMyList={onToggleMyList}
            />
          ))}
        </div>

        <p className="sr-only-live" role="status" aria-live="polite">
          {statusMessage}
        </p>
      </section>
    </FocusContext.Provider>
  );
}
