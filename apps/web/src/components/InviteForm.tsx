/** Invite people by email, one after the other. Used in the workspace setup and in Settings › Workspace. */

import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { flushSync } from 'react-dom';
import type { StudioPulseClient } from '@studio-pulse/database';
import { Banner, Button, CopyText, Field, IconUserPlus, Select, TextInput } from '@studio-pulse/ui';

import { keys } from '../app/workspace';
import * as api from '../lib/api';
import { asProblem } from '../lib/errors';
import type { Problem } from '../lib/errors';
import { formatLongDate } from '../lib/format';
import { ROLE_LABEL, validateEmail } from '../lib/model';
import type { WorkspaceInfo } from '../lib/model';
import { invalidate } from '../lib/store';

type InviteRole = 'member' | 'admin';

/** Owners invite admins and members, admins invite members (the database checks it again). */
export function inviteRoles(role: WorkspaceInfo['role']): readonly InviteRole[] {
  return role === 'owner' ? ['member', 'admin'] : role === 'admin' ? ['member'] : [];
}

export interface CreatedInvitation {
  readonly email: string;
  readonly role: InviteRole;
  readonly token: string;
  readonly expiresAt: string;
}

export function InviteForm({ client, workspaceId, role }: {
  client: StudioPulseClient;
  workspaceId: string;
  /** The inviter's own role. */
  role: WorkspaceInfo['role'];
}) {
  const id = useId();
  const [email, setEmail] = useState('');
  const [as, setAs] = useState<InviteRole>('member');
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  // Every code made here stays on screen, newest first: the server can't show one again.
  const [created, setCreated] = useState<readonly CreatedInvitation[]>([]);
  const roles = inviteRoles(role);
  const error = touched ? validateEmail(email) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    // Rendered now, so the error is linked to the field before focus moves there.
    flushSync(() => setTouched(true));
    if (validateEmail(email)) return document.getElementById(`${id}-email`)?.focus();
    setPending(true);
    setProblem(null);
    try {
      const invitation = await api.createInvitation(client, workspaceId, email, as);
      setCreated((earlier) => [{ email: email.trim(), role: as, ...invitation }, ...earlier]);
      setEmail('');
      setTouched(false);
      invalidate(keys.invitations(workspaceId));
    } catch (caught) {
      setProblem(asProblem(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="web-invite">
      <form className="web-invite__form" noValidate onSubmit={(event) => void submit(event)}>
        <Field label="Email" htmlFor={`${id}-email`} error={error} errorId={`${id}-error`}>
          <TextInput id={`${id}-email`} type="email" autoComplete="off" placeholder="name@studio.com" value={email} readOnly={pending} invalid={Boolean(error)}
            aria-describedby={error ? `${id}-error` : undefined} onChange={(event) => setEmail(event.currentTarget.value)} />
        </Field>
        <div className="web-invite__end">
          {roles.length > 1 ? (
            <Field label="Role" htmlFor={`${id}-role`}>
              <Select<InviteRole> id={`${id}-role`} value={as} disabled={pending} onChange={setAs} options={roles.map((value) => ({ value, label: ROLE_LABEL[value] }))} />
            </Field>
          ) : null}
          <Button type="submit" icon={<IconUserPlus size={16} />} pending={pending}>Create invitation</Button>
        </div>
      </form>
      {problem ? <Banner tone={problem.kind === 'network' ? 'warning' : 'danger'} compact>{problem.message}</Banner> : null}
      <span className="sp-visually-hidden" role="status">{created[0] ? `Invitation for ${created[0].email} created.` : ''}</span>
      {created.length > 0 ? <InvitationCodes invitations={created} /> : null}
    </div>
  );
}

export function InvitationCodes({ invitations }: { invitations: readonly CreatedInvitation[] }) {
  return (
    <section className="web-invite__codes" aria-label="Invitation codes">
      <p>
        <strong>Copy each code and send it yourself.</strong> Studio Pulse doesn’t email it, and it can’t be shown again after you leave this page.
      </p>
      <ul>
        {invitations.map((invitation) => (
          <li key={invitation.token} className="web-invite__code">
            <p>
              {invitation.email}{' '}
              <span className="web-invite__note">{ROLE_LABEL[invitation.role]}, valid until {formatLongDate(invitation.expiresAt)}</span>
            </p>
            <CopyText value={invitation.token} label={`invitation code for ${invitation.email}`} />
          </li>
        ))}
      </ul>
      <p className="web-invite__note">A code works once. They sign in with the address above it and enter it under Join workspace, or in Settings › Profile if they already have a workspace.</p>
    </section>
  );
}
