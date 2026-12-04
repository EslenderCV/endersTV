import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { UnifiedMedia } from '../api/client';
import { scrollSpatialIntoView } from '../utils/spatial';
import { CheckIcon, FlameIcon, PlayIcon, PlusIcon } from './Icons';

interface HeroBannerProps {
  items: UnifiedMedia[];
  activeIndex: number;
  inMyList: boolean;
  isLoading?: boolean;
  onSelectIndex: (index: number) => void;
  onPlay: (item: UnifiedMedia) => void;
  onOpenDetail: (item: UnifiedMedia) => void;
  onToggleMyList: (item: UnifiedMedia) => void;
}

function HeroSlideDash({
  index,
  title,
  isCurrent,
  onSelect,
}: {
  index: number;
  title: string;
  isCurrent: boolean;
  onSelect: () => void;
}) {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    focusKey: `HERO_DASH_${index}`,
    onEnterPress: onSelect,
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  return (
    <button
      ref={ref}
      type="button"
      aria-current={isCurrent ? 'true' : undefined}
      aria-label={`Featured slide ${index + 1}: ${title}`}
      onClick={() => {
        focusSelf();
        onSelect();
      }}
      className={`group/dot flex h-7 items-center rounded-full px-1 ${
        focused ? 'spatial-focused' : ''
      }`}
    >
      <span
        className={`block h-[4px] rounded-full transition-all duration-300 ${
          isCurrent
            ? 'w-7 bg-white shadow-[0_0_10px_rgba(255,255,255,0.7)]'
            : 'w-4 bg-white/28 group-hover/dot:bg-white/55'
        }`}
      />
    </button>
  );
}

export function HeroBanner({
  items,
  activeIndex,
  inMyList,
  isLoading,
  onSelectIndex,
  onPlay,
  onOpenDetail,
  onToggleMyList,
}: HeroBannerProps) {
  const { ref: sectionRef, focusKey } = useFocusable<HTMLElement>({
    focusKey: 'HERO_BANNER',
    trackChildren: true,
    saveLastFocusedChild: true,
    preferredChildFocusKey: 'HERO_PLAY',
  });

  const item = items.length > 0 ? items[activeIndex % items.length] : null;

  const {
    ref: titleBtnRef,
    focused: titleFocused,
    focusSelf: focusTitle,
  } = useFocusable<HTMLButtonElement>({
    focusKey: 'HERO_TITLE',
    onEnterPress: () => {
      if (item) onOpenDetail(item);
    },
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  const {
    ref: playBtnRef,
    focused: playFocused,
    focusSelf: focusPlay,
  } = useFocusable<HTMLButtonElement>({
    focusKey: 'HERO_PLAY',
    onEnterPress: () => {
      if (item) onPlay(item);
    },
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  const {
    ref: listBtnRef,
    focused: listFocused,
    focusSelf: focusList,
  } = useFocusable<HTMLButtonElement>({
    focusKey: 'HERO_MYLIST',
    onEnterPress: () => {
      if (item) onToggleMyList(item);
    },
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  if (isLoading && !item) {
    return (
      <section aria-label="Featured title loading" className="relative">
        <div className="min-h-[360px] w-full animate-pulse rounded-[28px] border border-white/[0.08] bg-[#0b0c14] p-8 sm:min-h-[420px] lg:min-h-[445px]" />
      </section>
    );
  }

  if (!item) {
    return null;
  }

  const badgeLabel =
    item.type === 'anime' ? 'Trending Anime' : item.type === 'series' ? 'Trending Series' : 'Trending';

  return (
    <FocusContext.Provider value={focusKey}>
      <section ref={sectionRef} aria-label="Featured title" className="relative">
        <article className="group relative flex min-h-[360px] w-full flex-col justify-between overflow-hidden rounded-[28px] border border-white/[0.08] bg-[#08080e] p-6 shadow-[0_30px_90px_rgba(0,0,0,0.82)] sm:min-h-[420px] sm:p-10 lg:min-h-[445px] lg:p-12">
          {/* Widescreen Cinema Backdrop */}
          <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#08080e]">
            {(item.backdrop || item.poster) && (
              <img
                key={item.id}
                src={item.backdrop || item.poster}
                alt={`Featured scene from ${item.title}`}
                fetchPriority="high"
                className="vt-hero-banner h-full w-full object-cover object-center transition-transform duration-1000 ease-out group-hover:scale-[1.03]"
              />
            )}

            <div
              className="absolute inset-0"
              style={{
                background:
                  'linear-gradient(95deg var(--in-oklab), #050508 4%, rgba(5,5,8,0.92) 36%, rgba(5,5,8,0.44) 64%, rgba(5,5,8,0.14) 100%)',
              }}
            />

            <div
              className="absolute inset-0"
              style={{
                background:
                  'linear-gradient(to top var(--in-oklab), rgba(5,5,8,0.86) 0%, transparent 44%, rgba(5,5,8,0.3) 100%)',
              }}
            />
          </div>

          {/* Top-Left Badge */}
          <div className="relative z-10 flex items-center justify-between">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-black/50 px-3.5 py-1.5 text-xs font-medium text-white/95 backdrop-blur-md">
              <FlameIcon className="h-3.5 w-3.5 text-[#ff6b4a]" />
              <span>{badgeLabel}</span>
              {item.year > 0 && (
                <span className="font-tech text-[11px] text-[var(--ink-silver)]">
                  · {item.year}
                </span>
              )}
            </span>
          </div>

          {/* Bottom-Left Headline, Copy & Pill Controls + Bottom-Right Carousel Dashes */}
          <div className="relative z-10 mt-12 flex flex-col items-start justify-between gap-6 sm:flex-row sm:items-end">
            <div className="max-w-lg">
              <button
                ref={titleBtnRef}
                type="button"
                onClick={() => {
                  focusTitle();
                  onOpenDetail(item);
                }}
                className={`rounded-xl px-1 -mx-1 text-left ${
                  titleFocused ? 'spatial-focused' : ''
                }`}
              >
                <h1 className="vt-hero-heading font-display text-4xl font-light tracking-[-0.025em] text-white drop-shadow-[0_6px_28px_rgba(0,0,0,0.75)] sm:text-[4rem] sm:leading-[1.04]">
                  {item.title}
                </h1>
              </button>

              <p className="mt-3.5 line-clamp-3 max-w-md text-[13.5px] leading-relaxed font-normal text-[#c2c7d6] sm:text-[14.5px]">
                {item.overview}
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3.5">
                <button
                  ref={playBtnRef}
                  type="button"
                  onClick={() => {
                    focusPlay();
                    onPlay(item);
                  }}
                  className={`inline-flex items-center gap-2.5 rounded-full bg-white px-7 py-3 text-[13.5px] font-semibold text-[#050508] shadow-[0_10px_32px_rgba(255,255,255,0.18)] hover:bg-white/92 hover:shadow-[0_14px_38px_rgba(255,255,255,0.26)] ${
                    playFocused ? 'spatial-focused scale-105' : ''
                  }`}
                >
                  <PlayIcon className="h-4 w-4" />
                  <span>Play</span>
                </button>

                <button
                  ref={listBtnRef}
                  type="button"
                  aria-pressed={inMyList}
                  onClick={() => {
                    focusList();
                    onToggleMyList(item);
                  }}
                  className={`inline-flex items-center gap-2 rounded-full border px-6 py-3 text-[13.5px] font-medium backdrop-blur-md ${
                    inMyList
                      ? 'active-chip border-white/35 bg-white/18 text-white'
                      : 'border-white/15 bg-white/[0.07] text-white/90 hover:border-white/30 hover:bg-white/[0.13] hover:text-white'
                  } ${listFocused ? 'spatial-focused' : ''}`}
                >
                  {inMyList ? (
                    <CheckIcon className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                  ) : (
                    <PlusIcon className="h-4 w-4" />
                  )}
                  <span>{inMyList ? 'In My List' : 'Add to My List'}</span>
                </button>
              </div>
            </div>

            <div
              role="group"
              aria-label="Choose featured slide"
              className="flex shrink-0 items-center gap-1 self-end"
            >
              {items.map((slide, idx) => (
                <HeroSlideDash
                  key={slide.id}
                  index={idx}
                  title={slide.title}
                  isCurrent={idx === activeIndex}
                  onSelect={() => onSelectIndex(idx)}
                />
              ))}
            </div>
          </div>
        </article>
      </section>
    </FocusContext.Provider>
  );
}
