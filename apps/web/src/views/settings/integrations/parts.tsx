/** Pieces the webhook and Slack channel settings share. */

import { useId } from 'react';
import type { ReactNode } from 'react';
import type { IntegrationEvent } from '@studio-pulse/database';
import { Badge, Button, Checkbox, Dialog, EmptyState, IconMore, IconRefresh, Menu } from '@studio-pulse/ui';
import type { MenuItem } from '@studio-pulse/ui';

import { useWorkspace } from '../../../app/workspace';
import { LoadingRows, ProblemBanner, useAction } from '../../../components/common';
import { formatWhen } from '../../../lib/format';
import {
  EVENT_GROUPS, canResend, connectAddress, describeDelivery, describeEvents, eventLabel, integrationsKey, listDeliveries, resendDelivery, withEvents,
} from '../../../lib/integrations';
import type { ConnectPurpose, DestinationState } from '../../../lib/integrations';
import type { Project } from '../../../lib/model';
import { useQuery } from '../../../lib/store';

/** Sends the browser to the provider's page. It comes back to this tab. */
export function useConnect() {
  const { client, workspace } = useWorkspace();
  const { run, pending } = useAction();
  const connect = async (purpose: ConnectPurpose) => {
    const address = await run(() => connectAddress(client, workspace.id, purpose), undefined, 'Couldn’t start connecting:');
    if (address) window.location.assign(address);
  };
  return { connect, pending };
}

/** Which of the workspace's events something gets, in one line. */
export function scopeText(events: readonly string[], projectId: string | null, projects: readonly Project[] | undefined): string {
  const project = projectId === null ? 'every project' : (projects?.find(({ id }) => id === projectId)?.name ?? 'one project');
  return `${describeEvents(events)} · ${project}`;
}

export function EventPicker({ value, onChange, error }: {
  value: readonly string[];
  onChange: (events: IntegrationEvent[]) => void;
  error: string | null;
}) {
  const id = useId();
  return (
    <fieldset className="web-events" aria-describedby={error ? id : undefined}>
      <legend className="sp-field__label">Events</legend>
      {EVENT_GROUPS.map(({ label, events }) => {
        const all = events.map(([event]) => event);
        const on = all.filter((event) => value.includes(event)).length;
        return (
          <div key={label} className="web-events__group" role="group" aria-label={label}>
            <Checkbox label={label} checked={on === all.length || (on > 0 && 'mixed')}
              onChange={() => onChange(withEvents(value, all, on < all.length))} />
            <div className="web-events__list">
              {events.map(([event, what]) => (
                <Checkbox key={event} label={what} checked={value.includes(event)} onChange={(next) => onChange(withEvents(value, [event], next))} />
              ))}
            </div>
          </div>
        );
      })}
      {error ? <span id={id} className="sp-field__error" role="alert">{error}</span> : null}
    </fieldset>
  );
}

/** One webhook or channel: what it is, whether it works, and a menu of what can be done with it. */
export function DestinationRow({ name, detail, state, items }: {
  name: string;
  detail: ReactNode;
  state: DestinationState;
  items: readonly MenuItem[];
}) {
  return (
    <li className="web-row web-row--static web-destination">
      <div className="web-row__main">
        <p className="web-destination__name"><span className="web-row__title">{name}</span><Badge tone={state.tone}>{state.label}</Badge></p>
        <p className="web-destination__detail">{detail}</p>
        {state.note ? <p className="web-destination__note">{state.note}</p> : null}
      </div>
      <Menu aria-label={`Actions for ${name}`} placement="bottom-end" items={[...items]}
        trigger={(props) => (
          <Button {...props} size="sm" variant="ghost" className="sp-btn--icon" aria-label={`Actions for ${name}`} icon={<IconMore size={14} />}>
            <span className="sp-visually-hidden">Actions</span>
          </Button>
        )} />
    </li>
  );
}

/** The last 50 events sent, or still to be sent, to one webhook or channel. */
export function DeliveriesDialog({ of, name, active, onClose }: {
  of: { readonly endpointId: string } | { readonly routeId: string };
  name: string;
  /** A paused webhook can't send again. */
  active: boolean;
  onClose: () => void;
}) {
  const { client, workspace } = useWorkspace();
  const { run, pending } = useAction();
  const isWebhook = 'endpointId' in of;
  const deliveries = useQuery(`${integrationsKey(workspace.id)}deliveries:${isWebhook ? of.endpointId : of.routeId}`, () => listDeliveries(client, of));

  async function resend(id: string) {
    await run(() => resendDelivery(client, id), 'It will be sent again within a minute.', 'Couldn’t send it again:');
    void deliveries.reload();
  }

  return (
    <Dialog open size="lg" title={`Deliveries to ${name}`} description="The latest 50, kept for 30 days." onClose={onClose}
      footerStart={<Button size="sm" icon={<IconRefresh size={14} />} pending={deliveries.loading && deliveries.data !== undefined} onClick={() => void deliveries.reload()}>Refresh</Button>}
      footer={<Button onClick={onClose}>Close</Button>}>
      {deliveries.problem ? <ProblemBanner problem={deliveries.problem} title="Couldn’t load the deliveries" onRetry={() => void deliveries.reload()} /> : null}
      {deliveries.data === undefined ? (deliveries.problem ? null : <LoadingRows rows={4} label="Loading deliveries" />)
        : deliveries.data.length === 0 ? <EmptyState compact title="Nothing sent yet">Events show up here from the moment they happen.</EmptyState>
          : (
            <ul className="web-rows">
              {deliveries.data.map((delivery) => {
                const state = describeDelivery(delivery);
                const label = [eventLabel(delivery.kind), delivery.title].filter(Boolean).join(': ');
                return (
                  <li key={delivery.id} className="web-row web-row--static web-destination">
                    <div className="web-row__main">
                      <p className="web-destination__name"><span className="web-row__title">{label}</span><Badge tone={state.tone}>{state.label}</Badge></p>
                      <p className="web-destination__detail">
                        {[
                          formatWhen(delivery.finishedAt ?? delivery.createdAt),
                          delivery.attempts > 1 ? `${delivery.attempts} tries` : null,
                          delivery.state === 'retry' && delivery.nextAttemptAt ? `next try ${formatWhen(delivery.nextAttemptAt)}` : null,
                        ].filter(Boolean).join(' · ')}
                      </p>
                      {state.note ? <p className="web-destination__note">{state.note}</p> : null}
                    </div>
                    {isWebhook && active && delivery.kind !== 'webhook.test' && canResend(delivery) ? (
                      <Button size="sm" disabled={pending} aria-label={`Send “${label}” again`} onClick={() => void resend(delivery.id)}>Send again</Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
    </Dialog>
  );
}
