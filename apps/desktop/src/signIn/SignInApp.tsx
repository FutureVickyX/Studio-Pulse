/**
 * The sign-in window (window_manager.rs): over the main one, for as long as signing in takes. The
 * native side closes it once somebody is signed in, and the main window hears about it like about any
 * other change of the account.
 */

import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { SignInInput, SignUpInput } from '@studio-pulse/shared-types';
import { Banner, BrandMark, Button, Field, PasswordInput, TextInput } from '@studio-pulse/ui';
import { InlineError } from '../components/common';
import { useAccount, useCommandAction } from '../hooks/useCloud';
import {
  displayNameError,
  emailError,
  NAME_MAX_LENGTH,
  normalizeEmail,
  normalizeName,
  PASSWORD_MIN_LENGTH,
  passwordError,
} from '../lib/account';
import { call } from '../lib/api';

export function SignInApp() {
  const { data: account, error } = useAccount();
  if (!account && !error) return null;
  return <SignInForm expiredEmail={account?.state === 'sessionExpired' ? account.email : null} />;
}

type AuthMode = 'signIn' | 'signUp';

/**
 * Email + password sign-in, with an optional switch to account creation. The password is held in
 * state only while it is being typed: it is cleared the moment the form is sent, whatever the
 * outcome, and is never logged.
 */
function SignInForm({ expiredEmail }: {
  /** The account whose sign-in expired: its address is filled in, and there is none to create. */
  expiredEmail: string | null;
}) {
  const allowSignUp = expiredEmail === null;
  const [mode, setMode] = useState<AuthMode>('signIn');
  const [email, setEmail] = useState(expiredEmail ?? '');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const base = useId();
  const ids = { email: `${base}-email`, password: `${base}-password`, name: `${base}-name` };

  const signIn = useCommandAction((input: SignInInput) => call('sign_in', { input }));
  const signUp = useCommandAction((input: SignUpInput) => call('sign_up', { input }));
  const pending = signIn.pending || signUp.pending;
  const serverError = mode === 'signIn' ? signIn.error : signUp.error;
  const signingUp = allowSignUp && mode === 'signUp';

  const errors = {
    email: emailError(email),
    password: passwordError(password, signingUp ? 'signUp' : 'signIn'),
    name: signingUp ? displayNameError(displayName) : null,
  };

  // The window has nothing else to do: typing can start at once.
  const start = useRef(expiredEmail === null ? emailRef : passwordRef);
  useEffect(() => start.current.current?.focus(), []);

  function switchMode(next: AuthMode) {
    setMode(next);
    setShowErrors(false);
    setNotice(null);
    setPassword('');
    setPasswordVisible(false);
    signIn.clearError();
    signUp.clearError();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setNotice(null);
    if (errors.email || errors.name || errors.password) {
      setShowErrors(true);
      (errors.email ? emailRef : errors.name ? nameRef : passwordRef).current?.focus();
      return;
    }
    // From here on the password exists only in this call's arguments.
    const secret = password;
    setPassword('');
    setPasswordVisible(false);
    setShowErrors(false);
    if (signingUp) {
      const result = await signUp.run({ email: normalizeEmail(email), password: secret, displayName: normalizeName(displayName) });
      if (!result) {
        passwordRef.current?.focus();
        return;
      }
      if (result.status === 'confirmationRequired') {
        setMode('signIn');
        signIn.clearError();
        setNotice('Check your email to confirm your address, then sign in here.');
        passwordRef.current?.focus();
      }
      return;
    }
    const result = await signIn.run({ email: normalizeEmail(email), password: secret });
    if (!result) passwordRef.current?.focus();
  }

  return (
    <main className="app-signin">
      <BrandMark size={44} />
      <h1 className="app-entry__title">{signingUp ? 'Create an account' : allowSignUp ? 'Sign in' : 'Sign in again'}</h1>
      {notice ? (
        <Banner tone="success" compact>
          {notice}
        </Banner>
      ) : null}
      <form className="app-auth" onSubmit={(event) => void submit(event)} noValidate aria-busy={pending || undefined}>
        <Field label="Email" htmlFor={ids.email} error={showErrors ? errors.email ?? undefined : undefined} errorId={`${ids.email}-error`}>
          <TextInput
            ref={emailRef}
            id={ids.email}
            name="email"
            type="email"
            value={email}
            autoComplete="email"
            autoCapitalize="off"
            spellCheck={false}
            readOnly={pending}
            invalid={showErrors && errors.email !== null}
            aria-describedby={showErrors && errors.email ? `${ids.email}-error` : undefined}
            onChange={(event) => setEmail(event.currentTarget.value)}
          />
        </Field>
        {signingUp ? (
          <Field
            label="Your name"
            htmlFor={ids.name}
            hint="Shown to people in your workspaces."
            error={showErrors ? errors.name ?? undefined : undefined}
            errorId={`${ids.name}-error`}
          >
            <TextInput
              ref={nameRef}
              id={ids.name}
              name="name"
              value={displayName}
              autoComplete="name"
              maxLength={NAME_MAX_LENGTH * 2}
              readOnly={pending}
              invalid={showErrors && errors.name !== null}
              aria-describedby={showErrors && errors.name ? `${ids.name}-error` : undefined}
              onChange={(event) => setDisplayName(event.currentTarget.value)}
            />
          </Field>
        ) : null}
        <Field
          label="Password"
          htmlFor={ids.password}
          error={showErrors ? errors.password ?? undefined : undefined}
          errorId={`${ids.password}-error`}
          hint={signingUp ? `At least ${PASSWORD_MIN_LENGTH} characters.` : undefined}
        >
          <PasswordInput
            ref={passwordRef}
            id={ids.password}
            name="password"
            value={password}
            onValueChange={setPassword}
            visible={passwordVisible}
            onToggleVisible={() => setPasswordVisible((value) => !value)}
            autoComplete={signingUp ? 'new-password' : 'current-password'}
            invalid={showErrors && !!errors.password}
            aria-describedby={showErrors && errors.password ? `${ids.password}-error` : undefined}
            readOnly={pending}
          />
        </Field>
        <InlineError error={serverError} />
        <div className="app-auth__actions">
          <Button type="submit" variant="primary" pending={pending}>
            {signingUp ? 'Create account' : 'Sign in'}
          </Button>
          {allowSignUp ? (
            <span className="app-auth__switch">
              {signingUp ? 'Already have an account?' : 'New to Studio Pulse?'}{' '}
              <button
                type="button"
                className="app-link"
                disabled={pending}
                onClick={() => switchMode(signingUp ? 'signIn' : 'signUp')}
              >
                {signingUp ? 'Sign in' : 'Create an account'}
              </button>
            </span>
          ) : null}
        </div>
        <p className="app-footnote">Studio Pulse never stores your password.</p>
      </form>
    </main>
  );
}
