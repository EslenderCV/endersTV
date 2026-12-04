export type AccentThemeId = 'iris' | 'cyan' | 'crimson';

export const ACCENT_THEMES: Record<
  AccentThemeId,
  { label: string; primary: string; glow: string; secondary: string }
> = {
  iris: {
    label: 'Eclipse Iris',
    primary: '#7c8cff',
    glow: '#5b6cf9',
    secondary: '#38bdf8',
  },
  cyan: {
    label: 'Bioluminescent Mint',
    primary: '#2dd4bf',
    glow: '#0ea5e9',
    secondary: '#67e8f9',
  },
  crimson: {
    label: 'Obsidian Ember',
    primary: '#fb7185',
    glow: '#e11d48',
    secondary: '#fdba74',
  },
};
