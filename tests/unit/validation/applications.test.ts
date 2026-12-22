import { describe, expect, it } from 'vitest';

import {
  APPLICATION_ID_PATTERN,
  validateApplicationInput,
  validateProcessMatcher,
} from '@studio-pulse/validation';
import type { ValidationResult } from '@studio-pulse/validation';

function issuesOf<T>(result: ValidationResult<T>): string[] {
  return result.ok ? [] : result.issues;
}

describe('APPLICATION_ID_PATTERN', () => {
  it.each(['figma', 'adobe-photoshop', '3ds-max', 'custom-0192a8f4', 'ab', `a${'b'.repeat(63)}`])('accepts %j', (id) => {
    expect(APPLICATION_ID_PATTERN.test(id)).toBe(true);
  });

  it.each(['', 'a', 'Figma', '-figma', 'my_app', 'my app', 'café', `a${'b'.repeat(64)}`])('rejects %j', (id) => {
    expect(APPLICATION_ID_PATTERN.test(id)).toBe(false);
  });
});

describe('validateProcessMatcher', () => {
  it('accepts exe only, with pathIncludes, and with pathIncludes null', () => {
    expect(validateProcessMatcher({ exe: 'Photoshop.exe' })).toEqual({ ok: true, value: { exe: 'Photoshop.exe' } });
    expect(validateProcessMatcher({ exe: 'Designer.exe', pathIncludes: 'Affinity' })).toEqual({
      ok: true,
      value: { exe: 'Designer.exe', pathIncludes: 'Affinity' },
    });
    expect(validateProcessMatcher({ exe: 'Designer.exe', pathIncludes: null })).toEqual({
      ok: true,
      value: { exe: 'Designer.exe', pathIncludes: null },
    });
  });

  it('returns trimmed values', () => {
    expect(validateProcessMatcher({ exe: '  Figma.exe ', pathIncludes: '  Figma\\ ' })).toEqual({
      ok: true,
      value: { exe: 'Figma.exe', pathIncludes: 'Figma\\' },
    });
  });

  it('reports exe rule violations with the field path', () => {
    expect(issuesOf(validateProcessMatcher({ exe: 'Photoshop' }))).toEqual(['exe: must end with .exe']);
    expect(issuesOf(validateProcessMatcher({ exe: '*.exe' }))).toEqual(['exe: must name the program, not only * before .exe']);
    expect(issuesOf(validateProcessMatcher({}))).toEqual(['exe: is required']);
    expect(issuesOf(validateProcessMatcher({ exe: 7 }))).toEqual(['exe: must be text']);
  });

  it('requires pathIncludes, when present and not null, to be 1–260 characters after trimming', () => {
    expect(issuesOf(validateProcessMatcher({ exe: 'Designer.exe', pathIncludes: '' }))).toEqual(['pathIncludes: must not be empty']);
    expect(issuesOf(validateProcessMatcher({ exe: 'Designer.exe', pathIncludes: '   ' }))).toEqual([
      'pathIncludes: must not be empty',
    ]);
    expect(validateProcessMatcher({ exe: 'Designer.exe', pathIncludes: 'x'.repeat(260) }).ok).toBe(true);
    expect(issuesOf(validateProcessMatcher({ exe: 'Designer.exe', pathIncludes: 'x'.repeat(261) }))).toEqual([
      'pathIncludes: must be at most 260 characters',
    ]);
    expect(validateProcessMatcher({ exe: 'Designer.exe', pathIncludes: `  ${'x'.repeat(260)}  ` }).ok).toBe(true);
  });

  it('counts pathIncludes in UTF-16 units like the Rust core', () => {
    expect(validateProcessMatcher({ exe: 'Designer.exe', pathIncludes: '📁'.repeat(130) }).ok).toBe(true); // 260 units
    expect(issuesOf(validateProcessMatcher({ exe: 'Designer.exe', pathIncludes: '📁'.repeat(131) }))).toEqual([
      'pathIncludes: must be at most 260 characters',
    ]);
  });

  it('accepts host "terminal" (a command-line tool), host null or no host, and nothing else', () => {
    expect(validateProcessMatcher({ exe: 'claude.exe', host: 'terminal' })).toEqual({
      ok: true,
      value: { exe: 'claude.exe', host: 'terminal' },
    });
    expect(validateProcessMatcher({ exe: 'agent.exe', pathIncludes: '.grok', host: 'terminal' }).ok).toBe(true);
    expect(validateProcessMatcher({ exe: 'Claude.exe', host: null })).toEqual({ ok: true, value: { exe: 'Claude.exe', host: null } });
    expect(issuesOf(validateProcessMatcher({ exe: 'claude.exe', host: 'browser' }))).toEqual(['host: must be one of: terminal']);
    expect(issuesOf(validateProcessMatcher({ exe: 'claude.exe', host: 'Terminal' }))).toEqual(['host: must be one of: terminal']);
    expect(validateProcessMatcher({ exe: 'claude.exe', host: true }).ok).toBe(false);
  });

  it('rejects unknown keys and non-objects', () => {
    expect(issuesOf(validateProcessMatcher({ exe: 'Designer.exe', path: 'C:\\x' }))).toEqual(['unknown field "path"']);
    expect(validateProcessMatcher('Photoshop.exe').ok).toBe(false);
    expect(validateProcessMatcher(null).ok).toBe(false);
  });
});

describe('validateApplicationInput', () => {
  const valid = {
    id: null,
    displayName: 'SketchUp',
    category: '3d',
    matchers: [{ exe: 'SketchUp.exe' }],
    enabled: true,
    includeInReports: true,
  };

  it('accepts a new custom application (id null) and an existing id', () => {
    expect(validateApplicationInput(valid)).toEqual({ ok: true, value: valid });
    expect(validateApplicationInput({ ...valid, id: 'custom-sketchup' }).ok).toBe(true);
    expect(validateApplicationInput({ ...valid, id: 'figma' }).ok).toBe(true);
  });

  it('reads a missing id as null (create), as the Rust command does', () => {
    const { id: _omitted, ...withoutId } = valid;
    expect(validateApplicationInput(withoutId)).toEqual({ ok: true, value: { ...valid, id: null } });
  });

  it.each(['Figma', 'x', '-figma', 'my_app', '', 'a'.repeat(65)])('rejects id %j', (id) => {
    expect(issuesOf(validateApplicationInput({ ...valid, id }))).toEqual([
      'id: must be 2–64 lowercase letters, digits or hyphens, starting with a letter or digit',
    ]);
  });

  it('trims displayName and enforces 1–80 characters', () => {
    const trimmed = validateApplicationInput({ ...valid, displayName: '  SketchUp Pro  ' });
    expect(trimmed.ok && trimmed.value.displayName).toBe('SketchUp Pro');
    expect(validateApplicationInput({ ...valid, displayName: 'x'.repeat(80) }).ok).toBe(true);
    expect(issuesOf(validateApplicationInput({ ...valid, displayName: 'x'.repeat(81) }))).toEqual([
      'displayName: must be at most 80 characters',
    ]);
    expect(issuesOf(validateApplicationInput({ ...valid, displayName: '   ' }))).toEqual(['displayName: must not be empty']);
  });

  it('counts displayName length in UTF-16 units, exactly like the Rust core (encode_utf16)', () => {
    // '🎨' is outside the BMP: 2 UTF-16 units. 40 of them are 80 units, 41 are 82.
    expect(validateApplicationInput({ ...valid, displayName: '🎨'.repeat(40) }).ok).toBe(true);
    expect(issuesOf(validateApplicationInput({ ...valid, displayName: '🎨'.repeat(41) }))).toEqual([
      'displayName: must be at most 80 characters',
    ]);
    expect(validateApplicationInput({ ...valid, displayName: 'é'.repeat(80) }).ok).toBe(true); // BMP: 1 unit each
  });

  it('trims displayName with Rust str::trim semantics (Unicode White_Space)', () => {
    const ideographic = validateApplicationInput({ ...valid, displayName: '　 SketchUp \n' });
    expect(ideographic.ok && ideographic.value.displayName).toBe('SketchUp');
    // U+0085 (NEL) is White_Space, so Rust trims it; JavaScript's trim() would keep it.
    expect(issuesOf(validateApplicationInput({ ...valid, displayName: '\u0085\u0085' }))).toEqual([
      'displayName: must not be empty',
    ]);
    // U+FEFF is not White_Space, so Rust keeps it; JavaScript's trim() would strip it.
    const bom = validateApplicationInput({ ...valid, displayName: '﻿SketchUp' });
    expect(bom.ok && bom.value.displayName).toBe('﻿SketchUp');
  });

  it('requires a known category', () => {
    expect(issuesOf(validateApplicationInput({ ...valid, category: 'games' }))).toEqual([
      'category: must be one of: design, motion, video, 3d, photo, audio, publishing, code, ai, other',
    ]);
    const ai = validateApplicationInput({ ...valid, category: 'ai' });
    expect(ai.ok && ai.value.category).toBe('ai');
  });

  it('keeps terminal matchers in a save_application payload', () => {
    const result = validateApplicationInput({
      ...valid,
      category: 'ai',
      matchers: [{ exe: 'claude.exe', pathIncludes: null, host: 'terminal' }, { exe: 'claude-beta.exe', host: null }],
    });
    expect(result.ok && result.value.matchers).toEqual([
      { exe: 'claude.exe', pathIncludes: null, host: 'terminal' },
      { exe: 'claude-beta.exe', host: null },
    ]);
  });

  it('requires 1–16 valid matchers and reports each bad matcher by index', () => {
    expect(issuesOf(validateApplicationInput({ ...valid, matchers: [] }))).toEqual(['matchers: must have at least 1 item']);
    const sixteen = Array.from({ length: 16 }, (_, index) => ({ exe: `tool${index}.exe` }));
    expect(validateApplicationInput({ ...valid, matchers: sixteen }).ok).toBe(true);
    expect(issuesOf(validateApplicationInput({ ...valid, matchers: [...sixteen, { exe: 'one-more.exe' }] }))).toEqual([
      'matchers: must have at most 16 items',
    ]);
    expect(
      issuesOf(validateApplicationInput({ ...valid, matchers: [{ exe: 'SketchUp' }, { exe: 'ok.exe' }, { exe: 'C:\\x.exe' }] })),
    ).toEqual(['matchers[0].exe: must end with .exe', 'matchers[2].exe: must be a file name only (no \\, / or :)']);
  });

  it('requires both booleans', () => {
    const { enabled: _enabled, ...withoutEnabled } = valid;
    expect(issuesOf(validateApplicationInput(withoutEnabled))).toEqual(['enabled: is required']);
    expect(issuesOf(validateApplicationInput({ ...valid, includeInReports: 'yes' }))).toEqual([
      'includeInReports: must be true or false',
    ]);
  });

  it('reports every problem at once', () => {
    const result = validateApplicationInput({ id: 'Bad Id', displayName: '', category: 'x', matchers: [], enabled: 1 });
    expect(issuesOf(result)).toHaveLength(6);
  });

  it('rejects non-object input', () => {
    expect(issuesOf(validateApplicationInput(undefined))).toEqual(['is required']);
    expect(issuesOf(validateApplicationInput([]))).toEqual(['must be an object']);
  });
});
