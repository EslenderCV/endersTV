import {
  getCurrentFocusKey,
  init,
  navigateByDirection,
  pause,
  resume,
  setFocus,
} from '@noriginmedia/norigin-spatial-navigation';

let initialized = false;

export function initSpatialNavigation(): void {
  if (initialized || typeof window === 'undefined') return;
  init({
    debug: false,
    visualDebug: false,
    throttle: 0,
    distanceCalculationMethod: 'center',
  });
  initialized = true;
}

export function scrollSpatialIntoView(el: HTMLElement | null): void {
  if (!el) return;
  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({
    behavior: prefersReduced ? 'auto' : 'smooth',
    block: 'nearest',
    inline: 'center',
  });
}

export {
  getCurrentFocusKey,
  navigateByDirection,
  pause as pauseSpatialNav,
  resume as resumeSpatialNav,
  setFocus as setSpatialFocus,
};
