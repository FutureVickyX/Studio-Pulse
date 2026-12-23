/**
 * Signed in, but in no workspace yet: set one up in three steps, or join one with an invitation
 * code. The workspace is created at the end of the second step; the page stays for the invitations
 * until `onJoined` opens it. A reload after that opens the workspace instead of coming back here.
 */

import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode, RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { StudioPulseClient } from '@studio-pulse/database';
import { Banner, Button, Field, Stepper, Tabs, TextInput } from '@studio-pulse/ui';

import * as api from '../lib/api';
import { asProblem } from '../lib/errors';
import type { Problem } from '../lib/errors';
import { validateName } from '../lib/model';
import { renameWorkspace, setTimeEntryVisibility } from '../lib/settings';
import type { Visibility } from '../lib/settings';
import { InviteForm } from '../components/InviteForm';
import { notifySuccess } from '../components/notices';
import { AuthLayout } from './AuthLayout';

const modes = [
  { value: 'create', label: 'Create workspace' },
  { value: 'join', label: 'Join workspace' },
] as const;
type Mode = (typeof modes)[number]['value'];

const STEPS = ['Workspace', 'Team', 'Invite'] as const;

export const VISIBILITY_CHOICES: ReadonlyArray<{ value: Visibility; label: string; description: string }> = [
  { value: 'private', label: 'Private to each person', description: 'Everyone sees only their own tracked time. That includes you.' },
  {
    value: 'admins',
    label: 'Owners and admins',
    description: 'Owners and admins see everyone’s tracked time: which apps, when and for how long, as it happens. Members see only their own.',
  },
];

/**
 * Creates the workspace and returns its id. After a failed attempt (`retry`), looks first: the
 * workspace may exist although the answer was lost. This account had none, so one it owns is that one.
 */
export async function createOnce(client: StudioPulseClient, name: string, retry: boolean): Promise<string> {
  const landed = retry ? (await api.listMyWorkspaces(client)).find((workspace) => workspace.role === 'owner') : undefined;
  if (!landed) return api.createWorkspace(client, name);
  if (landed.name !== name.trim()) await renameWorkspace(client, landed.id, name);
  return landed.id;
}

export function Onboarding({
  client,
  email,
  onJoined,
}: {
  client: StudioPulseClient;
  email: string | null;
  onJoined: (workspaceId: string) => Promise<void>;
}) {
  const [mode, setMode] = useState<Mode>('create');
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('private');
  const [token, setToken] = useState('');
  // Once one of these is set, trying again never creates or joins a second time.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [joinedId, setJoinedId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const retry = useRef(false);

  // Each new step is announced from its heading; the first one leaves focus where it is.
  const heading = useRef<HTMLHeadingElement>(null);
  const view = `${step}:${createdId ?? ''}`;
  const shown = useRef(view);
  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    heading.current?.focus();
  }, [view]);

  async function run(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(asProblem(error));
    } finally {
      setPending(false);
    }
  }

  function goTo(next: number) {
    setProblem(null);
    setStep(next);
  }

  const create = () =>
    run(async () => {
      let id = createdId;
      if (id === null) {
        const again = retry.current;
        retry.current = true;
        id = await createOnce(client, name, again);
        setCreatedId(id);
        // A new workspace is private already.
        if (visibility === 'private') return setStep(2);
      }
      await setTimeEntryVisibility(client, id, visibility);
      setStep(2);
    });

  const open = (id: string) =>
    run(async () => {
      await onJoined(id);
      // That takes this page away, unless the list of workspaces couldn't be read again.
      setProblem({ kind: 'network', message: 'Couldn’t open the workspace. Check your connection and try again.' });
    });

  const join = () =>
    run(async () => {
      const id = joinedId ?? (await api.acceptInvitation(client, token));
      setJoinedId(id);
      if (joinedId === null) notifySuccess('You joined the workspace.');
      await onJoined(id);
      setProblem({ kind: 'network', message: 'You joined, but the workspace couldn’t be opened. Check your connection and try again.' });
    });

  const content =
    mode === 'join' ? (
      <JoinForm token={token} onToken={setToken} pending={pending} problem={problem} onSubmit={() => void join()} />
    ) : (
      <>
        <div className="web-setup__steps">
          <Stepper steps={STEPS} current={step} label="Workspace setup" />
        </div>
        {step === 0 ? (
          <NameStep heading={heading} name={name} onName={setName} onContinue={() => goTo(1)} />
        ) : step === 1 || createdId === null ? (
          <TeamStep
            heading={heading}
            name={name.trim()}
            visibility={visibility}
            onVisibility={setVisibility}
            created={createdId !== null}
            pending={pending}
            problem={problem}
            onBack={() => goTo(0)}
            onSkip={() => goTo(2)}
            onSubmit={() => void create()}
          />
        ) : (
          <>
            <div className="web-setup__body">
              <StepHeading heading={heading} title="Invite your team">
                {name.trim()} is ready. You can invite people now, or later in Settings.
              </StepHeading>
              <InviteForm client={client} workspaceId={createdId} role="owner" />
              <ProblemNote problem={problem} />
            </div>
            <footer className="web-setup__footer">
              <Button variant="primary" pending={pending} onClick={() => void open(createdId)}>
                Open workspace
              </Button>
            </footer>
          </>
        )}
      </>
    );

  return (
    <AuthLayout>
      <div className="web-entry web-entry--setup">
        {createdId === null ? (
          <Tabs
            label="Create or join a workspace"
            items={modes}
            value={mode}
            onValueChange={(next) => {
              setProblem(null);
              setMode(next);
            }}
            disabled={pending}
            className="web-entry__tabs"
            panelClassName="sp-card web-setup"
          >
            {content}
          </Tabs>
        ) : (
          <section className="sp-card web-setup" aria-label="Set up your workspace">
            {content}
          </section>
        )}
        <p className="web-setup__account">
          {email ? `Signed in as ${email}. ` : ''}
          {createdId === null ? '' : 'Your workspace is kept if you log out. '}
          <button type="button" className="web-entry__link" onClick={() => void client.auth.signOut({ scope: 'local' })}>
            Log out
          </button>
        </p>
      </div>
    </AuthLayout>
  );
}

type HeadingRef = RefObject<HTMLHeadingElement | null>;

function StepHeading({ heading, title, children }: { heading?: HeadingRef; title: string; children: ReactNode }) {
  return (
    <div>
      <h1 className="web-setup__title" ref={heading} tabIndex={-1}>
        {title}
      </h1>
      <p className="web-setup__lead">{children}</p>
    </div>
  );
}

function ProblemNote({ problem, title }: { problem: Problem | null; title?: string }) {
  return problem ? (
    <Banner tone={problem.kind === 'network' ? 'warning' : 'danger'} title={title}>
      {problem.message}
    </Banner>
  ) : null;
}

/** `touched` is rendered before focus moves, so the field's error is linked by then. */
function useFieldCheck(id: string, error: string | null): { error: string | null; check: () => boolean } {
  const [touched, setTouched] = useState(false);
  return {
    error: touched ? error : null,
    check: () => {
      flushSync(() => setTouched(true));
      if (error) document.getElementById(id)?.focus();
      return error === null;
    },
  };
}

export function NameStep({ heading, name, onName, onContinue }: {
  heading?: HeadingRef;
  name: string;
  onName: (name: string) => void;
  onContinue: () => void;
}) {
  const { error, check } = useFieldCheck('ws-name', validateName(name, 'The workspace name', 80));
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (check()) onContinue();
      }}
    >
      <div className="web-setup__body">
        <StepHeading heading={heading} title="Set up your workspace">
          You’re not in a workspace yet. Create one for your studio: you become its owner and can invite your team.
        </StepHeading>
        <Field label="Workspace name" htmlFor="ws-name" hint="You can change it later." error={error} errorId="ws-name-error">
          <TextInput
            id="ws-name"
            inputSize="lg"
            autoComplete="organization"
            value={name}
            invalid={Boolean(error)}
            aria-describedby={error ? 'ws-name-error' : undefined}
            onChange={(event) => onName(event.currentTarget.value)}
          />
        </Field>
      </div>
      <footer className="web-setup__footer">
        <Button type="submit" variant="primary">
          Continue
        </Button>
      </footer>
    </form>
  );
}

export function TeamStep({ heading, name, visibility, onVisibility, created, pending, problem, onBack, onSkip, onSubmit }: {
  heading?: HeadingRef;
  name: string;
  visibility: Visibility;
  onVisibility: (visibility: Visibility) => void;
  /** The workspace exists, but this setting couldn't be saved. */
  created: boolean;
  pending: boolean;
  problem: Problem | null;
  onBack: () => void;
  onSkip: () => void;
  onSubmit: () => void;
}) {
  return (
    <form
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="web-setup__body">
        <StepHeading heading={heading} title="Who can see tracked time?">
          Time arrives here from the desktop app, for each person who chooses to share it. You can change this later in Settings.
        </StepHeading>
        <div className="web-choices" role="radiogroup" aria-label="Who can see tracked time?">
          {VISIBILITY_CHOICES.map((choice) => (
            <label key={choice.value} className="web-choice">
              <input
                type="radio"
                name="ws-visibility"
                value={choice.value}
                checked={visibility === choice.value}
                disabled={pending}
                onChange={() => onVisibility(choice.value)}
              />
              <span>
                <span className="web-choice__label">{choice.label}</span>
                <span className="web-choice__note">{choice.description}</span>
              </span>
            </label>
          ))}
        </div>
        <ProblemNote
          problem={problem}
          title={created ? `${name} was created, but this setting couldn’t be saved` : 'Couldn’t create the workspace'}
        />
      </div>
      <footer className="web-setup__footer">
        <Button variant="ghost" disabled={pending} onClick={created ? onSkip : onBack}>
          {created ? 'Continue without saving' : 'Back'}
        </Button>
        <Button type="submit" variant="primary" pending={pending}>
          {created ? 'Try again' : 'Create workspace'}
        </Button>
      </footer>
    </form>
  );
}

function JoinForm({ token, onToken, pending, problem, onSubmit }: {
  token: string;
  onToken: (token: string) => void;
  pending: boolean;
  problem: Problem | null;
  onSubmit: () => void;
}) {
  const { error, check } = useFieldCheck('ws-token', token.trim() ? null : 'Enter your invitation code.');
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (check()) onSubmit();
      }}
    >
      <div className="web-setup__body">
        <StepHeading title="Join your team">Ask an owner or admin of the workspace for an invitation code.</StepHeading>
        <Field
          label="Invitation code"
          htmlFor="ws-token"
          hint="It works once, for the email address it was made for."
          error={error}
          errorId="ws-token-error"
        >
          <TextInput
            id="ws-token"
            inputSize="lg"
            mono
            value={token}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            readOnly={pending}
            invalid={Boolean(error)}
            aria-describedby={error ? 'ws-token-error' : undefined}
            onChange={(event) => onToken(event.currentTarget.value)}
          />
        </Field>
        <ProblemNote problem={problem} />
      </div>
      <footer className="web-setup__footer">
        <Button type="submit" variant="primary" pending={pending}>
          Join workspace
        </Button>
      </footer>
    </form>
  );
}
