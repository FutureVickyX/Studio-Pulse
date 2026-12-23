import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Badge, Field, Separator, SplitPanel, TextInput } from '@studio-pulse/ui';

import { refreshTable, useWorkspace } from '../../app/workspace';
import { Avatar, useAction } from '../../components/common';
import { formatLongDate } from '../../lib/format';
import { ROLE_LABEL, validateName } from '../../lib/model';
import { renameProfile } from '../../lib/settings';
import { invalidate, setQueryData } from '../../lib/store';
import { JoinWorkspace } from './JoinWorkspace';
import { Fact, SaveActions, useSignInDetails } from './parts';

export function ProfileSettings() {
  return (
    <>
      <ProfilePanel />
      <JoinWorkspace />
    </>
  );
}

function ProfilePanel() {
  const { client, user, workspace, workspaces } = useWorkspace();
  const details = useSignInDetails();
  const { run, pending } = useAction();
  const id = useId();
  /** Null while the saved name is shown. */
  const [draft, setDraft] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const name = draft ?? user.displayName;
  const changed = name.trim() !== user.displayName;
  const problem = validateName(name, 'Your name', 80);
  const error = touched ? problem : null;
  const others = workspaces.filter((w) => w.id !== workspace.id);

  function reset() {
    setDraft(null);
    setTouched(false);
    // Save and Cancel are about to go, with the focus.
    document.getElementById(`${id}-name`)?.focus();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!changed) return;
    setTouched(true);
    if (problem) return document.getElementById(`${id}-name`)?.focus();
    const next = name.trim();
    const saved = await run(async () => {
      await renameProfile(client, user.id, next);
      return true;
    }, 'Name saved.', 'Couldn’t save your name:');
    if (!saved) return;
    const key = `user:${user.id}:profile`;
    setQueryData<Map<string, string>>(key, (names) => new Map(names).set(user.id, next));
    invalidate(key);
    for (const { id: ws } of workspaces) refreshTable(ws, 'members');
    reset();
  }

  return (
    <SplitPanel
      aria-label="Profile"
      side={
        <>
          <div className="web-preview">
            <p className="web-preview__label">How teammates see you</p>
            <div className="web-preview__person">
              <Avatar name={name.trim() || user.displayName} size={40} />
              <div>
                <p className="web-preview__name">{name.trim() || user.displayName}</p>
                <p className="sp-muted">{ROLE_LABEL[workspace.role]}</p>
              </div>
            </div>
          </div>
          {details.data || others.length > 0 ? (
            <>
              <Separator />
              <dl className="web-facts">
                {details.data ? <Fact label="Account created">{formatLongDate(details.data.createdAt)}</Fact> : null}
                {others.length > 0 ? (
                  <Fact label={others.length === 1 ? 'Other workspace' : 'Other workspaces'}>
                    <ul>{others.map((w) => <li key={w.id}>{w.name} <span className="sp-muted">· {ROLE_LABEL[w.role]}</span></li>)}</ul>
                  </Fact>
                ) : null}
              </dl>
            </>
          ) : null}
        </>
      }
      footer={changed ? <SaveActions form={`${id}-form`} pending={pending} onCancel={reset} /> : null}
    >
      <form id={`${id}-form`} className="web-identity" noValidate onSubmit={(event) => void save(event)}>
        <Avatar name={name.trim() || user.displayName} size={56} />
        <Field label="Your name" htmlFor={`${id}-name`} error={error} errorId={`${id}-error`}>
          <TextInput id={`${id}-name`} autoComplete="name" value={name} readOnly={pending} invalid={Boolean(error)}
            aria-describedby={error ? `${id}-error` : undefined} onChange={(event) => setDraft(event.currentTarget.value)} />
        </Field>
      </form>
      <dl className="web-facts">
        <Fact label="Email" note="You sign in with it here and in the desktop app.">
          <span className="web-fact__value">
            {user.email ?? 'None'}
            {details.data?.emailConfirmed ? <Badge tone="success">Verified</Badge> : null}
          </span>
        </Fact>
      </dl>
    </SplitPanel>
  );
}
