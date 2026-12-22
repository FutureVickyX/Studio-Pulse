import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react';
import { usePreference } from './prefs';

export type ThemeChoice = 'light' | 'dark' | 'system';
export type Density = 'comfortable' | 'compact';

export interface Appearance {
  /** The desktop app keeps its theme with the native settings instead, for the window frame. */
  readonly theme: ThemeChoice;
  readonly density: Density;
  /** Body text in px. Every other size keeps its proportion to it. */
  readonly textSize: number;
  readonly contrast: boolean;
}

export const TEXT_SIZE = { min: 12, max: 16, standard: 13 } as const;

export const DEFAULT_APPEARANCE: Appearance = {
  theme: 'dark', density: 'comfortable', textSize: TEXT_SIZE.standard, contrast: false,
};

/** Stored text to an appearance. Anything unreadable falls back to the default, setting by setting. */
export function parseAppearance(text: string | null): Appearance {
  let stored: Partial<Record<keyof Appearance, unknown>> = {};
  try {
    stored = (JSON.parse(text ?? 'null') ?? {}) as typeof stored;
  } catch {
    // Not ours, or cut short.
  }
  const { theme, density, textSize, contrast } = stored;
  return {
    theme: theme === 'light' || theme === 'system' ? theme : 'dark',
    density: density === 'compact' ? 'compact' : 'comfortable',
    textSize: typeof textSize === 'number' && Number.isInteger(textSize) && textSize >= TEXT_SIZE.min && textSize <= TEXT_SIZE.max
      ? textSize : TEXT_SIZE.standard,
    contrast: contrast === true,
  };
}

export function useAppearance(key: string): readonly [Appearance, (patch: Partial<Appearance>) => void] {
  const [appearance, save] = usePreference(key, parseAppearance);
  const change = useCallback((patch: Partial<Appearance>) => save((current) => ({ ...current, ...patch })), [save]);
  return [appearance, change];
}

const lightQuery = typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: light)');

function subscribeLight(notify: () => void) {
  lightQuery?.addEventListener('change', notify);
  return () => lightQuery?.removeEventListener('change', notify);
}

/** What this device asks for, live. */
export function useDeviceTheme(): 'light' | 'dark' {
  return useSyncExternalStore(subscribeLight, () => (lightQuery?.matches ? 'light' : 'dark'), () => 'dark');
}

/** Puts an appearance on the page for as long as the component is mounted. */
export function useApplyAppearance({ theme, density, textSize, contrast }: Appearance): void {
  const device = useDeviceTheme();
  const shown = theme === 'system' ? device : theme;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = shown;
    root.dataset.density = density;
    root.dataset.contrast = contrast ? 'more' : 'standard';
    root.style.setProperty('--sp-text-scale', String(textSize / TEXT_SIZE.standard));
    return () => {
      delete root.dataset.theme;
      delete root.dataset.density;
      delete root.dataset.contrast;
      root.style.removeProperty('--sp-text-scale');
    };
  }, [shown, density, textSize, contrast]);
}
