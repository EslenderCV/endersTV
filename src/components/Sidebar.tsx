import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useEffect, useId, useRef } from 'react';
import type { PublicUser } from '../api/client';
import { ACCENT_THEMES, type AccentThemeId } from '../data/themes';
import { scrollSpatialIntoView } from '../utils/spatial';
import {
  BookmarkIcon,
  ChevronDownIcon,
  ClapperboardIcon,
  CloseIcon,
  HomeIcon,
  LiveBroadcastIcon,
  LockIcon,
  PrismDeltaLogo,
  SearchIcon,
  SettingsIcon,
  SparklesIcon,
  TvMonitorIcon,
} from './Icons';

export type NavTab = 'home' | 'search' | 'movies' | 'series' | 'live' | 'mylist';

interface SidebarProps {
  activeTab: NavTab;
  myListCount: number;
  mobileOpen: boolean;
  profileName: string;
  activeUser: PublicUser | null;
  onSelectTab: (tab: NavTab) => void;
  onOpenSettings: () => void;
  onSurprisePick: () => void;
  onSwitchProfile: (name: string) => void;
  onLockTv: () => void;
  onCloseMobile: () => void;
}

interface NavPillButtonProps {
  focusKey: string;
  label: string;
  isActive: boolean;
  badge?: number;
  icon: React.ReactNode;
  onActivate: () => void;
}

function NavPillButton({
  focusKey,
  label,
  isActive,
  badge,
  icon,
  onActivate,
}: NavPillButtonProps) {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    focusKey,
    onEnterPress: onActivate,
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  return (
    <button
      ref={ref}
      type="button"
      aria-current={isActive ? 'page' : undefined}
      onClick={() => {
        focusSelf();
        onActivate();
      }}
      className={`group flex w-full items-center justify-between rounded-full px-5 py-3 text-[14px] transition-all ${
        isActive
          ? 'nav-pill-active font-semibold text-white'
          : 'font-medium text-[var(--ink-silver)] hover:bg-white/[0.04] hover:text-white'
      } ${focused ? 'spatial-focused text-white bg-white/[0.08]' : ''}`}
    >
      <span className="flex items-center gap-4">
        <span
          className={
            isActive || focused
              ? 'text-white'
              : 'text-[var(--ink-dim)] transition-colors group-hover:text-[var(--ink-silver)]'
          }
        >
          {icon}
        </span>
        <span>{label}</span>
      </span>

      {typeof badge === 'number' && badge > 0 && (
        <span
          className={`rounded-full px-2 py-0.5 font-tech text-[10px] ${
            isActive
              ? 'bg-white/15 text-white'
              : 'bg-white/[0.06] text-[var(--ink-silver)]'
          }`}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

export function Sidebar({
  activeTab,
  myListCount,
  mobileOpen,
  profileName,
  activeUser,
  onSelectTab,
  onOpenSettings,
  onSurprisePick,
  onSwitchProfile,
  onLockTv,
  onCloseMobile,
}: SidebarProps) {
  const displayName = activeUser?.name ?? profileName;
  const userAccentKey = activeUser?.avatar_accent;
  const userAccentColor =
    userAccentKey && userAccentKey in ACCENT_THEMES
      ? ACCENT_THEMES[userAccentKey as AccentThemeId].primary
      : 'var(--accent)';
  const uid = useId();
  const profilePopoverId = `profile-pop-${uid}`;
  const popoverRef = useRef<HTMLDivElement>(null);

  const { ref: sidebarRef, focusKey } = useFocusable<HTMLElement>({
    focusKey: 'SIDEBAR',
    trackChildren: true,
    saveLastFocusedChild: true,
  });

  const {
    ref: profileBtnRef,
    focused: profileFocused,
    focusSelf: focusProfileBtn,
  } = useFocusable<HTMLButtonElement>({
    focusKey: 'NAV_PROFILE',
    onEnterPress: () => {
      profileBtnRef.current?.click();
    },
    onFocus: ({ node }) => scrollSpatialIntoView(node),
  });

  useEffect(() => {
    const trigger = profileBtnRef.current;
    const popover = popoverRef.current;
    if (
      !trigger ||
      !popover ||
      (typeof CSS !== 'undefined' && CSS.supports('position-area', 'block-start'))
    ) {
      return;
    }

    const onBeforeToggle = (e: Event) => {
      const te = e as ToggleEvent;
      if (te.newState !== 'open') return;
      const rect = trigger.getBoundingClientRect();
      popover.setAttribute('data-fallback-positioned', '');
      popover.style.left = `${Math.max(12, rect.left)}px`;
      popover.style.top = `${Math.max(12, rect.top - 170)}px`;
    };

    popover.addEventListener('beforetoggle', onBeforeToggle);
    return () => popover.removeEventListener('beforetoggle', onBeforeToggle);
  }, [profileBtnRef]);

  const closeProfilePopover = () => {
    const el = popoverRef.current;
    if (el && 'hidePopover' in el) {
      try {
        el.hidePopover();
      } catch {
        // ignore
      }
    }
  };

  const navItems: Array<{
    id: NavTab;
    focusKey: string;
    label: string;
    badge?: number;
    renderIcon: (active: boolean) => React.ReactNode;
  }> = [
    {
      id: 'home',
      focusKey: 'NAV_HOME',
      label: 'Home',
      renderIcon: (active) => <HomeIcon active={active} className="h-[19px] w-[19px]" />,
    },
    {
      id: 'search',
      focusKey: 'NAV_SEARCH',
      label: 'Search',
      renderIcon: () => <SearchIcon className="h-[19px] w-[19px]" />,
    },
    {
      id: 'movies',
      focusKey: 'NAV_MOVIES',
      label: 'Movies',
      renderIcon: () => <ClapperboardIcon className="h-[19px] w-[19px]" />,
    },
    {
      id: 'series',
      focusKey: 'NAV_SERIES',
      label: 'Series',
      renderIcon: () => <TvMonitorIcon className="h-[19px] w-[19px]" />,
    },
    {
      id: 'live',
      focusKey: 'NAV_LIVE',
      label: 'Live TV',
      renderIcon: () => <LiveBroadcastIcon className="h-[19px] w-[19px]" />,
    },
    {
      id: 'mylist',
      focusKey: 'NAV_MYLIST',
      label: 'My List',
      badge: myListCount,
      renderIcon: (active) => <BookmarkIcon filled={active} className="h-[19px] w-[19px]" />,
    },
  ];

  const railContent = (
    <FocusContext.Provider value={focusKey}>
      <div className="flex h-full flex-col justify-between px-6 py-8">
        <div>
          {/* Top Prism Emblem + Brand */}
          <div className="flex items-center justify-between pl-2">
            <button
              type="button"
              onClick={() => {
                onSelectTab('home');
                onCloseMobile();
              }}
              className="group flex items-center gap-3 rounded-xl py-1 pr-2 text-left"
              aria-label="endersTV Home"
            >
              <PrismDeltaLogo className="h-8 w-8 transition-transform duration-300 group-hover:scale-105" />
              <span className="font-display text-lg font-semibold tracking-tight text-white/90 group-hover:text-white">
                enders<span style={{ color: 'var(--accent)' }}>TV</span>
              </span>
            </button>

            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation menu"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.06] text-[var(--ink-silver)] hover:text-white lg:hidden"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>

          {/* Vertical Navigation Stack */}
          <nav aria-label="Main navigation" className="mt-11 space-y-2">
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <NavPillButton
                  key={item.id}
                  focusKey={item.focusKey}
                  label={item.label}
                  isActive={isActive}
                  badge={item.badge}
                  icon={item.renderIcon(isActive)}
                  onActivate={() => {
                    onSelectTab(item.id);
                    onCloseMobile();
                  }}
                />
              );
            })}

            <NavPillButton
              focusKey="NAV_SETTINGS"
              label="Settings"
              isActive={false}
              icon={<SettingsIcon className="h-[19px] w-[19px]" />}
              onActivate={() => {
                onCloseMobile();
                onOpenSettings();
              }}
            />
          </nav>
        </div>

        {/* Bottom Profile Switcher */}
        <div className="pt-6 pl-1">
          <button
            ref={profileBtnRef}
            type="button"
            {...({ popovertarget: profilePopoverId } as Record<string, string>)}
            onClick={() => focusProfileBtn()}
            className={`group flex items-center gap-3 rounded-full py-1.5 pr-3 pl-1.5 hover:bg-white/[0.05] ${
              profileFocused ? 'spatial-focused bg-white/[0.08]' : ''
            }`}
            aria-label="Viewer profile menu and actions"
          >
            <span
              className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 bg-[#141624] font-display text-sm font-semibold text-white"
              style={{ borderColor: userAccentColor }}
            >
              {displayName.slice(0, 1).toUpperCase()}
            </span>
            <span className="text-[13.5px] font-medium text-[var(--ink-silver)] group-hover:text-white">
              {displayName}
            </span>
            <ChevronDownIcon className="h-3.5 w-3.5 text-[var(--ink-dim)] group-hover:text-[var(--ink-silver)]" />
          </button>

          <div
            ref={popoverRef}
            id={profilePopoverId}
            {...({ popover: 'auto' } as Record<string, string>)}
            className="anchored-panel above-start w-52"
          >
            <p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--ink-dim)]">
              Signed In
            </p>
            <div className="mb-1 flex items-center justify-between rounded-xl bg-white/[0.08] px-3 py-2 text-xs font-semibold text-white">
              <span>{displayName}</span>
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: userAccentColor }}
                aria-hidden="true"
              />
            </div>

            {!activeUser &&
              ['Ender', 'Guest Lounge'].map((name) => {
                const active = profileName === name;
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => {
                      onSwitchProfile(name);
                      closeProfilePopover();
                    }}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      active
                        ? 'bg-white/10 font-semibold text-white'
                        : 'text-[var(--ink-silver)] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span>{name}</span>
                  </button>
                );
              })}

            <div className="mt-1 border-t border-[var(--border-faint)] pt-1">
              <button
                type="button"
                onClick={() => {
                  closeProfilePopover();
                  onCloseMobile();
                  onSurprisePick();
                }}
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--ink-silver)] hover:bg-white/[0.06] hover:text-white"
              >
                <SparklesIcon className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                <span>Surprise Me Tonight</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  closeProfilePopover();
                  onCloseMobile();
                  onOpenSettings();
                }}
                className="flex w-full items-center rounded-xl px-3 py-2 text-left text-xs text-[var(--ink-silver)] hover:bg-white/[0.06] hover:text-white"
              >
                <span>Theme &amp; Player Settings</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  closeProfilePopover();
                  onCloseMobile();
                  onLockTv();
                }}
                className="mt-0.5 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium text-rose-200 hover:bg-rose-500/15"
              >
                <LockIcon className="h-3.5 w-3.5" />
                <span>Lock TV</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </FocusContext.Provider>
  );

  return (
    <>
      <aside ref={sidebarRef} className="sticky top-0 hidden h-dvh w-[232px] shrink-0 lg:block">
        {railContent}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <button
            type="button"
            aria-label="Dismiss navigation drawer"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/75 backdrop-blur-xs"
          />
          <aside className="relative z-10 h-full w-[260px] max-w-[85vw] border-r border-[var(--border-bright)] bg-[#06060b] shadow-2xl">
            {railContent}
          </aside>
        </div>
      )}
    </>
  );
}
