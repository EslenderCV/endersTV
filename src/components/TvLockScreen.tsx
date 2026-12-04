import { useEffect, useMemo, useState } from 'react';
import { encode } from 'uqr';
import { fetchHealth } from '../api/client';
import { LockIcon, PrismDeltaLogo } from './Icons';

interface TvLockScreenProps {
  locked: boolean;
  lockNonce: string;
}

function getInitialOrigin(): string {
  if (typeof window === 'undefined') return 'http://localhost:3000';
  return window.location.origin;
}

function formatClock(now: Date): { time: string; date: string } {
  const time = now.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
  const date = now.toLocaleDateString([], {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
  return { time, date };
}

function formatShortPairingUrl(fullUrl: string): string {
  try {
    const parsed = new URL(fullUrl);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return fullUrl;
  }
}

export function TvLockScreen({ locked, lockNonce }: TvLockScreenProps) {
  const [baseOrigin, setBaseOrigin] = useState<string>(getInitialOrigin);
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (!locked || typeof window === 'undefined') return;
    const host = window.location.hostname;
    if (host !== 'localhost' && host !== '127.0.0.1') {
      return;
    }

    let cancelled = false;
    fetchHealth()
      .then((health) => {
        if (cancelled) return;
        const lanOrigin = health.lanUrls?.[0];
        if (lanOrigin) {
          setBaseOrigin(lanOrigin.replace(/\/$/, ''));
        }
      })
      .catch(() => {
        // Fallback to window.location.origin
      });

    return () => {
      cancelled = true;
    };
  }, [locked]);

  useEffect(() => {
    if (!locked) return;
    const interval = window.setInterval(() => {
      setNow(new Date());
    }, 15_000);
    return () => window.clearInterval(interval);
  }, [locked]);

  const pairingUrl = useMemo(() => {
    const query = lockNonce ? `?nonce=${encodeURIComponent(lockNonce)}` : '';
    return `${baseOrigin}/remote${query}`;
  }, [baseOrigin, lockNonce]);

  const qrSvg = useMemo(() => {
    const encoded = encode(pairingUrl, { ecc: 'M', border: 0 });
    const parts: string[] = [];
    for (let y = 0; y < encoded.size; y++) {
      const row = encoded.data[y];
      for (let x = 0; x < encoded.size; x++) {
        if (row[x]) {
          parts.push(`M${x},${y}h1v1h-1z`);
        }
      }
    }
    return {
      size: encoded.size,
      pathData: parts.join(''),
    };
  }, [pairingUrl]);

  const clock = formatClock(now);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="endersTV Lock Screen"
      aria-hidden={!locked}
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#040407] px-6 text-white transition-opacity duration-500 ${
        locked ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      }`}
    >
      {/* Top Bioluminescent Eclipse Glow */}
      <div
        className="pointer-events-none absolute inset-x-0 -top-24 h-80 opacity-85"
        style={{
          background:
            'radial-gradient(55% 95% at 50% 0%, color-mix(in oklab, var(--accent) 30%, transparent) 0%, transparent 75%)',
        }}
        aria-hidden="true"
      />

      <div className="relative z-10 flex w-full max-w-md flex-col items-center text-center">
        {/* Brand Mark */}
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/15 bg-[#090a12] shadow-[0_0_32px_-4px_var(--accent)]">
            <PrismDeltaLogo className="h-7 w-7" />
          </div>
          <span className="font-display text-2xl font-semibold tracking-tight text-white">
            enders<span style={{ color: 'var(--accent)' }}>TV</span>
          </span>
        </div>

        {/* Time & Date */}
        <div className="mt-7">
          <p className="font-display text-6xl font-light tracking-tight tabular-nums text-white sm:text-7xl">
            {clock.time}
          </p>
          <p className="mt-1.5 font-tech text-xs uppercase tracking-[0.22em] text-[var(--ink-silver)]">
            {clock.date}
          </p>
        </div>

        {/* Pairing QR Card */}
        <div className="mt-10 flex flex-col items-center rounded-[30px] border border-white/14 bg-[#090a12]/90 p-6 shadow-[0_28px_80px_rgba(0,0,0,0.92),0_0_50px_-18px_var(--accent)] backdrop-blur-xl">
          <div className="overflow-hidden rounded-2xl bg-white p-3 shadow-[0_0_28px_-4px_var(--accent)]">
            <svg
              viewBox={`-1 -1 ${qrSvg.size + 2} ${qrSvg.size + 2}`}
              className="block h-44 w-44 sm:h-48 sm:w-48"
              shapeRendering="crispEdges"
              role="img"
              aria-label={`QR code to unlock endersTV at ${pairingUrl}`}
            >
              <rect
                x={-1}
                y={-1}
                width={qrSvg.size + 2}
                height={qrSvg.size + 2}
                fill="#ffffff"
              />
              <path d={qrSvg.pathData} fill="#040407" />
            </svg>
          </div>

          <div className="mt-5 flex items-center gap-2 text-sm font-medium text-white">
            <LockIcon className="h-4 w-4" style={{ color: 'var(--accent)' }} />
            <span>Scan with your phone to unlock</span>
          </div>

          <p
            className="mt-1.5 max-w-[260px] truncate font-tech text-[11px] text-[var(--ink-dim)]"
            title={pairingUrl}
          >
            {formatShortPairingUrl(pairingUrl)}
          </p>
        </div>
      </div>
    </div>
  );
}
