/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button, Checkbox, IconButton, Progress, SearchInput, SegmentedControl, SkeletonLines, Switch } from '@studio-pulse/ui';

describe('Search input', () => {
  const props = { 'aria-label': 'Filter', value: '', onValueChange: () => {} };

  it('keeps application filters free of history and global shortcuts', () => {
    const html = renderToStaticMarkup(createElement(SearchInput, props));
    expect(html).toContain('role="searchbox"');
    expect(html).not.toMatch(/listbox|aria-expanded|aria-keyshortcuts|Clear search|aria-busy/);
  });

  it('exposes loading, a safe value and a non-submitting clear button', () => {
    const html = renderToStaticMarkup(createElement(SearchInput, { ...props, value: '<script>', loading: true, remember: true }));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('value="&lt;script&gt;"');
    expect(html).toContain('aria-label="Clear search"');
    expect(html).toContain('type="button"');
    expect(html).not.toContain('aria-controls=');
  });

  it('leaves the existing command palette in charge of its own results', () => {
    const html = renderToStaticMarkup(createElement(SearchInput, {
      ...props, 'aria-controls': 'matches', 'aria-expanded': true, 'aria-activedescendant': 'match-4',
    }));
    expect(html).toContain('aria-controls="matches"');
    expect(html).toContain('aria-activedescendant="match-4"');
    expect(html).toContain('aria-expanded="true"');
  });
});

describe('Project progress', () => {
  const render = (value: number, max: number) => renderToStaticMarkup(createElement(Progress, { label: 'Tasks done', max, value }));

  it('shows the actual fraction on first render and uses one continuous track for long lists', () => {
    const html = render(3, 12);
    expect(html).toContain('aria-label="Tasks done"');
    expect(html).toContain('aria-valuetext="3 of 12"');
    expect(html).toContain('clip-path:inset(0 75%');
    expect(html.match(/class="sp-progress__track"/g)).toHaveLength(1);
  });

  it('clamps counts without fabricating progress for missing totals', () => {
    expect(render(-1, 5)).toContain('aria-valuenow="0"');
    expect(render(20, 5)).toContain('aria-valuenow="5"');
    expect(render(0, 0)).toBe('');
    expect(render(1, Infinity)).toBe('');
    expect(render(NaN, 2)).toBe('');
  });
});

describe('Shared control feedback', () => {
  it('keeps a pending submit button named and focusable, with space for the label', () => {
    const html = renderToStaticMarkup(createElement(Button, { type: 'submit', pending: true }, 'Save changes'));
    expect(html).toContain('type="submit"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toMatch(/ disabled=/);
    expect(html).toContain('sp-btn__pending');
    expect(html).toContain('Save changes');
  });

  it('keeps accessible labels and the disabled attribute for icon actions', () => {
    const html = renderToStaticMarkup(createElement(IconButton, { label: 'Close', disabled: true, icon: '×' }));
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain(' disabled=');
    expect(html).not.toContain('sp-btn__pending');
  });

  it('shows only the confirmed switch value while saving', () => {
    const html = renderToStaticMarkup(createElement(Switch, {
      'aria-label': 'Launch at login', checked: false, pending: true, onChange: () => {},
    }));
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toMatch(/ disabled=/);
  });

  it('renders a partial selection as a dash and leaves the native input ready for select-all', () => {
    const html = renderToStaticMarkup(createElement(Checkbox, {
      checked: 'mixed', label: 'Select day', onChange: () => {},
    }));
    expect(html).toContain('type="checkbox"');
    expect(html).not.toMatch(/ checked=/);
    expect(html).toContain('M3.75 8 8 8 12.25 8');
  });

  it('provides a keyboard entry point when the selected option is disabled', () => {
    const html = renderToStaticMarkup(createElement(SegmentedControl, {
      value: 'a', 'aria-label': 'Filter', options: [
        { value: 'a', disabled: true, label: 'Archived' }, { value: 'b', label: 'Current' },
      ],
      onChange: () => {},
    }));
    expect(html).toMatch(/<button[^>]*tabindex="0"[^>]*>Current/i);
    expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
  });

  it('announces a group of loading rows once', () => {
    const html = renderToStaticMarkup(createElement(SkeletonLines, { lines: 4, label: 'Loading tasks' }));
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Loading tasks"');
    expect(html.match(/aria-hidden="true"/g)).toHaveLength(4);
  });
});
