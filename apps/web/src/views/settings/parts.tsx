/** Small pieces the settings tabs share. */

import type { ReactNode } from 'react';
import { Button } from '@studio-pulse/ui';

import { useWorkspace } from '../../app/workspace';
import { formatClock, formatLongDate } from '../../lib/format';
import { readSignInDetails } from '../../lib/settings';
import { useQuery } from '../../lib/store';

export const signInKey = (userId: string) => `user:${userId}:sign-in`;

export function useSignInDetails() {
  const { client, user } = useWorkspace();
  return useQuery(signInKey(user.id), () => readSignInDetails(client));
}

/** "December 21, 2026, 6:23 PM", in the viewer's own format. */
export function dateAndTime(iso: string): string {
  return `${formatLongDate(iso)}, ${formatClock(iso)}`;
}

/** One label and what it says, inside a `<dl className="web-facts">`. */
export function Fact({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="web-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
      {note ? <dd className="web-fact__note">{note}</dd> : null}
    </div>
  );
}

/** For a form with changes to save. `form` is its id, so this can stand outside it. */
export function SaveActions({ form, pending, onCancel }: { form: string; pending: boolean; onCancel: () => void }) {
  return (
    <div className="web-save-actions">
      <p>Not saved yet</p>
      <Button onClick={onCancel} disabled={pending}>Cancel</Button>
      <Button type="submit" form={form} variant="primary" pending={pending}>Save</Button>
    </div>
  );
}
