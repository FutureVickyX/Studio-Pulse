/// <reference types="vite/client" />

/** Small shared parts both apps use, rendered to static markup. */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Button, InfoTip, StatTile, TextArea } from '@studio-pulse/ui';

describe('TextArea', () => {
  it('has the field look, three rows unless told otherwise, and says when it is invalid', () => {
    const plain = renderToStaticMarkup(createElement(TextArea, { id: 'note', maxLength: 10 }));
    expect(plain).toContain('class="sp-input sp-textarea"');
    expect(plain).toContain('rows="3"');
    expect(plain).toContain('maxLength="10"');
    expect(plain).not.toContain('aria-invalid');
    const invalid = renderToStaticMarkup(createElement(TextArea, { rows: 8, invalid: true, className: 'mine' }));
    expect(invalid).toContain('class="sp-input sp-textarea mine"');
    expect(invalid).toContain('rows="8"');
    expect(invalid).toContain('aria-invalid="true"');
  });
});

describe('InfoTip', () => {
  it('is a button named by its own text, so it works without hovering', () => {
    const html = renderToStaticMarkup(createElement(InfoTip, { text: 'What this means.' }));
    expect(html).toMatch(/<button type="button" class="sp-info" aria-label="What this means\."/);
  });
});

describe('Button as a link', () => {
  it('is still a button', () => {
    const html = renderToStaticMarkup(createElement(Button, { variant: 'link' }, 'Retry'));
    expect(html).toMatch(/^<button type="button"[^>]*class="[^"]*sp-btn--link/);
  });
});

describe('StatTile', () => {
  it('is a plain box with a figure, and leaves out a missing second line', () => {
    const html = renderToStaticMarkup(createElement(StatTile, { label: 'Active', value: '5h' }));
    expect(html).toMatch(/^<div class="sp-stat">/);
    expect(html).not.toContain('sp-stat__meta');
    expect(html).not.toContain('title=');
  });

  it('becomes one button when it can be clicked', () => {
    const html = renderToStaticMarkup(createElement(StatTile, { label: 'Overdue', value: 2, tone: 'danger', onClick: () => {} }));
    expect(html).toMatch(/^<button class="sp-stat sp-stat--danger" type="button">.*<\/button>$/);
    expect(html).not.toContain('<div');
  });

  it('shows a word or a date smaller, with the whole of it on hover', () => {
    const html = renderToStaticMarkup(createElement(StatTile, { label: 'Lead', value: 'A long name', valueKind: 'text' }));
    expect(html).toContain('sp-stat--text');
    expect(html).toContain('title="A long name"');
  });
});
