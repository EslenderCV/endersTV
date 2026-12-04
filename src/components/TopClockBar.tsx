import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useEffect, useState } from 'react';
import { scrollSpatialIntoView } from '../utils/spatial';
import { MenuIcon, PrismDeltaLogo, SearchIcon } from './Icons';

interface TopClockBarProps {
  onOpenSearch: () => void;
  onOpenMobileMenu: () => void;
}

function formatCurrentClock(): string {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date());
}

export function TopClockBar({ onOpenSearch, onOpenMobileMenu }: TopClockBarProps) {
  const [timeLabel, setTimeLabel] = useState<string>(formatCurrentClock);

  const {
    ref: searchBtnRef,
    focused: searchFocused,
    focusSelf: focusSearchBtn,
  } = useFocusable<HTMLButtonElement>({
    focusKey: 'TOP_SEARCH_BTN',
    onEnterPress: onOpenSearch,
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  useEffect(() => {
    const interval = window.setInterval(() => {
      setTimeLabel(formatCurrentClock());
    }, 15_000);
    return () => window.clearInterval(interval);
  }, []);

  return (
    <header className="flex items-center justify-between pt-5 pb-4 lg:justify-end lg:pt-6 lg:pb-4">
      <div className="flex items-center gap-2.5 lg:hidden">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-faint)] bg-white/[0.05] text-white"
        >
          <MenuIcon className="h-4 w-4" />
        </button>
        <PrismDeltaLogo className="h-6 w-6" />
        <span className="font-display text-base font-semibold text-white">
          enders<span style={{ color: 'var(--accent)' }}>TV</span>
        </span>
      </div>

      <div className="flex items-center gap-4 text-[var(--ink-silver)]">
        <button
          ref={searchBtnRef}
          type="button"
          onClick={() => {
            focusSearchBtn();
            onOpenSearch();
          }}
          aria-label="Search titles (Command K or Slash)"
          title="Search (⌘K)"
          className={`flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-silver)] hover:bg-white/[0.08] hover:text-white ${
            searchFocused ? 'spatial-focused text-white bg-white/[0.1]' : ''
          }`}
        >
          <SearchIcon className="h-[18px] w-[18px]" />
        </button>

        <span aria-hidden="true" className="h-4 w-px bg-white/15" />

        <time className="font-display text-[13.5px] font-medium tracking-wide text-white/90">
          {timeLabel}
        </time>
      </div>
    </header>
  );
}
