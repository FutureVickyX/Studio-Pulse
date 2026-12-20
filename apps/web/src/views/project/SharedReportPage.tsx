/**
 * The page a client report's share link opens (`#/r/<token>`), for anyone who has the link.
 *
 * - It uses its own client with the publishable key and no session: no sign-in is read, stored or
 *   sent, even in a browser signed in to the workspace.
 * - Its only request is `read_shared_project_report(token)`, which returns the approved snapshot
 *   of a live link or nothing. Unknown, expired and revoked links look the same, on purpose.
 * - A malformed link (`token: null`: cut short or mangled in a message) says it isn't available,
 *   like an expired one, without a request (`sharedPageStart`, `loadSharedReport`).
 * - The token stays in the fragment, which browsers never send to a server; the page sets no
 *   referrer and asks search engines not to index it.
 */

import { useEffect, useState } from 'react';
import type { StudioPulseClient } from '@studio-pulse/database';
import { Banner, BrandMark, Button, SkeletonLines } from '@studio-pulse/ui';

import { asProblem } from '../../lib/errors';
import type { Problem } from '../../lib/errors';
import { parseReportSnapshot } from '../../lib/projectModel';
import type { ReportSnapshot } from '../../lib/projectModel';
import { readSharedReport } from '../../lib/projectOps';
import { formatLongDate } from '../../lib/format';
import { ReportDocument } from './ReportDocument';
import { printReport } from './print';

export type SharedReportState =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'failed'; readonly problem: Problem }
  | { readonly status: 'ready'; readonly report: ReportSnapshot; readonly publishedAt: string; readonly expiresAt: string };

/** Keeps the page out of search results while it is open. */
function useNoIndex(): void {
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
}

/** What the page shows first: a malformed link (`null`) isn't available, a token is being read. */
export function sharedPageStart(token: string | null): 'unavailable' | 'loading' {
  return token === null ? 'unavailable' : 'loading';
}

/**
 * The page's one request: reads the report behind `token`, showing each state as it comes, and
 * returns the cleanup that drops a late answer. A malformed link (`null`) asks nothing and shows
 * nothing new: it starts unavailable (`sharedPageStart`), and App keys the page by its token.
 */
export function loadSharedReport(client: StudioPulseClient, token: string | null, show: (state: SharedReportState) => void): () => void {
  if (token === null) return () => undefined;
  let active = true;
  show({ status: 'loading' });
  readSharedReport(client, token).then(
    (result) => {
      if (!active) return;
      const report = result ? parseReportSnapshot(result.report) : null;
      show(result && report ? { status: 'ready', report, publishedAt: result.publishedAt, expiresAt: result.expiresAt } : { status: 'unavailable' });
    },
    (error: unknown) => {
      if (active) show({ status: 'failed', problem: asProblem(error) });
    },
  );
  return () => {
    active = false;
  };
}

export function SharedReportPage({ client, token }: { client: StudioPulseClient; token: string | null }) {
  const [state, setState] = useState<SharedReportState>(() => ({ status: sharedPageStart(token) }));
  const [attempt, setAttempt] = useState(0);
  useNoIndex();

  // `attempt`: Retry reads it again.
  useEffect(() => loadSharedReport(client, token, setState), [client, token, attempt]);

  useEffect(() => {
    const previous = document.title;
    document.title = state.status === 'ready' ? `${state.report.title} · Client report` : 'Client report';
    return () => {
      document.title = previous;
    };
  }, [state]);

  return (
    <div className="web-shared">
      <header className="web-shared__bar">
        <BrandMark size={20} title="Studio Pulse" />
        <span className="web-shared__label">Client report</span>
        {state.status === 'ready' ? (
          <Button size="sm" onClick={printReport}>
            Print or save as PDF
          </Button>
        ) : null}
      </header>
      <main className="web-shared__main">
        {state.status === 'loading' ? (
          <SkeletonLines lines={6} label="Loading the report" />
        ) : state.status === 'unavailable' ? (
          <Banner tone="neutral" title="This link isn’t available">
            It may have expired or been revoked. Ask the person who shared it for a new link.
          </Banner>
        ) : state.status === 'failed' ? (
          <Banner tone="warning" title="Couldn’t load the report" onRetry={() => setAttempt((n) => n + 1)}>
            {state.problem.message}
          </Banner>
        ) : (
          <>
            <ReportDocument report={state.report} publishedAt={state.publishedAt} printable />
            <p className="web-shared__footnote">{`A read-only report shared from Studio Pulse. This link works until ${formatLongDate(state.expiresAt)}.`}</p>
          </>
        )}
      </main>
    </div>
  );
}
