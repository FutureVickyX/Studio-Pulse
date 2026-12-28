/**
 * A project's resource links: Figma, Framer, Google Drive, GitHub, references and other web
 * links. Only http(s) addresses without credentials are accepted (here and by the database). The
 * "preview" is the host name and kind: nothing is embedded or uploaded, and links open in a new tab
 * without a referrer. For a Figma file, someone who connected their own Figma account can ask for
 * its name, type and last edit, which the `integrations` function reads and everyone here then sees.
 */

import { useState } from 'react';
import type { FormEvent } from 'react';
import { Badge, Button, Card, Dialog, EmptyState, Field, IconButton, IconPencil, IconPlus, IconRefresh, IconTrash, Select, TextArea, TextInput } from '@studio-pulse/ui';

import { validateName } from '../../lib/model';
import type { Project } from '../../lib/model';
import * as ops from '../../lib/projectOps';
import { RESOURCE_KINDS, RESOURCE_KIND_LABEL, canEditResource, detectResourceKind, normalizeUrl, urlHost } from '../../lib/projectModel';
import type { Resource, ResourceKind } from '../../lib/projectModel';
import { formatRelative } from '../../lib/format';
import { describeFigmaFile, integrationsKey, listConnections, listFigmaFiles, readFigmaDetails } from '../../lib/integrations';
import { invalidate, useQuery } from '../../lib/store';
import { ConfirmDialog, LoadingRows, ProblemBanner, useAction, useDraftId } from '../../components/common';
import { notifyProblem } from '../../components/notices';
import { useRefresh, useWorkspace } from '../../app/workspace';
import { useResources } from '../../app/projectData';
import { ARCHIVED_HINT, ExternalLink, useProjectAccess } from './common';

type KindFilter = ResourceKind | 'all';

export function ResourcesTab({ project }: { project: Project }) {
  const { client, user, workspace, memberName } = useWorkspace();
  const refresh = useRefresh();
  const resources = useResources(project.id);
  const access = useProjectAccess(project);
  const action = useAction();
  const [filter, setFilter] = useState<KindFilter>('all');
  const [editing, setEditing] = useState<Resource | 'new' | null>(null);
  const [removing, setRemoving] = useState<Resource | null>(null);

  const rows = resources.data ?? [];
  // Extras: when these can't be read, the links work as before.
  const figmaKey = `${integrationsKey(workspace.id)}figma:${project.id}`;
  const hasFigma = rows.some((r) => r.kind === 'figma');
  const files = useQuery(hasFigma ? figmaKey : null, () => listFigmaFiles(client, project.id));
  const connections = useQuery(hasFigma ? `${integrationsKey(workspace.id)}connections` : null, () => listConnections(client, workspace.id));
  const figmaConnected = connections.data?.some((c) => c.provider === 'figma' && c.status === 'active') ?? false;
  const kinds = RESOURCE_KINDS.filter((kind) => rows.some((r) => r.kind === kind));
  const shown = filter === 'all' ? rows : rows.filter((r) => r.kind === filter);

  async function readDetails(resource: Resource) {
    await action.run(() => readFigmaDetails(client, resource.id), 'Details updated from Figma.', 'Couldn’t read this file’s details:');
    invalidate(figmaKey);
  }

  async function remove(): Promise<boolean> {
    if (!removing) return false;
    const done = await action.run(() => ops.deleteResource(client, removing.id), 'Link removed.', 'Couldn’t remove the link:');
    refresh('project_resources');
    return done !== undefined;
  }

  return (
    <div className="web-stack">
      {resources.problem ? <ProblemBanner problem={resources.problem} onRetry={() => void resources.reload()} title="Couldn’t load the links" /> : null}
      <Card
        title="Resources"
        description="Links to the project’s files and references. Nothing is uploaded from them."
        actions={
          <>
            {kinds.length > 1 ? (
              <Select
                aria-label="Which links"
                selectSize="sm"
                value={filter}
                onChange={setFilter}
                options={[{ value: 'all', label: 'All kinds' }, ...kinds.map((k) => ({ value: k, label: RESOURCE_KIND_LABEL[k] }))]}
              />
            ) : null}
            {!access.archived ? (
              <Button size="sm" icon={<IconPlus size={14} />} onClick={() => setEditing('new')}>
                Add link
              </Button>
            ) : null}
          </>
        }
      >
        {resources.data === undefined && !resources.problem ? (
          <LoadingRows rows={3} label="Loading links" />
        ) : rows.length === 0 ? (
          <EmptyState compact title="No links yet">
            {access.archived ? ARCHIVED_HINT : 'Add the Figma file, Framer site, Drive folder, repository or references the team works from.'}
          </EmptyState>
        ) : (
          <ul className="web-rows">
            {shown.map((resource) => {
              const editable = !access.archived && canEditResource(resource, access.editor, user.id);
              const file = files.data?.find((one) => one.resource_id === resource.id);
              return (
                <li key={resource.id} className="web-row web-row--static web-resource">
                  <span className="web-row__main">
                    <span className="web-resource__head">
                      <Badge tone="subtle">{RESOURCE_KIND_LABEL[resource.kind]}</Badge>
                      <ExternalLink url={resource.url} className="web-resource__title">
                        {resource.title}
                      </ExternalLink>
                    </span>
                    <span className="web-row__sub">
                      {[urlHost(resource.url), resource.created_by ? `Added by ${memberName(resource.created_by)}` : null, formatRelative(resource.created_at)]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {file ? <span className="web-resource__text">{describeFigmaFile(file, formatRelative)}</span> : null}
                    {resource.description ? <span className="web-resource__text">{resource.description}</span> : null}
                  </span>
                  {editable ? (
                    <span className="web-row__aside">
                      {resource.kind === 'figma' && figmaConnected ? (
                        <IconButton label={`Read the details of “${resource.title}” from Figma`} icon={<IconRefresh size={14} />} disabled={action.pending}
                          onClick={() => void readDetails(resource)} />
                      ) : null}
                      <IconButton label={`Edit “${resource.title}”`} icon={<IconPencil size={14} />} onClick={() => setEditing(resource)} />
                      <IconButton label={`Remove “${resource.title}”`} icon={<IconTrash size={14} />} onClick={() => setRemoving(resource)} />
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {editing ? <ResourceDialog project={project} resource={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} /> : null}
      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove “${removing.title}”?` : 'Remove link?'}
        confirmLabel="Remove link"
        danger
        onClose={() => setRemoving(null)}
        onConfirm={remove}
      >
        <p className="web-dialog-text">Only the link is removed from this project; the file it points to is not touched.</p>
      </ConfirmDialog>
    </div>
  );
}

function ResourceDialog({ project, resource, onClose }: { project: Project; resource?: Resource; onClose: () => void }) {
  const { client, workspace, user } = useWorkspace();
  const refresh = useRefresh();
  const action = useAction();
  const draftId = useDraftId();
  const [url, setUrl] = useState(resource?.url ?? '');
  const [title, setTitle] = useState(resource?.title ?? '');
  const [kind, setKind] = useState<ResourceKind>(resource?.kind ?? 'other');
  // Until the kind is picked by hand it follows the address (figma.com → Figma).
  const [kindChosen, setKindChosen] = useState(resource !== undefined);
  const [description, setDescription] = useState(resource?.description ?? '');
  const [touched, setTouched] = useState(false);

  const check = normalizeUrl(url);
  const urlError = touched && !check.ok ? check.message : null;
  const titleError = touched && title.trim() !== '' ? validateName(title, 'The title', 200) : null;
  const descriptionError = description.length > 2000 ? 'The description can be at most 2,000 characters.' : null;

  function changeUrl(next: string) {
    setUrl(next);
    if (!kindChosen) {
      const normalized = normalizeUrl(next);
      setKind(normalized.ok ? detectResourceKind(normalized.url) : 'other');
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!check.ok || descriptionError) return;
    // An empty title becomes the host name.
    const finalTitle = title.trim() || urlHost(check.url) || check.url.slice(0, 200);
    if (validateName(finalTitle, 'The title', 200)) return;
    const fields = { url: check.url, title: finalTitle, kind, description };
    if (!resource) {
      const created = await action.run(
        () => ops.createResource(client, { workspace_id: workspace.id, project_id: project.id, ...fields }, user.id, draftId.id()),
        'Link added.',
        'Couldn’t add the link:',
      );
      refresh('project_resources');
      if (!created) return;
      draftId.done();
      onClose();
      return;
    }
    const patch = Object.fromEntries(Object.entries(fields).filter(([key, value]) => resource[key as keyof typeof fields] !== value)) as ops.ResourcePatch;
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    const result = await action.run(() => ops.updateResource(client, resource.id, resource.version, patch), undefined, 'Couldn’t save the link:');
    refresh('project_resources');
    if (!result) return;
    if (result.status === 'conflict') {
      notifyProblem({ kind: 'conflict', message: 'Someone changed this link meanwhile. Close this and try again on their version.' });
      return;
    }
    onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={resource ? 'Edit link' : 'Add link'}
      size="md"
      dismissible={!action.pending}
      footer={
        <>
          <Button onClick={onClose} disabled={action.pending}>
            Cancel
          </Button>
          <Button variant="primary" pending={action.pending} onClick={(e) => void submit(e)}>
            {resource ? 'Save' : 'Add link'}
          </Button>
        </>
      }
    >
      <form className="web-form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Address" htmlFor="resource-url" error={urlError} hint="A web link (http or https). Sign-in details in the address aren’t accepted.">
          <TextInput
            id="resource-url"
            type="url"
            inputMode="url"
            autoFocus
            placeholder="https://www.figma.com/design/…"
            value={url}
            invalid={Boolean(urlError)}
            onChange={(e) => changeUrl(e.currentTarget.value)}
          />
        </Field>
        <div className="web-form__grid">
          <Field label="Title" htmlFor="resource-title" error={titleError} hint="Optional: the site’s name is used otherwise.">
            <TextInput id="resource-title" value={title} invalid={Boolean(titleError)} onChange={(e) => setTitle(e.currentTarget.value)} />
          </Field>
          <Field label="Kind" htmlFor="resource-kind">
            <Select
              id="resource-kind"
              value={kind}
              options={RESOURCE_KINDS.map((k) => ({ value: k, label: RESOURCE_KIND_LABEL[k] }))}
              onChange={(next) => {
                setKind(next);
                setKindChosen(true);
              }}
            />
          </Field>
        </div>
        <Field label="Description" htmlFor="resource-description" error={descriptionError} hint="Optional.">
          <TextArea id="resource-description" rows={2} value={description} onChange={(e) => setDescription(e.currentTarget.value)} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
