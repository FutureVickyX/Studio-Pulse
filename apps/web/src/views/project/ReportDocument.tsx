/**
 * A client report snapshot, rendered for reading and printing. Used for the preview before
 * publishing, a published report inside the workspace and the public share-link page, so the
 * client sees exactly what the approver saw. Every value is plain text (React escapes it); note
 * bodies keep their line breaks and are never interpreted as HTML or Markdown.
 */

import type { ReactNode } from 'react';

import { PROJECT_STATUS_LABEL } from '../../lib/model';
import { DELIVERABLE_STATUS_LABEL, MILESTONE_STATUS_LABEL } from '../../lib/projectModel';
import type { ReportSnapshot } from '../../lib/projectModel';
import { formatLongDate, formatLongDay } from '../../lib/format';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="web-report-doc__section">
      <h2 className="web-report-doc__heading">{title}</h2>
      {children}
    </section>
  );
}

function Item({ title, detail, description }: { title: string; detail?: string | null; description?: string | undefined }) {
  return (
    <li className="web-report-doc__item">
      <span className="web-report-doc__item-title">{title}</span>
      {detail ? <span className="web-report-doc__item-detail">{detail}</span> : null}
      {description ? <p className="web-report-doc__text">{description}</p> : null}
    </li>
  );
}

export function ReportDocument({
  report,
  publishedAt,
  label,
  printable = false,
}: {
  report: ReportSnapshot;
  publishedAt?: string | null;
  label?: string;
  /** The copy "Print or save as PDF" prints (see print.ts). */
  printable?: boolean;
}) {
  const { project, milestones, deliverables } = report;
  const empty =
    !report.message &&
    milestones.completed.length === 0 &&
    milestones.upcoming.length === 0 &&
    deliverables.completed.length === 0 &&
    deliverables.pending.length === 0 &&
    report.notes.length === 0;
  return (
    <article className="web-report-doc" aria-label={label ?? 'Client report'} data-printable={printable || undefined}>
      <header className="web-report-doc__header">
        <p className="web-report-doc__eyebrow">{project.name}</p>
        <h1 className="web-report-doc__title">{report.title}</h1>
        <dl className="web-report-doc__facts">
          <div>
            <dt>Status</dt>
            <dd>{PROJECT_STATUS_LABEL[project.status]}</dd>
          </div>
          {project.startDate ? (
            <div>
              <dt>Start</dt>
              <dd>{formatLongDay(project.startDate)}</dd>
            </div>
          ) : null}
          {project.dueDate ? (
            <div>
              <dt>Due</dt>
              <dd>{formatLongDay(project.dueDate)}</dd>
            </div>
          ) : null}
          {publishedAt ? (
            <div>
              <dt>Published</dt>
              <dd>{formatLongDate(publishedAt)}</dd>
            </div>
          ) : null}
        </dl>
      </header>

      {report.message ? <p className="web-report-doc__message">{report.message}</p> : null}

      {milestones.completed.length > 0 ? (
        <Section title="Completed milestones">
          <ul className="web-report-doc__list">
            {milestones.completed.map((m, i) => (
              <Item key={i} title={m.title} detail={m.completedOn ? `Completed ${formatLongDay(m.completedOn)}` : null} description={m.description} />
            ))}
          </ul>
        </Section>
      ) : null}
      {milestones.upcoming.length > 0 ? (
        <Section title="Upcoming milestones">
          <ul className="web-report-doc__list">
            {milestones.upcoming.map((m, i) => (
              <Item
                key={i}
                title={m.title}
                detail={[MILESTONE_STATUS_LABEL[m.status], m.targetDate ? `target ${formatLongDay(m.targetDate)}` : null].filter(Boolean).join(', ')}
                description={m.description}
              />
            ))}
          </ul>
        </Section>
      ) : null}
      {deliverables.completed.length > 0 ? (
        <Section title="Delivered">
          <ul className="web-report-doc__list">
            {deliverables.completed.map((d, i) => (
              <Item
                key={i}
                title={d.title}
                detail={[d.milestone ?? null, d.deliveredOn ? `delivered ${formatLongDay(d.deliveredOn)}` : null].filter(Boolean).join(', ')}
                description={d.description}
              />
            ))}
          </ul>
        </Section>
      ) : null}
      {deliverables.pending.length > 0 ? (
        <Section title="In progress">
          <ul className="web-report-doc__list">
            {deliverables.pending.map((d, i) => (
              <Item
                key={i}
                title={d.title}
                detail={[DELIVERABLE_STATUS_LABEL[d.status], d.dueDate ? `due ${formatLongDay(d.dueDate)}` : null, d.milestone ?? null].filter(Boolean).join(', ')}
                description={d.description}
              />
            ))}
          </ul>
        </Section>
      ) : null}
      {report.notes.map((note, i) => (
        <Section key={i} title={note.title}>
          <p className="web-report-doc__text">{note.body}</p>
        </Section>
      ))}
      {empty ? <p className="web-report-doc__text">This report has no content.</p> : null}
    </article>
  );
}
