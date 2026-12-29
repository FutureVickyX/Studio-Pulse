import { useState } from 'react';
import { Button, Dialog, IconSignOut } from '@studio-pulse/ui';
import { InlineError } from '../../components/common';
import { storeAccount, useCommandAction } from '../../hooks/useCloud';
import { call, openSignIn } from '../../lib/api';

/** Signing in and creating an account happen on the website; the app hears the result. */
export function SignInButton() {
  const open = useCommandAction(openSignIn);
  return (
    <>
      <Button variant="primary" size="sm" pending={open.pending} title="Opens in your browser" onClick={() => void open.run()}>Sign in</Button>
      <InlineError error={open.error} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Log out (always confirmed: every way to log out opens this dialog)
// ---------------------------------------------------------------------------------------------

/** Mount it to ask; it calls `onClose` when cancelled and once the account is signed out. */
export function SignOutDialog({ onClose }: { onClose: () => void }) {
  const signOut = useCommandAction(() => call('sign_out'));

  async function confirm() {
    const result = await signOut.run();
    if (!result) return;
    onClose();
    storeAccount(result);
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!signOut.pending}
      title="Log out on this device?"
      description="Your tracking history stays on this device, and tracking carries on as before."
      footerStart={<InlineError error={signOut.error} />}
      footer={
        <>
          <Button onClick={onClose} disabled={signOut.pending}>
            Cancel
          </Button>
          <Button variant="primary" icon={<IconSignOut size={14} />} pending={signOut.pending} onClick={() => void confirm()}>
            Log out
          </Button>
        </>
      }
    >
      <p className="app-dialog-text">
        Intervals that haven’t uploaded yet stay here. They upload once you sign in with this account again and a
        workspace is chosen.
      </p>
      <p className="app-dialog-text">
        While you’re logged out, new intervals stay on this device. They upload to the workspace chosen by whoever signs
        in here next. Nothing is deleted locally or in your workspaces.
      </p>
    </Dialog>
  );
}

export function SignOutButton({ label = 'Log out', variant = 'secondary' }: { label?: string; variant?: 'secondary' | 'ghost' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant={variant} icon={<IconSignOut size={14} />} onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open ? <SignOutDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}
