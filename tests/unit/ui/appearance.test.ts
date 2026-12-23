import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppearancePanel, DEFAULT_APPEARANCE, parseAppearance } from '@studio-pulse/ui';
import type { AppearancePanelProps } from '@studio-pulse/ui';

const noop = () => {};

function panel(props: Partial<AppearancePanelProps> = {}): string {
  return renderToStaticMarkup(createElement(AppearancePanel, {
    theme: 'dark', onThemeChange: noop, appearance: DEFAULT_APPEARANCE, onChange: noop, scope: 'Kept here.', ...props,
  }));
}

describe('parseAppearance', () => {
  it('reads back what was saved', () => {
    const saved = { theme: 'system', density: 'compact', textSize: 15, contrast: true } as const;
    expect(parseAppearance(JSON.stringify(saved))).toEqual(saved);
  });

  it.each([null, '', '{', 'null', '3', '"dark"', '[]'])('falls back to the default for %j', (text) => {
    expect(parseAppearance(text)).toEqual(DEFAULT_APPEARANCE);
  });

  it('drops only the settings it cannot use', () => {
    expect(parseAppearance(JSON.stringify({ theme: 'sepia', density: 'compact', textSize: 14, contrast: 'yes' })))
      .toEqual({ theme: 'dark', density: 'compact', textSize: 14, contrast: false });
  });

  it.each([11, 17, 13.5, '14', null])('refuses %j as a text size', (textSize) => {
    expect(parseAppearance(JSON.stringify({ textSize })).textSize).toBe(DEFAULT_APPEARANCE.textSize);
  });
});

describe('AppearancePanel', () => {
  it('checks the chosen theme only', () => {
    const checked = [...panel({ theme: 'light' }).matchAll(/<input[^>]*type="radio"[^>]*>/g)]
      .map(([input]) => input).filter((input) => input.includes('checked'));
    expect(checked).toHaveLength(1);
    expect(checked[0]).toContain('value="light"');
  });

  it('offers the sidebar only where it can be collapsed', () => {
    expect(panel()).not.toContain('Icons only');
    expect(panel({ sidebar: { collapsed: true, onChange: noop } })).toContain('Icons only');
  });

  it('says where the choices are kept', () => {
    expect(panel()).toContain('Kept here.');
  });
});
