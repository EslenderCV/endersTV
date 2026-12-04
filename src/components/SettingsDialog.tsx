import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { changeUserPin, switchApp, type AppId, type PublicUser } from '../api/client';
import { ACCENT_THEMES, type AccentThemeId } from '../data/themes';
import { attachLightDismissFallback, closeTopLayerDialog } from '../utils/modernWeb';
import { pauseSpatialNav, resumeSpatialNav, scrollSpatialIntoView } from '../utils/spatial';
import { CloseIcon, LockIcon } from './Icons';

export interface PlayerPrefs {
  accentTheme: AccentThemeId;
  quality: '4K HDR' | '1080p' | 'Auto';
  showPairingQr: boolean;
}

interface SettingsDialogProps {
  isOpen: boolean;
  activeApp: AppId;
  activeUser: PublicUser | null;
  prefs: PlayerPrefs;
  onChangePrefs: (next: PlayerPrefs) => void;
  onLockTv: () => void;
  onClose: () => void;
}

function SpatialButton({
  focusKey,
  active,
  onPress,
  className,
  children,
}: {
  focusKey: string;
  active?: boolean;
  onPress: () => void;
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

function SettingsModalBody({
  activeApp,
  activeUser,
  prefs,
  onChangePrefs,
  onLockTv,
  onRequestClose,
}: {
  activeApp: AppId;
  activeUser: PublicUser | null;
  prefs: PlayerPrefs;
  onChangePrefs: (next: PlayerPrefs) => void;
  onLockTv: () => void;
  onRequestClose: () => void;
}) {
  const { ref, focusKey, focusSelf } = useFocusable<HTMLDivElement>({
    focusKey: 'SETTINGS_MODAL',
    isFocusBoundary: true,
    trackChildren: true,
    preferredChildFocusKey: 'SETTINGS_DONE',
  });

  const [switchStatus, setSwitchStatus] = useState<string | null>(null);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [pinStatus, setPinStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pinSaving, setPinSaving] = useState(false);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => focusSelf());
    return () => window.cancelAnimationFrame(id);
  }, [focusSelf]);

  const handleSwitchApp = async (app: AppId) => {
    try {
      const res = await switchApp(app);
      setSwitchStatus(
        res.warning ? `${app} active (${res.warning})` : `Switched active TV window to ${app}`,
      );
    } catch (err) {
      setSwitchStatus((err as Error).message);
    }
  };

  const handlePinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}$/.test(currentPin) || !/^\d{4}$/.test(newPin)) {
      setPinStatus({ ok: false, text: 'Enter 4-digit current and new PINs.' });
      return;
    }

    setPinSaving(true);
    setPinStatus(null);
    try {
      await changeUserPin({ currentPin, newPin });
      setCurrentPin('');
      setNewPin('');
      setPinStatus({ ok: true, text: 'PIN updated in SQLite.' });
    } catch (err) {
      setPinStatus({ ok: false, text: (err as Error).message });
    } finally {
      setPinSaving(false);
    }
  };

  return (
    <FocusContext.Provider value={focusKey}>
      <div ref={ref}>
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-faint)] pb-4">
          <div>
            <p
              className="text-[10px] font-semibold uppercase tracking-[0.2em]"
              style={{ color: 'var(--accent)' }}
            >
              endersTV · Orchestrator
            </p>
            <h1
              id="settings-dialog-title"
              className="mt-0.5 font-display text-xl font-semibold text-white"
            >
              Appearance &amp; TV Launcher
            </h1>
          </div>

          <SpatialButton
            focusKey="SETTINGS_CLOSE"
            onPress={onRequestClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.06] text-[var(--ink-silver)] hover:bg-white/[0.15] hover:text-white"
          >
            <CloseIcon className="h-4 w-4" />
          </SpatialButton>
        </div>

        <div className="mt-5 space-y-5 text-sm">
          {/* OLED Accent Glow Selector */}
          <div>
            <p className="mb-2 text-xs font-medium text-[var(--ink-silver)]">
              OLED Accent Glow
            </p>
            <div className="grid grid-cols-3 gap-2">
              {(Object.entries(ACCENT_THEMES) as Array<
                [AccentThemeId, (typeof ACCENT_THEMES)[AccentThemeId]]
              >).map(([id, theme]) => {
                const active = prefs.accentTheme === id;
                return (
                  <SpatialButton
                    key={id}
                    focusKey={`SETTINGS_THEME_${id}`}
                    active={active}
                    onPress={() => onChangePrefs({ ...prefs, accentTheme: id })}
                    className={`flex items-center justify-center gap-2 rounded-xl border py-2.5 px-2 text-xs font-medium ${
                      active
                        ? 'active-chip border-white/40 bg-white/12 text-white'
                        : 'border-[var(--border-faint)] bg-white/[0.03] text-[var(--ink-silver)] hover:text-white'
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: theme.primary }}
                      aria-hidden="true"
                    />
                    <span className="truncate">{theme.label}</span>
                  </SpatialButton>
                );
              })}
            </div>
          </div>

          {/* Kiosk Multi-App Window Switcher */}
          <div>
            <p className="mb-2 text-xs font-medium text-[var(--ink-silver)]">
              TV Kiosk App Switcher (`wmctrl` / Openbox)
            </p>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'enderstv', label: 'endersTV' },
                  { id: 'youtube', label: 'YouTube TV' },
                  { id: 'spotify', label: 'Spotify' },
                ] as const
              ).map((app) => {
                const active = activeApp === app.id;
                return (
                  <SpatialButton
                    key={app.id}
                    focusKey={`SETTINGS_APP_${app.id}`}
                    active={active}
                    onPress={() => void handleSwitchApp(app.id)}
                    className={`rounded-xl border py-2.5 text-xs font-semibold ${
                      active
                        ? 'active-chip border-white/40 bg-white text-[#050508]'
                        : 'border-[var(--border-faint)] bg-white/[0.04] text-[var(--ink-silver)] hover:text-white'
                    }`}
                  >
                    {app.label}
                  </SpatialButton>
                );
              })}
            </div>
            {switchStatus && (
              <p className="mt-2 text-[11px] text-[var(--ink-silver)]">{switchStatus}</p>
            )}
          </div>

          <div>
            <p className="mb-2 text-xs font-medium text-[var(--ink-silver)]">
              Preferred Stream Tier
            </p>
            <div className="grid grid-cols-3 gap-2">
              {(['4K HDR', '1080p', 'Auto'] as const).map((q) => (
                <SpatialButton
                  key={q}
                  focusKey={`SETTINGS_QUAL_${q}`}
                  active={prefs.quality === q}
                  onPress={() => onChangePrefs({ ...prefs, quality: q })}
                  className={`rounded-xl py-2 text-xs font-semibold ${
                    prefs.quality === q
                      ? 'active-chip bg-white text-[#050508]'
                      : 'bg-white/[0.05] text-[var(--ink-silver)] hover:text-white'
                  }`}
                >
                  {q}
                </SpatialButton>
              ))}
            </div>
          </div>

          {/* Phone Remote Pairing QR Toggle */}
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-faint)] bg-white/[0.03] px-4 py-3">
            <div>
              <p className="text-xs font-medium text-white">Phone Remote Pairing QR</p>
              <p className="mt-0.5 text-[11px] text-[var(--ink-dim)]">
                Show scannable `/remote` QR badge on home screen
              </p>
            </div>
            <SpatialButton
              focusKey="SETTINGS_TOGGLE_QR"
              active={prefs.showPairingQr}
              onPress={() => onChangePrefs({ ...prefs, showPairingQr: !prefs.showPairingQr })}
              className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold ${
                prefs.showPairingQr
                  ? 'active-chip bg-white text-[#050508]'
                  : 'border border-white/15 bg-white/[0.05] text-[var(--ink-silver)] hover:text-white'
              }`}
            >
              {prefs.showPairingQr ? 'Shown' : 'Hidden'}
            </SpatialButton>
          </div>

          {/* Security, Lock TV & 4-Digit PIN Change */}
          <div className="rounded-2xl border border-[var(--border-faint)] bg-white/[0.03] p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">
                  Security &amp; PIN{activeUser ? ` (${activeUser.name})` : ''}
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--ink-dim)]">
                  Lock TV screen or update your 4-digit phone unlock PIN
                </p>
              </div>
              <SpatialButton
                focusKey="SETTINGS_LOCK_TV"
                onPress={() => {
                  onRequestClose();
                  onLockTv();
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-rose-400/35 bg-rose-500/15 px-3.5 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
              >
                <LockIcon className="h-3.5 w-3.5" />
                <span>Lock TV</span>
              </SpatialButton>
            </div>

            <form onSubmit={handlePinSubmit} className="mt-3 flex flex-wrap items-center gap-2">
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                pattern="\d{4}"
                value={currentPin}
                onFocus={() => pauseSpatialNav()}
                onBlur={() => resumeSpatialNav()}
                onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="Current PIN"
                aria-label="Current 4-digit PIN"
                className="w-28 rounded-xl border border-white/12 bg-[#06070d] px-3 py-2 font-tech text-xs text-white placeholder:text-[var(--ink-dim)] focus:border-[var(--accent)] focus:outline-none"
              />
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                pattern="\d{4}"
                value={newPin}
                onFocus={() => pauseSpatialNav()}
                onBlur={() => resumeSpatialNav()}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="New PIN"
                aria-label="New 4-digit PIN"
                className="w-28 rounded-xl border border-white/12 bg-[#06070d] px-3 py-2 font-tech text-xs text-white placeholder:text-[var(--ink-dim)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={pinSaving}
                className="rounded-xl border border-white/15 bg-white/[0.08] px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/[0.15] disabled:opacity-50"
              >
                {pinSaving ? 'Saving...' : 'Update PIN'}
              </button>
            </form>
            {pinStatus && (
              <p
                className={`mt-2 text-[11px] ${
                  pinStatus.ok ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {pinStatus.text}
              </p>
            )}
          </div>
        </div>

        <div className="mt-6 flex items-center justify-between border-t border-[var(--border-faint)] pt-4">
          <span className="font-tech text-[10px] text-[var(--ink-dim)]">
            Arrows Navigate · Enter Select · Backspace Back
          </span>
          <SpatialButton
            focusKey="SETTINGS_DONE"
            onPress={onRequestClose}
            className="rounded-full bg-white px-6 py-2 text-xs font-semibold text-[#050508] hover:bg-white/90"
          >
            Done
          </SpatialButton>
        </div>
      </div>
    </FocusContext.Provider>
  );
}

export function SettingsDialog({
  isOpen,
  activeApp,
  activeUser,
  prefs,
  onChangePrefs,
  onLockTv,
  onClose,
}: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      void closeTopLayerDialog(dialog);
    }
  }, [isOpen]);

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
      aria-labelledby="settings-dialog-title"
      className="oled-dialog w-[min(92vw,540px)] overflow-hidden rounded-[28px] border border-[var(--border-bright)] bg-[#090a12] p-6 shadow-[0_32px_95px_rgba(0,0,0,0.92)]"
    >
      {isOpen && (
        <SettingsModalBody
          activeApp={activeApp}
          activeUser={activeUser}
          prefs={prefs}
          onChangePrefs={onChangePrefs}
          onLockTv={onLockTv}
          onRequestClose={requestClose}
        />
      )}
    </dialog>
  );
}
