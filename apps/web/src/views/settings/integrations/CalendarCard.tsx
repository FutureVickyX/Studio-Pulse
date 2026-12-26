import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Banner, Button, Checkbox, Field, SegmentedControl, Select, SplitPanel, Switch } from '@studio-pulse/ui';

import { useProjects, useWorkspace } from '../../../app/workspace';
import { LoadingRows, ProblemBanner } from '../../../components/common';
import { notifySuccess } from '../../../components/notices';
import { asProblem } from '../../../lib/errors';
import type { Problem } from '../../../lib/errors';
import { formatRelative } from '../../../lib/format';
import {
  CALENDAR_DEFAULTS, CALENDAR_PROJECTS_MAX, CALENDAR_TASKS, integrationsKey, readCalendarChoice, sameCalendarChoice, saveCalendarChoice,
} from '../../../lib/integrations';
import type { CalendarChoice, Connection } from '../../../lib/integrations';
import { setQueryData, useQuery } from '../../../lib/store';
import { Fact, SaveActions } from '../parts';

export function CalendarCard({ connection }: { connection: Connection }) {
  const { client, user, workspace } = useWorkspace();
  const key = `${integrationsKey(workspace.id)}calendar`;
  const choice = useQuery(key, () => readCalendarChoice(client, workspace.id, user.id));

  return (
    <SplitPanel aria-label="Google Calendar" side={
      <dl className="web-facts">
        <Fact label="Calendar" note="It’s made for you in Google Calendar. Rename or recolour it there if you like.">Studio Pulse – {workspace.name}</Fact>
        {connection.last_success_at ? <Fact label="Last updated">{formatRelative(connection.last_success_at)}</Fact> : null}
        <Fact label="Events" note="They move and disappear with the task or milestone. Changes you make to them in Google don’t come back here.">All day, on the deadline</Fact>
      </dl>
    }>
      <header>
        <h2 className="sp-card__title">Your Google Calendar</h2>
        <p className="sp-muted">Which deadlines are added to it.</p>
      </header>
      {choice.problem ? <ProblemBanner problem={choice.problem} title="Couldn’t load what you chose" onRetry={() => void choice.reload()} /> : null}
      {choice.data !== undefined ? (
        <ChoiceForm saved={choice.data} save={async (next) => {
          await saveCalendarChoice(client, workspace.id, user.id, next);
          setQueryData<CalendarChoice | null>(key, () => next);
        }} />
      ) : choice.problem ? null : <LoadingRows rows={3} label="Loading what you chose" />}
    </SplitPanel>
  );
}

function ChoiceForm({ saved, save }: { saved: CalendarChoice | null; save: (choice: CalendarChoice) => Promise<void> }) {
  const projects = useProjects();
  const id = useId();
  const [draft, setDraft] = useState<CalendarChoice | null>(null);
  const [pending, setPending] = useState(false);
  const [touched, setTouched] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  const current = draft ?? saved ?? CALENDAR_DEFAULTS;
  const listed = (projects.data ?? []).filter((project) => project.status !== 'archived' || current.project_ids?.includes(project.id));
  // A deleted project may still be in the saved list.
  const picked = current.project_ids && projects.data
    ? current.project_ids.filter((one) => listed.some((project) => project.id === one)) : current.project_ids;
  const projectsError = !touched || picked === null ? null
    : picked.length === 0 ? 'Choose at least one project.'
      : picked.length > CALENDAR_PROJECTS_MAX ? `Choose up to ${CALENDAR_PROJECTS_MAX} projects.` : null;
  const change = (patch: Partial<CalendarChoice>) => setDraft({ ...current, ...patch });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setTouched(true);
    if (picked !== null && (picked.length === 0 || picked.length > CALENDAR_PROJECTS_MAX)) return;
    setPending(true);
    setProblem(null);
    try {
      await save({ tasks: current.tasks, milestones: current.milestones, project_ids: picked });
      setDraft(null);
      setTouched(false);
      notifySuccess('Saved. Your calendar is updated within a few minutes.');
    } catch (error) {
      setProblem(asProblem(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <form id={id} className="web-form web-settings__form" onSubmit={(event) => void submit(event)}>
      {problem ? <Banner tone="danger" title="Couldn’t save this">{problem.message}</Banner> : null}
      <Field label="Tasks" htmlFor={`${id}-tasks`} hint="Open tasks that have a deadline.">
        <Select id={`${id}-tasks`} value={current.tasks} options={CALENDAR_TASKS} disabled={pending} onChange={(tasks) => change({ tasks })} />
      </Field>
      <div className="web-switch-row">
        <label id={`${id}-milestones`}>Milestones with a date</label>
        <Switch aria-labelledby={`${id}-milestones`} checked={current.milestones} disabled={pending} onChange={(milestones) => change({ milestones })} />
      </div>
      <div className="web-form">
        <SegmentedControl aria-label="Projects" disabled={pending} value={picked === null ? 'all' : 'some'}
          options={[{ value: 'all', label: 'Every project' }, { value: 'some', label: 'Chosen projects' }]}
          onChange={(next) => change({ project_ids: next === 'all' ? null : (saved?.project_ids ?? []) })} />
        {picked !== null ? (
          <div className="web-checks web-checks--scroll" role="group" aria-label="Chosen projects">
            {listed.length ? listed.map((project) => (
              <Checkbox key={project.id} label={project.name} checked={picked.includes(project.id)} disabled={pending}
                onChange={(on) => change({ project_ids: on ? [...picked, project.id] : picked.filter((one) => one !== project.id) })} />
            )) : <p className="sp-muted">There are no projects yet.</p>}
          </div>
        ) : null}
        {projectsError ? <span className="sp-field__error" role="alert">{projectsError}</span> : null}
      </div>
      {saved === null ? (
        <div className="web-save-actions">
          <p>Nothing is added until you save.</p>
          <Button type="submit" variant="primary" pending={pending}>Save</Button>
        </div>
      ) : draft && !sameCalendarChoice(draft, saved) ? (
        <SaveActions form={id} pending={pending} onCancel={() => { setDraft(null); setTouched(false); }} />
      ) : null}
    </form>
  );
}
