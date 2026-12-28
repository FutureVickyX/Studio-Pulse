import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Banner, Button, Card, Checkbox, Dialog, EmptyState, Field, IconPlus, PanelRow, TextInput } from '@studio-pulse/ui';

import { useProjects, useWorkspace } from '../../../app/workspace';
import { ConfirmDialog, LoadingRows, ProblemBanner, ProjectSelect, useAction, useDraftId } from '../../../components/common';
import { asProblem } from '../../../lib/errors';
import type { Problem } from '../../../lib/errors';
import {
  NOTICE_KINDS, SUGGESTED_EVENTS,
  createSlackRoute, deleteSlackRoute, findChannel, integrationsKey, listSlackChannels, listSlackRoutes,
  readSlackLink, routeState, saveSlackKinds, testSlackRoute, unlinkSlack, updateSlackRoute,
} from '../../../lib/integrations';
import type { SlackRoute } from '../../../lib/integrations';
import { invalidate, setQueryData, useQuery } from '../../../lib/store';
import { SaveActions } from '../parts';
import { DeliveriesDialog, DestinationRow, EventPicker, scopeText, useConnect } from './parts';

type Open = { readonly what: 'edit' | 'deliveries' | 'remove'; readonly route: SlackRoute } | { readonly what: 'new' };

/** `connected` is false while Slack has to be connected again: channels can't be read or tested then. */
export function SlackChannelsCard({ connected }: { connected: boolean }) {
  const { client, workspace } = useWorkspace();
  const key = `${integrationsKey(workspace.id)}routes`;
  const routes = useQuery(key, () => listSlackRoutes(client, workspace.id));
  const projects = useProjects();
  const { run, pending } = useAction();
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);

  async function act(work: () => Promise<unknown>, success: string, failure: string): Promise<boolean> {
    const done = await run(async () => {
      await work();
      return true;
    }, success, failure);
    invalidate(key);
    return done ?? false;
  }

  return (
    <Card title="Slack channels" description="Updates about projects, tasks, milestones and deliverables, posted in the channels you choose."
      actions={connected ? <Button size="sm" icon={<IconPlus size={14} />} onClick={() => setOpen({ what: 'new' })}>Add channel</Button> : null}>
      {routes.problem ? <ProblemBanner problem={routes.problem} title="Couldn’t load the channels" onRetry={() => void routes.reload()} /> : null}
      {routes.data === undefined ? (routes.problem ? null : <LoadingRows rows={2} label="Loading channels" />)
        : routes.data.length === 0 ? <EmptyState compact title="No channels yet">Nothing is posted in Slack until you add one.</EmptyState>
          : (
            <ul className="web-rows">
              {routes.data.map((route) => {
                const name = `#${route.channel_name}`;
                return (
                  <DestinationRow key={route.id} name={name} state={routeState(route)} detail={scopeText(route.events, route.project_id, projects.data)}
                    items={[
                      ...(connected ? [
                        { id: 'edit', label: 'Edit', onSelect: () => setOpen({ what: 'edit', route }) },
                        { id: 'test', label: 'Send a test', disabled: pending, onSelect: () => void act(() => testSlackRoute(client, route.id), `A test was posted in ${name}.`, 'Couldn’t post a test:') },
                      ] : []),
                      { id: 'deliveries', label: 'Deliveries', onSelect: () => setOpen({ what: 'deliveries', route }) },
                      route.active
                        ? { id: 'pause', label: 'Pause', onSelect: () => void act(() => updateSlackRoute(client, route.id, { active: false }), `${name} is paused.`, 'Couldn’t pause it:') }
                        : { id: 'resume', label: 'Resume', onSelect: () => void act(() => updateSlackRoute(client, route.id, { active: true }), `${name} is on again.`, 'Couldn’t resume it:') },
                      { id: 'remove', label: 'Remove', danger: true, separated: true, onSelect: () => setOpen({ what: 'remove', route }) },
                    ]} />
                );
              })}
            </ul>
          )}

      {open?.what === 'new' || open?.what === 'edit' ? (
        <ChannelDialog route={open.what === 'edit' ? open.route : null} onClose={close}
          save={async (work, success) => (await act(work, success, 'Couldn’t save the channel:')) && close()} pending={pending} />
      ) : null}
      {open?.what === 'deliveries' ? (
        <DeliveriesDialog of={{ routeId: open.route.id }} name={`#${open.route.channel_name}`} active={open.route.active} onClose={close} />
      ) : null}
      <ConfirmDialog open={open?.what === 'remove'} title={open?.what === 'remove' ? `Stop posting in #${open.route.channel_name}?` : ''} confirmLabel="Remove" danger onClose={close}
        onConfirm={async () => (open?.what === 'remove'
          ? act(() => deleteSlackRoute(client, open.route.id), `Nothing more is posted in #${open.route.channel_name}.`, 'Couldn’t remove it:') : true)}>
        <p>The channel and its messages stay in Slack.</p>
      </ConfirmDialog>
    </Card>
  );
}

function ChannelDialog({ route, save, pending, onClose }: {
  route: SlackRoute | null;
  save: (work: () => Promise<void>, success: string) => Promise<unknown>;
  pending: boolean;
  onClose: () => void;
}) {
  const { client, user, workspace } = useWorkspace();
  const projects = useProjects();
  const draft = useDraftId();
  const id = useId();
  const list = useQuery(`${integrationsKey(workspace.id)}channels`, () => listSlackChannels(client, workspace.id));
  const [typed, setTyped] = useState(route ? `#${route.channel_name}` : '');
  const [projectId, setProjectId] = useState(route?.project_id ?? null);
  const [events, setEvents] = useState<readonly string[]>(route?.events ?? SUGGESTED_EVENTS);
  const [touched, setTouched] = useState(false);

  // After the dialog has opened, which puts the focus on its close button.
  useEffect(() => document.getElementById(`${id}-channel`)?.focus(), [id]);

  // The saved channel stays valid when it can't be listed any more, for changing its events.
  const kept = route && typed.trim() === `#${route.channel_name}` ? { id: route.channel_id, name: route.channel_name } : undefined;
  const channel = findChannel(list.data?.channels ?? [], typed) ?? kept;
  const channelError = touched && !channel ? 'Choose a public channel from the list.' : null;
  const eventsError = touched && events.length === 0 ? 'Choose at least one event.' : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!channel) return document.getElementById(`${id}-channel`)?.focus();
    if (events.length === 0) return;
    const fields = { channel_id: channel.id, channel_name: channel.name, events: [...events], project_id: projectId };
    void save(
      () => (route ? updateSlackRoute(client, route.id, fields) : createSlackRoute(client, workspace.id, user.id, draft.id(), fields)),
      route ? 'Channel saved.' : `Updates will be posted in #${channel.name}.`,
    );
  }

  return (
    <Dialog open size="lg" title={route ? `Edit #${route.channel_name}` : 'Add a channel'} onClose={onClose} dismissible={!pending}
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>Cancel</Button>
          <Button type="submit" form={id} variant="primary" pending={pending} disabled={!list.data && !kept}>{route ? 'Save' : 'Add channel'}</Button>
        </>
      }>
      <form id={id} className="web-form" noValidate onSubmit={submit}>
        {list.problem ? <ProblemBanner problem={list.problem} title="Couldn’t load your Slack channels" onRetry={() => void list.reload()} /> : null}
        <div className="web-form__grid">
          <Field label="Channel" htmlFor={`${id}-channel`} error={channelError} errorId={`${id}-channel-error`}
            hint={list.data ? `${list.data.channels.length.toLocaleString()} public channels${list.data.more ? ' listed. Your Slack has more than can be shown.' : ''}` : 'Loading your public channels…'}>
            <TextInput id={`${id}-channel`} list={`${id}-channels`} autoComplete="off" spellCheck={false} placeholder="#design" value={typed} readOnly={pending}
              invalid={Boolean(channelError)} aria-describedby={channelError ? `${id}-channel-error` : undefined} onChange={(event) => setTyped(event.currentTarget.value)} />
            <datalist id={`${id}-channels`}>{list.data?.channels.map((one) => <option key={one.id} value={`#${one.name}`} />)}</datalist>
          </Field>
          <Field label="Project" htmlFor={`${id}-project`}>
            <ProjectSelect id={`${id}-project`} projects={projects.data ?? []} value={projectId} noneLabel="Every project" onChange={setProjectId} disabled={pending} />
          </Field>
        </div>
        <EventPicker value={events} onChange={setEvents} error={eventsError} />
        <Banner tone="info" compact>Anyone in your Slack workspace can read a public channel. Messages name people, projects and tasks, never notes, comments or tracked time.</Banner>
      </form>
    </Dialog>
  );
}

/** The member's own reminders as direct messages. Nobody else can turn these on for them. */
export function SlackMessagesCard() {
  const { client, user, workspace } = useWorkspace();
  const key = `${integrationsKey(workspace.id)}link`;
  const link = useQuery(key, () => readSlackLink(client, workspace.id, user.id));
  const { connect, pending: connecting } = useConnect();
  const { run } = useAction();
  const id = useId();
  const [draft, setDraft] = useState<readonly string[] | null>(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [unlinking, setUnlinking] = useState(false);
  const saved = link.data?.kinds ?? [];
  const kinds = draft ?? saved;
  const changed = draft !== null && [...draft].sort().join() !== [...saved].sort().join();

  // Someone who unlinks and links again starts from the saved choice.
  useEffect(() => { if (link.data === null) setDraft(null); }, [link.data]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblem(null);
    try {
      await saveSlackKinds(client, workspace.id, user.id, [...kinds]);
      setQueryData<{ kinds: string[] } | null>(key, () => ({ kinds: [...kinds] }));
      setDraft(null);
    } catch (error) {
      setProblem(asProblem(error));
      invalidate(key);
    } finally {
      setPending(false);
    }
  }

  return (
    <Card title="Your Slack messages" description="Your own Studio Pulse notifications, sent to you as direct messages. They follow the times, quiet hours and rules in Automation settings.">
      {link.problem ? <ProblemBanner problem={link.problem} title="Couldn’t load your Slack messages" onRetry={() => void link.reload()} /> : null}
      {link.data === undefined ? (link.problem ? null : <LoadingRows rows={2} label="Loading your Slack messages" />) : link.data === null ? (
        <PanelRow title="Your Slack account isn’t linked" note="Sign in with Slack once, so your messages can only go to you.">
          <Button size="sm" pending={connecting} onClick={() => void connect('slack_link')}>Link your Slack account</Button>
        </PanelRow>
      ) : (
        <form id={id} className="web-form" onSubmit={(event) => void save(event)}>
          {problem ? <Banner tone="danger">{problem.message}</Banner> : null}
          <div className="web-checks" role="group" aria-label="Send me">
            {NOTICE_KINDS.map(([kind, label]) => (
              <Checkbox key={kind} label={label} checked={kinds.includes(kind)}
                onChange={(on) => setDraft(NOTICE_KINDS.map(([one]) => one).filter((one) => (one === kind ? on : kinds.includes(one))))} />
            ))}
          </div>
          {changed ? <SaveActions form={id} pending={pending} onCancel={() => setDraft(null)} /> : (
            <div><Button size="sm" variant="ghost" onClick={() => setUnlinking(true)}>Unlink your Slack account</Button></div>
          )}
        </form>
      )}
      <ConfirmDialog open={unlinking} title="Unlink your Slack account?" confirmLabel="Unlink" onClose={() => setUnlinking(false)}
        onConfirm={async () => {
          const done = await run(async () => {
            await unlinkSlack(client, workspace.id, user.id);
            return true;
          }, 'Your Slack account is unlinked.', 'Couldn’t unlink it:');
          invalidate(key);
          return done ?? false;
        }}>
        <p>You stop getting direct messages. Your notifications in Studio Pulse stay as they are.</p>
      </ConfirmDialog>
    </Card>
  );
}
