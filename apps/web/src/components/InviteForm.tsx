/** Invite people by email, one after the other. Used in the workspace setup and in Settings › Workspace. */

import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { flushSync } from 'react-dom';
import type { StudioPulseClient } from '@studio-pulse/database';
import { Banner, Button, Field, IconButton, IconCheck, IconCopy, IconUserPlus, Select, TextInput } from '@studio-pulse/ui';

import { keys } from '../app/workspace';
import * as api from '../lib/api';
import { asProblem } from '../lib/errors';
import type { Problem } from '../lib/errors';
import { ROLE_LABEL, formatInviteCode, validateEmail } from '../lib/model';
import type { WorkspaceInfo } from '../lib/model';
import { invalidate } from '../lib/store';

type InviteRole = 'member' | 'admin';

/** Owners invite admins and members, admins invite members (the database checks it again). */
export function inviteRoles(role: WorkspaceInfo['role']): readonly InviteRole[] {
  return role === 'owner' ? ['member', 'admin'] : role === 'admin' ? ['member'] : [];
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
  // Only the newest, so it is never unclear whose code is on screen.
  const [created, setCreated] = useState<{ email: string; code: string } | null>(null);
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
      const { token } = await api.createInvitation(client, workspaceId, email, as);
      setCreated({ email: email.trim(), code: token });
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
      <span className="sp-visually-hidden" role="status">{created ? `Invitation for ${created.email} created.` : ''}</span>
      {created ? <InvitationCode key={created.code} {...created} /> : null}
    </div>
  );
}

/** The code to send, and nothing else on screen: the waiting invitations are listed in Settings. */
export function InvitationCode({ email, code }: { email: string; code: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      // Without the space it is shown with.
      await navigator.clipboard.writeText(code);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  }

  return (
    <div className="sp-copy web-invite__code">
      <code>{formatInviteCode(code)}</code>
      <IconButton label={`Copy the invitation code for ${email}`} icon={result === 'copied' ? <IconCheck size={16} /> : <IconCopy size={16} />} onClick={() => void copy()} />
      <span className={result === 'failed' ? 'sp-copy__failed' : 'sp-visually-hidden'} role="status">
        {result === 'copied' ? 'Copied' : result === 'failed' ? 'Couldn’t copy. Select the code instead.' : ''}
      </span>
    </div>
  );
}
