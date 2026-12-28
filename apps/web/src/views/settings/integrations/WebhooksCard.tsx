import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { normalizeWebhookUrl } from '@studio-pulse/database';
import { Banner, Button, Card, CopyText, Dialog, EmptyState, Field, IconPlus, TextInput } from '@studio-pulse/ui';

import { refreshTable, useProjects, useWorkspace } from '../../../app/workspace';
import { ConfirmDialog, LoadingRows, ProblemBanner, ProjectSelect, useAction, useDraftId } from '../../../components/common';
import { notifyProblem, notifySuccess } from '../../../components/notices';
import { asProblem } from '../../../lib/errors';
import type { Problem } from '../../../lib/errors';
import {
  SUGGESTED_EVENTS, WEBHOOK_URL_RULE,
  createWebhook, deleteWebhook, describeFailure, integrationsKey, listWebhooks, newWebhookSecret, testWebhook, updateWebhook, webhookAuthor, webhookState,
} from '../../../lib/integrations';
import type { Webhook } from '../../../lib/integrations';
import { validateName } from '../../../lib/model';
import { invalidate, useQuery } from '../../../lib/store';
import { DeliveriesDialog, DestinationRow, EventPicker, scopeText } from './parts';

type Open = { readonly what: 'edit' | 'deliveries' | 'secret' | 'delete'; readonly webhook: Webhook } | { readonly what: 'new' };

/** `reachable` is false while the integrations service doesn't answer: a new webhook needs it for its secret. */
export function WebhooksCard({ reachable }: { reachable: boolean }) {
  const { client, workspace, members } = useWorkspace();
  const key = `${integrationsKey(workspace.id)}webhooks`;
  const webhooks = useQuery(key, () => listWebhooks(client, workspace.id));
  const projects = useProjects();
  const { run, pending } = useAction();
  const [open, setOpen] = useState<Open | null>(null);
  /** Shown once: the server can't show it again. */
  const [secret, setSecret] = useState<{ readonly name: string; readonly value: string; readonly replaced: boolean } | null>(null);
  const close = () => setOpen(null);

  // They are compared with who added each webhook, and nothing announces that someone joined or left.
  useEffect(() => refreshTable(workspace.id, 'members'), [workspace.id]);

  /** Whether it worked; the list is read again either way. */
  async function act(work: () => Promise<unknown>, success: string, failure: string): Promise<boolean> {
    const done = await run(async () => {
      await work();
      return true;
    }, success, failure);
    invalidate(key);
    return done ?? false;
  }

  async function test(webhook: Webhook) {
    try {
      const result = await testWebhook(client, webhook.id);
      if (result.delivered === false) {
        notifyProblem({ kind: 'blocked', message: describeFailure(result) }, `The test to ${webhook.name} wasn’t delivered:`);
      } else {
        notifySuccess(result.delivered ? `${webhook.name} answered with ${result.status}.` : `A test is on its way to ${webhook.name}. See Deliveries.`);
      }
    } catch (error) {
      notifyProblem(asProblem(error), 'Couldn’t send a test:');
    }
    invalidate(key);
  }

  async function replaceSecret(webhook: Webhook): Promise<boolean> {
    const value = await run(() => newWebhookSecret(client, webhook.id), undefined, 'Couldn’t make a new signing secret:');
    if (!value) return false;
    setSecret({ name: webhook.name, value, replaced: true });
    return true;
  }

  return (
    <Card title="Webhooks" description="Tell your own server when something happens in this workspace. Every request is signed."
      actions={reachable ? <Button size="sm" icon={<IconPlus size={14} />} onClick={() => setOpen({ what: 'new' })}>Add webhook</Button> : null}>
      {webhooks.problem ? <ProblemBanner problem={webhooks.problem} title="Couldn’t load the webhooks" onRetry={() => void webhooks.reload()} /> : null}
      {webhooks.data === undefined ? (webhooks.problem ? null : <LoadingRows rows={2} label="Loading webhooks" />)
        : webhooks.data.length === 0 ? <EmptyState compact title="No webhooks yet">For automation tools and services that accept signed requests.</EmptyState>
          : (
            <ul className="web-rows">
              {webhooks.data.map((webhook) => (
                <DestinationRow key={webhook.id} name={webhook.name} state={webhookState(webhook)}
                  detail={[new URL(webhook.url).hostname, scopeText(webhook.events, webhook.project_id, projects.data), webhookAuthor(webhook.created_by, members)].filter(Boolean).join(' · ')}
                  items={[
                    { id: 'edit', label: 'Edit', onSelect: () => setOpen({ what: 'edit', webhook }) },
                    { id: 'test', label: 'Send a test', disabled: pending, onSelect: () => void test(webhook) },
                    { id: 'deliveries', label: 'Deliveries', onSelect: () => setOpen({ what: 'deliveries', webhook }) },
                    { id: 'secret', label: 'New signing secret', onSelect: () => setOpen({ what: 'secret', webhook }) },
                    webhook.active
                      ? { id: 'pause', label: 'Pause', onSelect: () => void act(() => updateWebhook(client, webhook.id, { active: false }), `${webhook.name} is paused.`, 'Couldn’t pause it:') }
                      : { id: 'resume', label: 'Resume', onSelect: () => void act(() => updateWebhook(client, webhook.id, { active: true }), `${webhook.name} is on again.`, 'Couldn’t resume it:') },
                    { id: 'delete', label: 'Delete', danger: true, separated: true, onSelect: () => setOpen({ what: 'delete', webhook }) },
                  ]} />
              ))}
            </ul>
          )}

      {open?.what === 'new' || open?.what === 'edit' ? (
        <WebhookDialog webhook={open.what === 'edit' ? open.webhook : null} onClose={close}
          onSaved={(made) => {
            invalidate(key);
            close();
            if (made) setSecret({ ...made, replaced: false });
          }} />
      ) : null}
      {open?.what === 'deliveries' ? (
        <DeliveriesDialog of={{ endpointId: open.webhook.id }} name={open.webhook.name} active={open.webhook.active} onClose={close} />
      ) : null}
      <ConfirmDialog open={open?.what === 'secret'} title="Make a new signing secret?" confirmLabel="Make new secret" onClose={close}
        onConfirm={async () => (open?.what === 'secret' ? replaceSecret(open.webhook) : true)}>
        <p>For the next 24 hours requests are signed with both the old and the new secret, so nothing is refused while you change it on your server.</p>
      </ConfirmDialog>
      <ConfirmDialog open={open?.what === 'delete'} title={open?.what === 'delete' ? `Delete ${open.webhook.name}?` : ''} confirmLabel="Delete" danger onClose={close}
        onConfirm={async () => (open?.what === 'delete'
          ? act(() => deleteWebhook(client, open.webhook.id), `${open.webhook.name} was deleted.`, 'Couldn’t delete it:') : true)}>
        <p>Nothing more is sent to it, and its delivery history goes too.</p>
      </ConfirmDialog>
      {secret ? <SecretDialog {...secret} onClose={() => setSecret(null)} /> : null}
    </Card>
  );
}

function WebhookDialog({ webhook, onSaved, onClose }: {
  webhook: Webhook | null;
  onSaved: (made: { name: string; value: string } | null) => void;
  onClose: () => void;
}) {
  const { client, workspace } = useWorkspace();
  const projects = useProjects();
  const draft = useDraftId();
  const id = useId();
  const [name, setName] = useState(webhook?.name ?? '');
  const [url, setUrl] = useState(webhook?.url ?? '');
  const [projectId, setProjectId] = useState(webhook?.project_id ?? null);
  const [events, setEvents] = useState<readonly string[]>(webhook?.events ?? SUGGESTED_EVENTS);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  // After the dialog has opened, which puts the focus on its close button.
  useEffect(() => document.getElementById(`${id}-name`)?.focus(), [id]);

  const address = normalizeWebhookUrl(url);
  const nameError = touched ? validateName(name, 'The name', 80) : null;
  const urlError = touched && !address ? WEBHOOK_URL_RULE : null;
  const eventsError = touched && events.length === 0 ? 'Choose at least one event.' : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setTouched(true);
    const nameWrong = validateName(name, 'The name', 80) !== null;
    if (nameWrong) return document.getElementById(`${id}-name`)?.focus();
    if (!address) return document.getElementById(`${id}-url`)?.focus();
    if (events.length === 0) return;
    setPending(true);
    setProblem(null);
    const fields = { name: name.trim(), url: address, events: [...events], project_id: projectId };
    try {
      if (webhook) {
        await updateWebhook(client, webhook.id, fields);
        notifySuccess('Webhook saved.');
        onSaved(null);
      } else {
        const value = await createWebhook(client, workspace.id, draft.id(), fields);
        draft.done();
        onSaved({ name: fields.name, value });
      }
    } catch (error) {
      const caught = asProblem(error);
      // An earlier try got through, and only its answer was lost.
      setProblem(caught.kind === 'duplicate' && !webhook
        ? { ...caught, message: 'This webhook was already added, but its signing secret didn’t arrive. Close this, then choose New signing secret in its menu.' }
        : caught);
      invalidate(`${integrationsKey(workspace.id)}webhooks`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open size="lg" title={webhook ? `Edit ${webhook.name}` : 'Add a webhook'} onClose={onClose} dismissible={!pending}
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>Cancel</Button>
          <Button type="submit" form={id} variant="primary" pending={pending}>{webhook ? 'Save' : 'Add webhook'}</Button>
        </>
      }>
      <form id={id} className="web-form" noValidate onSubmit={(event) => void save(event)}>
        {problem ? <Banner tone="danger">{problem.message}</Banner> : null}
        <div className="web-form__grid">
          <Field label="Name" htmlFor={`${id}-name`} error={nameError} errorId={`${id}-name-error`}>
            <TextInput id={`${id}-name`} autoComplete="off" value={name} readOnly={pending} invalid={Boolean(nameError)}
              aria-describedby={nameError ? `${id}-name-error` : undefined} onChange={(event) => setName(event.currentTarget.value)} />
          </Field>
          <Field label="Project" htmlFor={`${id}-project`}>
            <ProjectSelect id={`${id}-project`} projects={projects.data ?? []} value={projectId} noneLabel="Every project" onChange={setProjectId} disabled={pending} />
          </Field>
        </div>
        <Field label="Address" htmlFor={`${id}-url`} error={urlError} errorId={`${id}-url-error`} hint="It gets a POST request for each event, and should answer within 10 seconds.">
          <TextInput id={`${id}-url`} type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://example.com/studio-pulse"
            value={url} readOnly={pending} invalid={Boolean(urlError)} aria-describedby={urlError ? `${id}-url-error` : undefined}
            onChange={(event) => setUrl(event.currentTarget.value)} />
        </Field>
        <EventPicker value={events} onChange={setEvents} error={eventsError} />
      </form>
    </Dialog>
  );
}

function SecretDialog({ name, value, replaced, onClose }: { name: string; value: string; replaced: boolean; onClose: () => void }) {
  return (
    // Closed only on purpose: it can't be opened again.
    <Dialog open title={`Signing secret for ${name}`} onClose={onClose} dismissible={false}
      footer={<Button variant="primary" onClick={onClose}>I’ve saved it</Button>}>
      <div className="web-form">
        <p>Copy this to your server now. <strong>It isn’t shown again.</strong></p>
        <CopyText value={value} label="signing secret" />
        <p className="sp-muted">
          Your server uses it to check that a request really comes from Studio Pulse. Requests follow the Standard Webhooks format, which has ready-made libraries.
          {replaced ? ' The old secret works for another 24 hours.' : null}
        </p>
      </div>
    </Dialog>
  );
}
