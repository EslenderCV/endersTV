import { flushSync } from 'react-dom';

/* ==========================================================================
   Modern Web Guidance Compliance Utilities
   - Top-layer discrete display transition probe & exit fallback
   - Dialog closedby="any" light-dismiss pointer fallback
   - Popover Anchor Positioning fallback when position-area is unsupported
   - Progressive View Transitions wrapper
   - SMPTE timecode formatter & optional ambient Web Audio cinema pad
   ========================================================================== */

let supportsDisplayTransition: boolean | undefined;

export function canTransitionDisplay(): boolean {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  void getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransition;
}

export function supportsTopLayerExit(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.CSS?.supports?.('overlay', 'auto') &&
      canTransitionDisplay(),
  );
}

export async function closeTopLayerDialog(dialog: HTMLDialogElement | null): Promise<void> {
  if (!dialog || !dialog.open) return;

  if (!supportsTopLayerExit()) {
    if (dialog.hasAttribute('data-closing')) return;
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((resolve) => window.setTimeout(resolve, 1200)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }

  if (dialog.open) {
    dialog.close();
  }
}

export function attachLightDismissFallback(
  dialog: HTMLDialogElement,
  onRequestClose: () => void,
): () => void {
  if (typeof HTMLDialogElement === 'undefined' || 'closedBy' in HTMLDialogElement.prototype) {
    return () => {};
  }

  const isOutside = (e: PointerEvent) => {
    const rect = dialog.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  };

  let pressedOutside = false;

  const onPointerDown = (e: PointerEvent) => {
    pressedOutside = isOutside(e);
  };

  const onPointerUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e)) {
      onRequestClose();
    }
    pressedOutside = false;
  };

  dialog.addEventListener('pointerdown', onPointerDown);
  dialog.addEventListener('pointerup', onPointerUp);

  return () => {
    dialog.removeEventListener('pointerdown', onPointerDown);
    dialog.removeEventListener('pointerup', onPointerUp);
  };
}

/**
 * Fallback positioning for `[popover].anchored-panel` when CSS `position-area`
 * is unsupported. Runs on `beforetoggle` and clamps cleanly inside the viewport.
 */
export function attachPopoverPositionFallback(
  trigger: HTMLElement | null,
  popover: HTMLElement | null,
  alignEnd = false,
): () => void {
  if (
    !trigger ||
    !popover ||
    (typeof CSS !== 'undefined' && CSS.supports('position-area', 'block-end'))
  ) {
    return () => {};
  }

  const onBeforeToggle = (event: Event) => {
    const toggleEvent = event as ToggleEvent;
    if (toggleEvent.newState !== 'open') return;
    const rect = trigger.getBoundingClientRect();
    const gap = 8;
    const widthGuess = Math.max(popover.offsetWidth, 210);

    let left = alignEnd ? rect.right - widthGuess : rect.left;
    left = Math.max(12, Math.min(window.innerWidth - widthGuess - 12, left));
    const top = Math.min(window.innerHeight - 120, rect.bottom + gap);

    popover.setAttribute('data-fallback-positioned', '');
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  };

  popover.addEventListener('beforetoggle', onBeforeToggle);
  return () => {
    popover.removeEventListener('beforetoggle', onBeforeToggle);
  };
}

export function runViewTransition(update: () => void, afterFinish?: () => void): void {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> };
  };

  if (
    typeof document === 'undefined' ||
    !doc.startViewTransition ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    update();
    if (afterFinish) {
      requestAnimationFrame(afterFinish);
    }
    return;
  }

  const transition = doc.startViewTransition(() => {
    flushSync(() => {
      update();
    });
  });

  if (afterFinish) {
    transition.finished.finally(afterFinish);
  }
}

export function formatTimecode(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const frames = Math.floor((clamped % 1) * 24);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}:${pad(frames)}`;
}

export interface CinemaAudioEngine {
  setMuted: (muted: boolean) => void;
  setPlaying: (playing: boolean) => void;
  dispose: () => void;
}

export function createCinemaAudioEngine(baseFreq: number): CinemaAudioEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let osc1: OscillatorNode | null = null;
  let osc2: OscillatorNode | null = null;
  let isMuted = true;
  let isPlaying = false;

  const ensureNodes = () => {
    if (ctx) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    ctx = new AudioCtx();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    filter.Q.value = 1.2;

    masterGain = ctx.createGain();
    masterGain.gain.value = 0.0001;

    osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.value = baseFreq;

    osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = baseFreq * 1.498;

    const subGain = ctx.createGain();
    subGain.gain.value = 0.25;

    osc1.connect(filter);
    osc2.connect(subGain);
    subGain.connect(filter);
    filter.connect(masterGain);
    masterGain.connect(ctx.destination);

    osc1.start();
    osc2.start();
  };

  const syncGain = () => {
    if (!ctx || !masterGain) return;
    const now = ctx.currentTime;
    const target = !isMuted && isPlaying ? 0.065 : 0.0001;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setTargetAtTime(target, now, 0.28);
  };

  return {
    setMuted(muted: boolean) {
      isMuted = muted;
      if (!muted) {
        ensureNodes();
        if (ctx?.state === 'suspended') {
          void ctx.resume();
        }
      }
      syncGain();
    },
    setPlaying(playing: boolean) {
      isPlaying = playing;
      if (!isMuted && playing) {
        ensureNodes();
        if (ctx?.state === 'suspended') {
          void ctx.resume();
        }
      }
      syncGain();
    },
    dispose() {
      if (osc1) {
        try {
          osc1.stop();
        } catch {
          // ignore
        }
      }
      if (osc2) {
        try {
          osc2.stop();
        } catch {
          // ignore
        }
      }
      if (ctx) {
        void ctx.close();
      }
      ctx = null;
      masterGain = null;
      osc1 = null;
      osc2 = null;
    },
  };
}
