/**
 * Client reports: optional, read-only summaries of a project for its client.
 *
 * 1. Compose: a title, an optional message, and the milestones, deliverables and shared notes to
 *    include. Internal notes, private notes, comments, checklists, people, tracked time and
 *    applications are never included (the database builds the snapshot and has no way to add them).
 * 2. Preview: the database builds exactly what publishing would store.
 * 3. Approve and publish: the database rebuilds it and refuses (40001) if anything changed since
 *    the preview, so what is published is what the approver saw. A published report never changes.
 *    Each approved preview carries its own report id, so publishing it again after a lost
 *    response returns the report already stored rather than a second one; so does a preview that
 *    comes back identical after one (`previewReportId`). The form is locked while publishing.
 * 4. Export (JSON, Markdown, print to PDF) inside the workspace, and optionally share: a link that
 *    expires (7 to 90 days), can be revoked, and shows that one snapshot and nothing else.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Json } from '@studio-pulse/database';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  IconCopy,
  IconDownload,
  IconFile,
  IconPlus,
  Select,
  TextInput,
} from '@studio-pulse/ui';

import { newId } from '../../lib/api';
import { asProblem } from '../../lib/errors';
import { noteTitle } from '../../lib/model';
import type { Note, Project } from '../../lib/model';
import * as ops from '../../lib/projectOps';
import {
  DELIVERABLE_STATUS_LABEL,
  LINK_EXPIRY_DAYS,
  MILESTONE_STATUS_LABEL,
  REPORT_LIMITS,
  arrivedPreview,
  compareDeliverables,
  compareMilestones,
  linkExpiry,
  linkState,
  listedDraft,
  parseReportSnapshot,
  pickReport,
  previewReportId,
  publishFailure,
  reportFileName,
  reportOptions,
  reportTimeZone,
  reportToMarkdown,
  shareUrl,
  validateReportDraft,
} from '../../lib/projectModel';
import type { LinkExpiryDays, ReportDraft, ReportLink, ReportSnapshot, ReportSummary, UnconfirmedPublish } from '../../lib/projectModel';
import { downloadFile } from '../../lib/download';
import type { QueryResult } from '../../lib/store';
import { TIME_ZONE, formatLongDate, formatLongDay, formatRelative, formatWhen } from '../../lib/format';
import { ConfirmDialog, LoadingRows, ProblemBanner, useAction } from '../../components/common';
import { notifyProblem, notifySuccess } from '../../components/notices';
import { useNotes, useRefresh, useWorkspace } from '../../app/workspace';
import { useDeliverablePlan, useMilestonePlan, useReportLinks, useReportSnapshot, useReports } from '../../app/projectData';
import { ReportDocument } from './ReportDocument';
import { printReport } from './print';
import { useProjectAccess } from './common';

export function ReportsTab({ project }: { project: Project }) {
  const { memberName } = useWorkspace();
  const reports = useReports(project.id);
  const access = useProjectAccess(project);
  const [composing, setComposing] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rows = reports.data ?? [];
  const { report: selected, waiting, pin } = pickReport(rows, selectedId, reports.loading);
  // The newest, shown while none is picked, stays shown when a teammate publishes another.
  useEffect(() => {
    if (pin !== null) setSelectedId(pin);
  }, [pin]);

  return (
    <div className="web-stack">
      {reports.problem ? <ProblemBanner problem={reports.problem} onRetry={() => void reports.reload()} title="Couldn’t load the reports" /> : null}
      <Card
        title="Client reports"
        description="Read-only summaries for the client, with only what you choose. Internal notes, comments, checklists, people and tracked time are never included."
        actions={
          access.editor && !composing ? (
            <Button size="sm" icon={<IconPlus size={14} />} onClick={() => setComposing(true)}>
              New report
            </Button>
          ) : undefined
        }
      >
        {reports.data === undefined ? (
          reports.problem ? null : <LoadingRows rows={2} label="Loading reports" />
        ) : rows.length === 0 ? (
          <EmptyState compact icon={<IconFile size={18} />} title="No client reports yet">
            {access.editor
              ? 'Compose a report, check the preview, then publish it. You can export it or share a read-only link that expires.'
              : 'The project lead or an owner or admin publishes client reports.'}
          </EmptyState>
        ) : (
          <ul className="web-rows">
            {rows.map((report) => (
              <li key={report.id}>
                <button
                  type="button"
                  className="web-row"
                  aria-current={!composing && selected?.id === report.id ? 'true' : undefined}
                  onClick={() => {
                    setComposing(false);
                    setSelectedId(report.id);
                  }}
                >
                  <span className="web-row__main">
                    <span className="web-row__title">{report.title}</span>
                    <span className="web-row__sub">{`Published ${formatLongDate(report.created_at)}${report.created_by ? ` by ${memberName(report.created_by)}` : ''}`}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {composing ? (
        <ReportComposer
          project={project}
          onCancel={() => setComposing(false)}
          onPublished={(id) => {
            setComposing(false);
            setSelectedId(id);
          }}
        />
      ) : selected ? (
        <PublishedReport key={selected.id} report={selected} editor={access.editor} />
      ) : waiting ? (
        <Card>
          <LoadingRows rows={4} label="Loading the report" />
        </Card>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Compose, preview, approve and publish
// ---------------------------------------------------------------------------------------------

interface Preview {
  /** As the preview was built (its time zone may have fallen back to UTC): publishing sends the same. */
  readonly options: Record<string, unknown>;
  /** Exactly what the database returned: sent back on publish to prove it is unchanged. */
  readonly snapshot: Json;
  readonly report: ReportSnapshot;
  /** Chosen with the preview: every attempt to publish it sends the same id (idempotent). */
  readonly reportId: string;
}

/**
 * Reloads the queries that failed, or every one. Without a retry a plan or notes list that failed
 * to load would keep Preview disabled for good.
 */
export function reloadQueries(queries: readonly Pick<QueryResult<unknown>, 'problem' | 'reload'>[], onlyFailed: boolean): void {
  for (const query of queries) if (!onlyFailed || query.problem) void query.reload();
}

/** Shared notes of the project the report may include (the database accepts no others). */
function shareableNotes(notes: readonly Note[], projectId: string): Note[] {
  return notes
    .filter((n) => n.project_id === projectId && n.visibility === 'workspace' && n.archived_at === null)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
}

function ReportComposer({ project, onCancel, onPublished }: { project: Project; onCancel: () => void; onPublished: (reportId: string) => void }) {
  const { client } = useWorkspace();
  const refresh = useRefresh();
  const milestones = useMilestonePlan(project.id);
  const deliverables = useDeliverablePlan(project.id);
  const notes = useNotes();
  const action = useAction();

  const activeMilestones = useMemo(
    () => (milestones.data?.milestones ?? []).filter((m) => m.archived_at === null).sort(compareMilestones),
    [milestones.data],
  );
  const activeDeliverables = useMemo(
    () => (deliverables.data?.deliverables ?? []).filter((d) => d.archived_at === null).sort(compareDeliverables),
    [deliverables.data],
  );
  const noteRows = useMemo(() => shareableNotes(notes.data ?? [], project.id), [notes.data, project.id]);

  const [draft, setDraftState] = useState<ReportDraft>({
    title: `${project.name}: progress update`.slice(0, REPORT_LIMITS.title),
    message: '',
    milestoneIds: [],
    deliverableIds: [],
    noteIds: [],
    includeDescriptions: false,
  });
  // Start with every active milestone and deliverable selected, once they are loaded.
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (seeded || milestones.data === undefined || deliverables.data === undefined) return;
    setDraftState((d) => ({ ...d, milestoneIds: activeMilestones.map((m) => m.id), deliverableIds: activeDeliverables.map((x) => x.id) }));
    setSeeded(true);
  }, [seeded, milestones.data, deliverables.data, activeMilestones, activeDeliverables]);

  // What is selected and still listed: counted, checked and sent (see `listedDraft`).
  const listed = useMemo(
    () =>
      listedDraft(draft, {
        milestoneIds: activeMilestones.map((m) => m.id),
        deliverableIds: activeDeliverables.map((x) => x.id),
        noteIds: noteRows.map((n) => n.id),
      }),
    [draft, activeMilestones, activeDeliverables, noteRows],
  );

  const [preview, setPreview] = useState<Preview | null>(null);
  const [approved, setApproved] = useState(false);
  const [touched, setTouched] = useState(false);
  // The browser's zone, until the database says it doesn't know it: then UTC for this composer.
  const [zoneRefused, setZoneRefused] = useState(false);
  // Until its outcome is known, nothing may change the draft or build another preview.
  const [publishing, setPublishing] = useState(false);
  // A publish whose response was lost: an identical preview reuses its report id.
  const unconfirmed = useRef<UnconfirmedPublish | null>(null);
  // Bumped by every edit: a preview requested before the latest edit is out of date when it arrives.
  const edits = useRef(0);
  const error = validateReportDraft(listed);

  // Any change after a preview withdraws it: only a previewed report can be approved.
  function setDraft(update: (current: ReportDraft) => ReportDraft) {
    edits.current += 1;
    setDraftState(update);
    setPreview(null);
    setApproved(false);
  }

  /** Reads the plan and notes again: the ones that failed (Retry), or all (after a refused selection). */
  function reloadChoices(onlyFailed: boolean) {
    reloadQueries([milestones, deliverables, notes], onlyFailed);
  }

  function toggle(field: 'milestoneIds' | 'deliverableIds' | 'noteIds', id: string, on: boolean) {
    setDraft((d) => {
      // Kept in the order of the lists on screen. (The report orders milestones by the plan and
      // deliverables by date; notes follow this order.)
      const order = field === 'milestoneIds' ? activeMilestones.map((m) => m.id) : field === 'deliverableIds' ? activeDeliverables.map((x) => x.id) : noteRows.map((n) => n.id);
      const chosen = new Set(d[field]);
      if (on) chosen.add(id);
      else chosen.delete(id);
      return { ...d, [field]: order.filter((x) => chosen.has(x)) };
    });
  }

  async function makePreview(event?: FormEvent) {
    event?.preventDefault();
    setTouched(true);
    if (error) return;
    const edit = edits.current;
    const options = reportOptions(listed, zoneRefused ? 'UTC' : TIME_ZONE);
    const result = await action.run(
      () =>
        ops.previewReportInZone(client, project.id, options).catch((caught: unknown) => {
          // A refused selection (archived, unshared): read the lists again so the next preview can succeed.
          if (asProblem(caught).kind === 'invalid') reloadChoices(false);
          throw caught;
        }),
      undefined,
      'Couldn’t build the preview:',
    );
    if (result === undefined) return;
    if (result.options.timeZone !== options.timeZone) setZoneRefused(true);
    // Edited while it was being built: it shows a selection that is no longer the draft.
    const arrived = arrivedPreview(edit, edits.current, result.snapshot);
    if (arrived.status === 'stale') return;
    if (arrived.status === 'unreadable') {
      notifyProblem({ kind: 'unknown', message: 'The preview came back in a format this page doesn’t know. Reload and try again.' });
      return;
    }
    // A new id with every preview (retrying this one returns its report, a new one is another
    // report), unless it is the one a lost publish response may have stored.
    const reportId = previewReportId(unconfirmed.current, result.options, result.snapshot, newId);
    setPreview({ options: result.options, snapshot: result.snapshot, report: arrived.report, reportId });
    setApproved(false);
  }

  async function publish() {
    if (!preview || !approved) return;
    setPublishing(true);
    try {
      const id = await ops.publishReport(client, project.id, preview.options, preview.snapshot, preview.reportId);
      unconfirmed.current = null;
      notifySuccess('Report published.');
      refresh('project_reports');
      onPublished(id);
    } catch (caught) {
      const failure = publishFailure(asProblem(caught));
      if (failure.maybeStored) unconfirmed.current = { reportId: preview.reportId, options: preview.options, snapshot: preview.snapshot };
      if (failure.withdraw) {
        // Refused, so nothing is stored under its id (the database looks for the id first).
        if (unconfirmed.current?.reportId === preview.reportId) unconfirmed.current = null;
        // It can never be published as it is: show the current version before anything is.
        setPreview(null);
        setApproved(false);
        reloadChoices(false);
      }
      notifyProblem(failure.problem);
    } finally {
      setPublishing(false);
    }
  }

  const loading = milestones.data === undefined || deliverables.data === undefined || notes.data === undefined;
  const problem = milestones.problem ?? deliverables.problem ?? notes.problem;

  return (
    <Card title="New client report" description="Choose what the client sees. Nothing is published until you approve the preview.">
      {problem ? <ProblemBanner problem={problem} onRetry={() => reloadChoices(true)} title="Couldn’t load what the report can include" /> : null}
      <form className="web-form web-report-compose" onSubmit={(e) => void makePreview(e)} noValidate>
        <Field label="Title" htmlFor="report-title" error={touched && error?.includes('title') ? error : null}>
          <TextInput id="report-title" value={draft.title} maxLength={REPORT_LIMITS.title} disabled={publishing} onChange={(e) => {
            const value = e.currentTarget.value;
            setDraft((d) => ({ ...d, title: value }));
          }} />
        </Field>
        <Field label="Message to the client" htmlFor="report-message" hint="Optional. Shown at the top of the report, as written.">
          <textarea
            id="report-message"
            className="sp-input web-textarea"
            rows={4}
            maxLength={REPORT_LIMITS.message}
            value={draft.message}
            disabled={publishing}
            onChange={(e) => {
              const value = e.currentTarget.value;
              setDraft((d) => ({ ...d, message: value }));
            }}
          />
        </Field>

        {loading && !problem ? (
          <LoadingRows rows={3} label="Loading the project’s plan" />
        ) : (
          <div className="web-report-compose__choices">
            <fieldset className="web-fieldset">
              <legend className="web-section__title">
                Milestones <span className="web-section__count">{`${listed.milestoneIds.length}/${activeMilestones.length}`}</span>
              </legend>
              {activeMilestones.length === 0 ? <p className="web-muted">No active milestones.</p> : null}
              <ul className="web-checklist">
                {activeMilestones.map((m) => (
                  <li key={m.id} className="web-checklist__item">
                    <Checkbox
                      checked={listed.milestoneIds.includes(m.id)}
                      disabled={publishing}
                      onChange={(on) => toggle('milestoneIds', m.id, on)}
                      label={m.title}
                      description={MILESTONE_STATUS_LABEL[m.status]}
                    />
                  </li>
                ))}
              </ul>
            </fieldset>
            <fieldset className="web-fieldset">
              <legend className="web-section__title">
                Deliverables <span className="web-section__count">{`${listed.deliverableIds.length}/${activeDeliverables.length}`}</span>
              </legend>
              {activeDeliverables.length === 0 ? <p className="web-muted">No active deliverables.</p> : null}
              <ul className="web-checklist">
                {activeDeliverables.map((d) => (
                  <li key={d.id} className="web-checklist__item">
                    <Checkbox
                      checked={listed.deliverableIds.includes(d.id)}
                      disabled={publishing}
                      onChange={(on) => toggle('deliverableIds', d.id, on)}
                      label={d.title}
                      description={DELIVERABLE_STATUS_LABEL[d.status]}
                    />
                  </li>
                ))}
              </ul>
            </fieldset>
            <fieldset className="web-fieldset">
              <legend className="web-section__title">
                Shared notes <span className="web-section__count">{`${listed.noteIds.length}/${REPORT_LIMITS.notes} at most`}</span>
              </legend>
              <p className="sp-field__hint">Only notes shared with the workspace can be included, in full. Private notes never are.</p>
              {noteRows.length === 0 ? <p className="web-muted">This project has no shared notes.</p> : null}
              <ul className="web-checklist">
                {noteRows.map((n) => (
                  <li key={n.id} className="web-checklist__item">
                    <Checkbox
                      checked={listed.noteIds.includes(n.id)}
                      disabled={publishing || (!listed.noteIds.includes(n.id) && listed.noteIds.length >= REPORT_LIMITS.notes)}
                      onChange={(on) => toggle('noteIds', n.id, on)}
                      label={noteTitle(n)}
                      description={`Updated ${formatRelative(n.updated_at)}`}
                    />
                  </li>
                ))}
              </ul>
            </fieldset>
          </div>
        )}
        <Checkbox
          checked={draft.includeDescriptions}
          disabled={publishing}
          onChange={(on) => setDraft((d) => ({ ...d, includeDescriptions: on }))}
          label="Include descriptions"
          description="The description of each milestone and deliverable (never their internal notes)."
        />
        {touched && error && !error.includes('title') ? <Banner tone="warning">{error}</Banner> : null}
        <div className="web-actions">
          <Button onClick={onCancel} disabled={action.pending}>
            Cancel
          </Button>
          <Button type="submit" variant={preview ? 'secondary' : 'primary'} pending={action.pending && !publishing} disabled={loading || publishing}>
            {preview ? 'Preview again' : 'Preview'}
          </Button>
        </div>
      </form>

      {preview ? (
        <section className="web-report-preview" aria-label="Preview">
          <Banner tone="neutral" title="Preview">
            This is exactly what will be published and what anyone with a share link will see. After publishing it can’t be edited; publish a new report instead.
          </Banner>
          {preview.options.timeZone !== reportTimeZone(TIME_ZONE) ? (
            <p className="web-muted">{`Dates are in UTC: this database doesn’t know the time zone ${TIME_ZONE}.`}</p>
          ) : null}
          <div className="web-report-frame">
            <ReportDocument report={preview.report} label="Report preview" />
          </div>
          <Checkbox checked={approved} disabled={publishing} onChange={setApproved} label="I’ve checked this preview and approve it for the client" />
          <div className="web-actions">
            <Button variant="primary" disabled={!approved} onClick={() => void action.run(publish)} pending={action.pending}>
              Publish report
            </Button>
          </div>
        </section>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// A published report: read, export, share
// ---------------------------------------------------------------------------------------------

function PublishedReport({ report, editor }: { report: ReportSummary; editor: boolean }) {
  const snapshot = useReportSnapshot(report.id);
  const parsed = useMemo(() => (snapshot.data === undefined ? null : parseReportSnapshot(snapshot.data)), [snapshot.data]);

  function exportAs(format: 'json' | 'markdown') {
    if (!parsed || snapshot.data === undefined) return;
    try {
      downloadFile(
        format === 'json'
          ? { fileName: reportFileName(report.title, 'json'), content: `${JSON.stringify(snapshot.data, null, 2)}\n`, format: 'json' }
          : { fileName: reportFileName(report.title, 'md'), content: reportToMarkdown(parsed, formatLongDay), format: 'markdown' },
      );
    } catch (caught) {
      notifyProblem(asProblem(caught), 'Couldn’t export:');
    }
  }

  return (
    <>
      <Card
        title={report.title}
        description={`Published ${formatWhen(report.created_at)}. A published report doesn’t change.`}
        actions={
          parsed ? (
            <>
              <Button size="sm" icon={<IconDownload size={14} />} onClick={() => exportAs('markdown')}>
                Markdown
              </Button>
              <Button size="sm" icon={<IconDownload size={14} />} onClick={() => exportAs('json')}>
                JSON
              </Button>
              <Button size="sm" onClick={printReport}>
                Print or save as PDF
              </Button>
            </>
          ) : undefined
        }
      >
        {snapshot.problem ? <ProblemBanner problem={snapshot.problem} onRetry={() => void snapshot.reload()} /> : null}
        {snapshot.data === undefined ? (
          snapshot.problem ? null : <LoadingRows rows={4} label="Loading the report" />
        ) : parsed ? (
          <div className="web-report-frame">
            <ReportDocument report={parsed} publishedAt={report.created_at} printable />
          </div>
        ) : (
          <Banner tone="warning">This report is in a format this page doesn’t know.</Banner>
        )}
      </Card>
      <ShareLinks report={report} editor={editor} />
    </>
  );
}

function ShareLinks({ report, editor }: { report: ReportSummary; editor: boolean }) {
  const { client, memberName } = useWorkspace();
  const refresh = useRefresh();
  const links = useReportLinks(report.id);
  const action = useAction();
  const [days, setDays] = useState<LinkExpiryDays>(30);
  const [created, setCreated] = useState<{ url: string; expiresAt: string } | null>(null);
  const [revoking, setRevoking] = useState<ReportLink | null>(null);
  const now = Date.now();
  const rows = links.data ?? [];
  const active = rows.filter((l) => linkState(l, now) === 'active').length;

  async function create() {
    const result = await action.run(() => ops.createReportLink(client, report.id, linkExpiry(Date.now(), days)), undefined, 'Couldn’t create the link:');
    refresh('project_report_links');
    if (!result) return;
    setCreated({ url: shareUrl(`${window.location.origin}${window.location.pathname}`, result.token), expiresAt: result.expiresAt });
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      notifySuccess('Link copied.');
    } catch {
      notifyProblem({ kind: 'unknown', message: 'Couldn’t copy. Select the link and copy it yourself.' });
    }
  }

  async function revoke(): Promise<boolean> {
    if (!revoking) return false;
    const done = await action.run(() => ops.revokeReportLink(client, revoking.id), 'Link revoked. It stops working at once.', 'Couldn’t revoke:');
    refresh('project_report_links');
    return done !== undefined;
  }

  return (
    <Card
      title="Share links"
      description="Anyone with an active link can read this report, and nothing else, until it expires or is revoked. No sign-in, no access to the workspace."
      actions={
        editor ? (
          <span className="web-inline-form">
            <Select
              aria-label="Link expires after"
              selectSize="sm"
              value={String(days)}
              onChange={(value) => setDays(Number(value) as LinkExpiryDays)}
              options={LINK_EXPIRY_DAYS.map((d) => ({ value: String(d), label: `Expires in ${d} days` }))}
            />
            <Button size="sm" icon={<IconPlus size={14} />} onClick={() => void create()} pending={action.pending} disabled={active >= 10}>
              Create link
            </Button>
          </span>
        ) : undefined
      }
    >
      {created ? (
        <Banner
          tone="success"
          title="Copy the link now"
          action={
            <Button size="sm" onClick={() => setCreated(null)}>
              Done
            </Button>
          }
        >
          <span className="web-share-new">
            <span>{`It works until ${formatLongDate(created.expiresAt)}. For security only a fingerprint of it is stored, so it can’t be shown again.`}</span>
            <span className="web-inline-form">
              <TextInput inputSize="sm" readOnly value={created.url} aria-label="New share link" onFocus={(e) => e.currentTarget.select()} />
              <Button size="sm" icon={<IconCopy size={14} />} onClick={() => void copy(created.url)}>
                Copy
              </Button>
            </span>
          </span>
        </Banner>
      ) : null}
      {links.problem ? <ProblemBanner problem={links.problem} onRetry={() => void links.reload()} /> : null}
      {links.data === undefined ? (
        links.problem ? null : <LoadingRows rows={2} label="Loading links" />
      ) : rows.length === 0 ? (
        <p className="web-muted">{editor ? 'No links yet. The report stays inside the workspace until you create one.' : 'Not shared.'}</p>
      ) : (
        <ul className="web-rows">
          {rows.map((link) => {
            const state = linkState(link, now);
            return (
              <li key={link.id} className="web-row web-row--static">
                <span className="web-row__main">
                  <span className="web-row__title">
                    {state === 'active' ? `Expires ${formatLongDate(link.expires_at)}` : state === 'expired' ? `Expired ${formatLongDate(link.expires_at)}` : `Revoked ${formatWhen(link.revoked_at ?? link.created_at)}`}
                  </span>
                  <span className="web-row__sub">
                    {[
                      `Created ${formatWhen(link.created_at)}${link.created_by ? ` by ${memberName(link.created_by)}` : ''}`,
                      link.view_count > 0 ? `Opened ${link.view_count} ${link.view_count === 1 ? 'time' : 'times'}, last ${formatRelative(link.last_viewed_at ?? link.created_at)}` : 'Not opened yet',
                    ].join(' · ')}
                  </span>
                </span>
                <span className="web-row__aside">
                  <Badge tone={state === 'active' ? 'success' : 'subtle'}>{state === 'active' ? 'Active' : state === 'expired' ? 'Expired' : 'Revoked'}</Badge>
                  {editor && state === 'active' ? (
                    <Button size="sm" variant="ghost" onClick={() => setRevoking(link)}>
                      Revoke
                    </Button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {editor && active >= 10 ? <p className="web-muted">A report can have 10 active links. Revoke one to create another.</p> : null}
      <ConfirmDialog
        open={revoking !== null}
        title="Revoke this link?"
        confirmLabel="Revoke link"
        danger
        onClose={() => setRevoking(null)}
        onConfirm={revoke}
      >
        <p className="web-dialog-text">Anyone who has it can no longer open the report. This can’t be undone; you can create a new link instead.</p>
      </ConfirmDialog>
    </Card>
  );
}
