/** Settings › Integrations: every outside service in one place, and what each one is used for. */

import { useEffect, useRef, useState } from 'react';
import type { IntegrationProvider } from '@studio-pulse/database';
import { Badge, Banner, Button, Card, PanelRow, Skeleton } from '@studio-pulse/ui';

import { useWorkspace } from '../../../app/workspace';
import { ConfirmDialog, LoadingRows, ProblemBanner, useAction } from '../../../components/common';
import { notifyProblem, notifySuccess } from '../../../components/notices';
import { asProblem } from '../../../lib/errors';
import type { Problem } from '../../../lib/errors';
import { formatRelative } from '../../../lib/format';
import { keepProviderReturn, takeProviderReturn } from '../../../lib/integrationReturn';
import type { ProviderReturn } from '../../../lib/integrationReturn';
import {
  CONNECTED_MESSAGE, DISCONNECT_NOTE, PROVIDERS, PROVIDER_NAME,
  availableProviders, describeConnection, disconnect, finishConnecting, integrationsKey, listConnections,
} from '../../../lib/integrations';
import type { Connection } from '../../../lib/integrations';
import { invalidate, useQuery } from '../../../lib/store';
import type { QueryResult } from '../../../lib/store';
import { CalendarCard } from './CalendarCard';
import { useConnect } from './parts';
import { SlackChannelsCard, SlackMessagesCard } from './SlackCards';
import { WebhooksCard } from './WebhooksCard';

export function IntegrationsSettings() {
  const { client, workspace } = useWorkspace();
  const key = integrationsKey(workspace.id);
  const admin = workspace.role !== 'member';
  const connections = useQuery(`${key}connections`, () => listConnections(client, workspace.id));
  const available = useQuery(connections.data ? `${key}available` : null, () => availableProviders(client));
  const of = (provider: IntegrationProvider) => connections.data?.find((one) => one.provider === provider);
  const slack = of('slack')?.status ?? 'disconnected';
  const calendar = of('google_calendar');

  // The server changes these on its own, so the next visit reads them again.
  useEffect(() => () => invalidate(key, () => false), [key]);

  return (
    <>
      <FinishConnecting />
      {connections.data ? (
        <>
          <ConnectionsCard connections={connections.data} available={available} />
          {admin && slack !== 'disconnected' ? <SlackChannelsCard connected={slack === 'active'} /> : null}
          {slack === 'active' ? <SlackMessagesCard /> : null}
          {calendar && calendar.status !== 'disconnected' ? <CalendarCard connection={calendar} /> : null}
          {admin ? <WebhooksCard reachable={!available.problem} /> : null}
        </>
      ) : connections.problem ? (
        <ProblemBanner problem={connections.problem} title="Integrations aren’t available" onRetry={() => void connections.reload()} />
      ) : <Card title="Connections"><LoadingRows rows={3} label="Loading integrations" /></Card>}
    </>
  );
}

/** The last step after a provider sent the browser back here. */
function FinishConnecting() {
  const { client } = useWorkspace();
  const [back, setBack] = useState<ProviderReturn | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const shown = useRef(false);

  async function finish(from: ProviderReturn) {
    setBack(from);
    setProblem(null);
    try {
      const { purpose, workspaceId } = await finishConnecting(client, from);
      setBack(null);
      notifySuccess(CONNECTED_MESSAGE[purpose]);
      invalidate(integrationsKey(workspaceId));
    } catch (error) {
      const caught = asProblem(error);
      // It may not have arrived. Retry takes it back, or else the next visit does.
      if (caught.kind === 'network') keepProviderReturn(from);
      if (shown.current) return setProblem(caught);
      // They went to another page meanwhile.
      notifyProblem(caught, 'It wasn’t connected:');
    }
  }

  useEffect(() => {
    shown.current = true;
    const from = takeProviderReturn();
    if (from) void finish(from);
    return () => {
      shown.current = false;
    };
    // On arrival only: the answer can be taken once.
  }, []);

  if (!back) return null;
  if (!problem) return <Banner tone="info">Finishing the connection…</Banner>;
  // Asking again helps only when the request may not have arrived: the provider's code works once.
  return (
    <ProblemBanner problem={problem} title="It wasn’t connected"
      {...(problem.kind === 'network' ? { onRetry: () => void finish(takeProviderReturn() ?? back) } : {})} />
  );
}

function ConnectionsCard({ connections, available }: {
  connections: readonly Connection[];
  available: QueryResult<ReadonlySet<IntegrationProvider>>;
}) {
  const { client, workspace } = useWorkspace();
  const { connect, pending } = useConnect();
  const { run } = useAction();
  const [leaving, setLeaving] = useState<IntegrationProvider | null>(null);
  const admin = workspace.role !== 'member';

  async function leave(provider: IntegrationProvider): Promise<boolean> {
    const done = await run(async () => {
      await disconnect(client, workspace.id, provider);
      return true;
    }, `${PROVIDER_NAME[provider]} is disconnected.`, 'Couldn’t disconnect:');
    invalidate(integrationsKey(workspace.id));
    return done ?? false;
  }

  return (
    <Card title="Connections" description="Slack is shared by the workspace. Google Calendar and Figma are only yours.">
      {available.problem ? (
        <ProblemBanner problem={available.problem} title="Nothing can be connected right now" onRetry={() => void available.reload()} />
      ) : null}
      <ul className="web-connections">
        {PROVIDERS.map((provider) => {
          const connection = connections.find((one) => one.provider === provider);
          const view = describeConnection(provider, connection, { available: available.data?.has(provider), admin });
          const name = PROVIDER_NAME[provider];
          const used = view.state === 'connected' && connection?.last_success_at ? ` Last used ${formatRelative(connection.last_success_at)}.` : '';
          return (
            <li key={provider}>
              <PanelRow title={name} badge={<Badge tone={view.tone}>{view.label}</Badge>} note={`${view.note}${used && !/[.!?]$/.test(view.note) ? '.' : ''}${used}`}>
                {view.state === 'unknown' && available.loading ? <Skeleton width={84} height={30} /> : null}
                {view.canConnect || view.canDisconnect ? (
                  <div className="web-connections__actions">
                    {view.canDisconnect ? <Button size="sm" variant="ghost" aria-label={`Disconnect ${name}`} onClick={() => setLeaving(provider)}>Disconnect</Button> : null}
                    {view.canConnect ? (
                      <Button size="sm" disabled={pending} aria-label={view.state === 'broken' ? `Connect ${name} again` : `Connect ${name}`}
                        onClick={() => void connect(provider)}>
                        {view.state === 'broken' ? 'Connect again' : 'Connect'}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </PanelRow>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog open={leaving !== null} title={leaving ? `Disconnect ${PROVIDER_NAME[leaving]}?` : ''} confirmLabel="Disconnect" danger
        onConfirm={async () => (leaving ? leave(leaving) : true)} onClose={() => setLeaving(null)}>
        <p>{leaving ? DISCONNECT_NOTE[leaving] : null}</p>
      </ConfirmDialog>
    </Card>
  );
}
