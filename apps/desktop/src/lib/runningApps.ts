/**
 * The running programs "Add application" offers, by a name people know instead of a file and folder.
 * Pure, unit-tested in tests/unit/desktop.
 */

import type { RunningApplication } from '@studio-pulse/shared-types';

/** A readable name for a program, from the name of its file. */
export function appNameOf(exeName: string): string {
  const base = exeName.replace(/\.exe$/i, '').replace(/[-_]+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : exeName;
}

export type RunningChoice = RunningApplication & { name: string };

/**
 * New applications first, then by name. A picked program is recognised by its file's name alone, so
 * two copies of one are a single choice.
 */
export function runningChoices(running: readonly RunningApplication[], filter: string): RunningChoice[] {
  const needle = filter.trim().toLowerCase();
  const choices = new Map<string, RunningChoice>();
  for (const app of running) {
    const key = `${app.exeName.toLowerCase()}|${app.matchedApplicationId}`;
    const name = appNameOf(app.exeName);
    if (choices.has(key) || !(name.toLowerCase().includes(needle) || app.exeName.toLowerCase().includes(needle))) continue;
    choices.set(key, { ...app, name });
  }
  return [...choices.values()].sort(
    (a, b) => Number(!!a.matchedApplicationId) - Number(!!b.matchedApplicationId) || a.name.localeCompare(b.name),
  );
}
