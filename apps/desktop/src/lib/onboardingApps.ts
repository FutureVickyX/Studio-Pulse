/** The application list in onboarding: three columns by category, short until "Show more". */

import type { AppCategory, ApplicationDefinition } from '@studio-pulse/shared-types';

export interface AppGroup {
  category: AppCategory;
  apps: ApplicationDefinition[];
}

const COLUMNS: ReadonlyArray<readonly AppCategory[]> = [
  ['design', 'motion', 'video', '3d', 'photo'],
  ['audio', 'publishing', 'code', 'other'],
  ['ai'],
];

/** Applications a column shows before "Show more". The list is this tall in both states (app.css). */
export const SHORT_COLUMN = 8;

/** Every application, grouped by category, without empty groups or columns. */
export function appColumns(applications: readonly ApplicationDefinition[]): AppGroup[][] {
  return COLUMNS.map((categories) =>
    categories
      .map((category) => ({
        category,
        apps: applications
          .filter((app) => app.category === category)
          .sort((a, b) => a.sortOrder - b.sortOrder || a.displayName.localeCompare(b.displayName)),
      }))
      .filter((group) => group.apps.length > 0),
  ).filter((column) => column.length > 0);
}

/** The first applications of each column. */
export function shortColumns(columns: readonly AppGroup[][]): AppGroup[][] {
  return columns.map((column) => {
    let left = SHORT_COLUMN;
    return column
      .map((group) => {
        const apps = group.apps.slice(0, left);
        left -= apps.length;
        return { ...group, apps };
      })
      .filter((group) => group.apps.length > 0);
  });
}

/** "Windsurf (Devin Desktop)" is "Windsurf" here. Names the user typed stay as they are. */
export function shortAppName(app: Pick<ApplicationDefinition, 'displayName' | 'builtIn'>): string {
  return app.builtIn ? app.displayName.replace(/ \([^)]*\)$/, '') : app.displayName;
}
