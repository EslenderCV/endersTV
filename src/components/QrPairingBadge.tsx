import { useEffect, useMemo, useState } from 'react';
import { encode } from 'uqr';
import { fetchHealth } from '../api/client';
import { QrCodeIcon } from './Icons';

interface QrPairingBadgeProps {
  visible: boolean;
  className?: string;
}

function getInitialRemoteUrl(): string {
  if (typeof window === 'undefined') return 'http://localhost:3000/remote';
  return `${window.location.origin}/remote`;
}

function formatShortUrl(fullUrl: string): string {
  try {
    const parsed = new URL(fullUrl);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return fullUrl;
  }
}

export function QrPairingBadge({ visible, className = '' }: QrPairingBadgeProps) {
  const [remoteUrl, setRemoteUrl] = useState<string>(getInitialRemoteUrl);

  useEffect(() => {
    if (!visible || typeof window === 'undefined') return;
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
          setRemoteUrl(`${lanOrigin.replace(/\/$/, '')}/remote`);
        }
      })
      .catch(() => {
        // Fallback silently to window.location.origin/remote
      });

    return () => {
      cancelled = true;
    };
  }, [visible]);

  const qrSvg = useMemo(() => {
    const encoded = encode(remoteUrl, { ecc: 'M', border: 0 });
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
  }, [remoteUrl]);

  if (!visible) return null;

  return (
    <aside
      aria-label="Phone Remote Pairing QR Code"
      className={`fixed right-6 bottom-6 z-30 hidden items-center gap-3.5 rounded-[22px] border border-white/14 bg-[#090a12]/88 p-3 pr-4 shadow-[0_22px_65px_rgba(0,0,0,0.86)] backdrop-blur-xl md:flex ${className}`}
    >
      <div className="shrink-0 overflow-hidden rounded-xl bg-white p-1.5 shadow-[0_0_24px_-6px_var(--accent)]">
        <svg
          viewBox={`-1 -1 ${qrSvg.size + 2} ${qrSvg.size + 2}`}
          className="block h-[76px] w-[76px]"
          shapeRendering="crispEdges"
          role="img"
          aria-label={`QR code to open ${remoteUrl}`}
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

      <div className="min-w-0 max-w-[175px]">
        <div className="flex items-center gap-1.5">
          <QrCodeIcon className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="font-tech text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--accent)]">
            Phone Remote
          </span>
        </div>
        <p className="mt-1 font-display text-xs font-semibold text-white">
          Scan to control TV
        </p>
        <p
          className="mt-0.5 truncate font-tech text-[10px] text-[var(--ink-silver)]"
          title={remoteUrl}
        >
          {formatShortUrl(remoteUrl)}
        </p>
      </div>
    </aside>
  );
}
