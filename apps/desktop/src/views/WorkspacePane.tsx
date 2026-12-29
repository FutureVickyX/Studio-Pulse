/**
 * The team workspace (apps/web) inside the main window. It is another site, so it lives in a frame:
 * it can't call native commands (docs/architecture.md §7), and the two talk only through the
 * messages in shared-types/embed. It stays loaded while other pages are shown.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkspaceSection } from '@studio-pulse/shared-types';
import type { AppMessage, ForwardedKey } from '@studio-pulse/shared-types/embed';
import { Button, EmptyState, SkeletonLines } from '@studio-pulse/ui';
import type { Appearance } from '@studio-pulse/ui';
import { call, toCommandError } from '../lib/api';
import { CLOSED, FRAME_SANDBOX, frameAddress, frameMessage, NO_ANSWER, passProblem } from '../lib/workspaceFrame';
import type { FrameProblem, TeamView } from '../lib/workspaceFrame';

/** Neither loading nor signing in takes this long unless something is wrong. */
const PATIENCE_MS = 30_000;
/** Once a page has loaded, it answers at once if it is the workspace and not an error page. */
const LOADED_PATIENCE_MS = 5_000;

type Phase = 'loading' | 'signingIn' | 'open' | FrameProblem;

interface WorkspacePaneProps {
  base: string;
  view: TeamView;
  /** The workspace chosen in Settings › Profile. */
  workspaceId: string | null;
  appearance: Appearance;
  onPage: (page: WorkspaceSection | null) => void;
  onKey: (key: ForwardedKey) => void;
  /** False while the sign-in is expired. */
  signedIn: boolean;
  onSignIn: () => void;
  onProfile: () => void;
}

export function WorkspacePane({ base, view, workspaceId, appearance, onPage, onKey, signedIn, onSignIn, onProfile }: WorkspacePaneProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('loading');
  const [loaded, setLoaded] = useState(false);
  const { target, request, shown } = view;

  const send = useCallback((message: AppMessage) => {
    frame.current?.contentWindow?.postMessage(message, new URL(base).origin);
  }, [base]);

  // What the listener needs at the moment a message arrives.
  const latest = useRef({ workspaceId, appearance, target, onPage, onKey });
  useEffect(() => { latest.current = { workspaceId, appearance, target, onPage, onKey }; });

  useEffect(() => {
    let current = true;
    let asking = false;
    const signIn = async () => {
      if (asking) return;
      asking = true;
      setPhase('signingIn');
      const { appearance: look, target: section, workspaceId: chosen } = latest.current;
      send({ type: 'appearance', appearance: look });
      send({ type: 'go', section });
      try {
        const pass = await call('create_workspace_pass');
        if (current) send({ type: 'pass', ...pass, workspaceId: chosen });
      } catch (error) {
        if (current) setPhase(passProblem(toCommandError(error).code));
      } finally {
        asking = false;
      }
    };
    const listen = (event: MessageEvent) => {
      const message = frameMessage(event, frame.current?.contentWindow, base);
      if (message?.type === 'ready') void signIn();
      else if (message?.type === 'opened') setPhase('open');
      else if (message?.type === 'closed') setPhase(CLOSED);
      else if (message?.type === 'page') latest.current.onPage(message.section);
      else if (message?.type === 'key') latest.current.onKey(message);
    };
    window.addEventListener('message', listen);
    return () => {
      current = false;
      window.removeEventListener('message', listen);
    };
  }, [attempt, base, send]);

  useEffect(() => {
    if (phase !== 'loading' && phase !== 'signingIn') return;
    const timer = window.setTimeout(
      () => setPhase(NO_ANSWER),
      phase === 'loading' && loaded ? LOADED_PATIENCE_MS : PATIENCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [phase, loaded, attempt]);

  const retry = useCallback(() => {
    setPhase('loading');
    setLoaded(false);
    setAttempt((n) => n + 1);
  }, []);
  // Asking for a team page again, or signing in again, is also a new try.
  const failed = typeof phase === 'object';
  const answered = useRef({ request, signedIn });
  useEffect(() => {
    const before = answered.current;
    answered.current = { request, signedIn };
    if (failed && (before.request !== request || (signedIn && !before.signedIn))) retry();
  }, [request, signedIn, failed, retry]);

  const open = phase === 'open';
  useEffect(() => { if (open) send({ type: 'go', section: target }); }, [open, target, request, send]);
  useEffect(() => { if (open) send({ type: 'appearance', appearance }); }, [open, appearance, send]);

  return (
    <section className="app-workspace" aria-label="Team workspace" data-shown={shown || undefined} inert={!shown}>
      <iframe
        key={attempt}
        ref={frame}
        className="app-workspace__frame"
        data-open={open || undefined}
        src={frameAddress(base)}
        title="Team workspace"
        sandbox={FRAME_SANDBOX}
        allow="clipboard-write"
        onLoad={() => setLoaded(true)}
      />
      {open ? null : (
        <div className="app-workspace__cover">
          {failed ? (
            <EmptyState
              title="Couldn’t open your workspace"
              action={<Button variant="primary" onClick={{ signIn: onSignIn, profile: onProfile, retry }[phase.next]}>
                {{ signIn: 'Sign in', profile: 'Open Profile', retry: 'Try again' }[phase.next]}
              </Button>}
            >
              {phase.problem}
            </EmptyState>
          ) : (
            <SkeletonLines lines={4} label="Opening your workspace" />
          )}
        </div>
      )}
    </section>
  );
}
