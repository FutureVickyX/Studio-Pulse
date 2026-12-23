import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { Badge, Banner, Button, Dialog, Field, PanelRow, PasswordInput, Separator, SkeletonLines, SplitPanel } from '@studio-pulse/ui';

import { useWorkspace } from '../../app/workspace';
import { ConfirmDialog, ProblemBanner, useAction } from '../../components/common';
import { notifyProblem, notifySuccess } from '../../components/notices';
import { asProblem } from '../../lib/errors';
import { formatLongDate } from '../../lib/format';
import { changePassword, signOutOthers } from '../../lib/settings';
import { invalidate } from '../../lib/store';
import { dateAndTime, Fact, signInKey, useSignInDetails } from './parts';

export function SecuritySettings() {
  const { client, user } = useWorkspace();
  const details = useSignInDetails();
  const { run } = useAction();
  const [dialog, setDialog] = useState<'password' | 'others' | null>(null);
  const close = () => setDialog(null);
  const { data } = details;

  return (
    <SplitPanel
      aria-label="Security"
      side={
        details.problem && !data ? (
          <ProblemBanner problem={details.problem} title="Couldn’t load your sign-in details" onRetry={() => void details.reload()} />
        ) : data ? (
          <dl className="web-facts">
            {data.lastSignInAt ? <Fact label="Last sign-in" note="On any device">{dateAndTime(data.lastSignInAt)}</Fact> : null}
            <Fact label="Account created">{formatLongDate(data.createdAt)}</Fact>
          </dl>
        ) : <SkeletonLines lines={3} label="Loading your sign-in details" />
      }
    >
      <PanelRow title="Sign-in email" note={user.email ?? 'None'}
        badge={data ? <Badge tone={data.emailConfirmed ? 'success' : 'warning'}>{data.emailConfirmed ? 'Verified' : 'Not confirmed'}</Badge> : null} />
      <Separator />
      {user.email ? (
        <>
          <PanelRow title="Password" note="Used here and in the desktop app. Changing it signs you out everywhere else.">
            <Button onClick={() => setDialog('password')}>Change password</Button>
          </PanelRow>
          <Separator />
        </>
      ) : null}
      <PanelRow title="Other devices" note="Ends every other session, the desktop app’s included. You stay signed in here.">
        <Button onClick={() => setDialog('others')}>Sign out everywhere else</Button>
      </PanelRow>
      {dialog === 'password' && user.email ? <PasswordDialog email={user.email} onClose={close} /> : null}
      <ConfirmDialog open={dialog === 'others'} title="Sign out everywhere else?" confirmLabel="Sign out" onClose={close}
        onConfirm={async () => (await run(async () => {
          await signOutOthers(client);
          return true;
        }, 'Signed out everywhere else.', 'Couldn’t sign out the other devices:')) ?? false}>
        <div className="web-form">
          <p>Your other browsers and the desktop app will ask you to sign in again. {MAY_TAKE_AN_HOUR}</p>
          <p className="sp-muted">{DESKTOP_KEEPS_TRACKING}</p>
        </div>
      </ConfirmDialog>
    </SplitPanel>
  );
}

const DESKTOP_KEEPS_TRACKING =
  'The desktop app keeps tracking on your computer, and stops uploading once it is signed out.';
/** Signing out ends a session, not the pass it already holds. */
const MAY_TAKE_AN_HOUR = 'A device in use right now may take up to an hour to notice.';

export const PASSWORD_MIN = 8;

interface Refusal {
  /** The field to correct, when it is one of the two. */
  readonly field: 'current' | 'new' | null;
  readonly message: string;
}

/** What can be told before asking the server. */
export function checkPasswords(current: string, next: string): Refusal | null {
  if (!current) return { field: 'current', message: 'Enter your current password.' };
  if (next.length < PASSWORD_MIN) return { field: 'new', message: `Use at least ${PASSWORD_MIN} characters.` };
  return null;
}

/** The passwords live only as long as this dialog. */
function PasswordDialog({ email, onClose }: { email: string; onClose: () => void }) {
  const { client, user } = useWorkspace();
  const id = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const focus = (field: Refusal['field']) => {
    if (field) document.getElementById(`${id}-${field}`)?.focus();
  };

  useEffect(() => focus('current'), []);

  function refuse(why: Refusal) {
    // Rendered now, so the error is linked to its field before that takes focus.
    flushSync(() => setRefusal(why));
    focus(why.field);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const wrong = checkPasswords(current, next);
    if (wrong) return refuse(wrong);
    setRefusal(null);
    setPending(true);
    try {
      const result = await changePassword(client, email, current, next);
      if (result.status === 'refused') return refuse({ field: result.field, message: result.problem.message });
      invalidate(signInKey(user.id));
      if (result.othersSignedOut) notifySuccess('Password changed. Your other devices will be signed out within an hour.');
      else notifyProblem({ kind: 'unknown', message: 'Use “Sign out everywhere else” to try again.' }, 'Your password was changed, but your other devices are still signed in.');
      onClose();
    } catch (error) {
      refuse({ field: null, message: asProblem(error).message });
    } finally {
      setPending(false);
    }
  }

  const field = (name: 'current' | 'new') => ({
    id: `${id}-${name}`,
    readOnly: pending,
    error: refusal?.field === name ? refusal.message : null,
  });
  return (
    <Dialog open title="Change password" onClose={onClose} dismissible={!pending}
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>Cancel</Button>
          <Button type="submit" form={id} variant="primary" pending={pending}>Change password</Button>
        </>
      }>
      <form id={id} className="web-form" noValidate onSubmit={(event) => void submit(event)}>
        {refusal && !refusal.field ? <Banner tone="danger" compact>{refusal.message}</Banner> : null}
        {/* Tells a password manager which account this is. */}
        <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
        <PasswordField {...field('current')} label="Current password" autoComplete="current-password" value={current} onChange={setCurrent} />
        <PasswordField {...field('new')} label="New password" autoComplete="new-password" value={next} onChange={setNext}
          hint={`At least ${PASSWORD_MIN} characters`} />
        <p className="sp-muted">This signs you out everywhere else. {MAY_TAKE_AN_HOUR} {DESKTOP_KEEPS_TRACKING}</p>
      </form>
    </Dialog>
  );
}

function PasswordField({ id, label, hint, error, value, onChange, autoComplete, readOnly }: {
  id: string;
  label: string;
  hint?: string;
  error: string | null;
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'current-password' | 'new-password';
  readOnly: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <Field label={label} htmlFor={id} error={error} errorId={`${id}-error`} hint={hint ? <span id={`${id}-hint`}>{hint}</span> : null}>
      <PasswordInput id={id} name={autoComplete} autoComplete={autoComplete} value={value} onValueChange={onChange} readOnly={readOnly}
        visible={visible} onToggleVisible={() => setVisible((shown) => !shown)} invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined} />
    </Field>
  );
}
