import { useId } from 'react';
import type { ReactNode } from 'react';
import { Badge } from './layout';
import { Button } from './Button';
import { IconCheck } from './icons';
import { Separator } from './Separator';

// ---------------------------------------------------------------------------------------------
// Stepper
// ---------------------------------------------------------------------------------------------

/** Numbered steps joined by a line. `current` is an index; the steps before it are done. */
export function Stepper({ steps, current, label }: { steps: readonly string[]; current: number; label: string }) {
  return (
    <ol className="sp-stepper" aria-label={label}>
      {steps.map((step, index) => {
        const state = index < current ? 'done' : index === current ? 'current' : 'todo';
        return (
          <li key={step} className="sp-stepper__step" data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="sp-stepper__mark" aria-hidden="true">{state === 'done' ? <IconCheck size={13} /> : index + 1}</span>
            <span className="sp-stepper__label">{step}{state === 'done' ? <span className="sp-visually-hidden"> (done)</span> : null}</span>
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------------------------------------
// Setup checklist
// ---------------------------------------------------------------------------------------------

export interface SetupTask {
  readonly id: string;
  readonly title: string;
  /** What it is for, or once done, what is there now. */
  readonly detail: ReactNode;
  readonly done: boolean;
  /** When it was done, if that is known. */
  readonly when?: string | undefined;
  /** Leave out where the person can't do it themselves. */
  readonly action?: { readonly label: string; readonly onSelect: () => void } | undefined;
}

/** The first task that is left and can be done here. */
export function nextSetupTask(tasks: readonly SetupTask[]): SetupTask | undefined {
  return tasks.find((task) => !task.done && task.action);
}

export function SetupChecklist({ title, tasks, onHide }: { title: string; tasks: readonly SetupTask[]; onHide: () => void }) {
  const heading = useId();
  const done = tasks.filter((task) => task.done).length;
  const next = nextSetupTask(tasks);
  return (
    <section className="sp-card sp-setup" aria-labelledby={heading}>
      <header className="sp-setup__header">
        <Ring done={done} total={tasks.length} />
        <div>
          <h2 className="sp-setup__title" id={heading}>{title}</h2>
          <p className="sp-setup__note">{done} of {tasks.length} done</p>
        </div>
        <Button size="sm" variant="ghost" onClick={onHide}>Hide</Button>
      </header>
      <Separator />
      <ol className="sp-setup__list">
        {tasks.map((task) => (
          <li key={task.id} className="sp-setup__task" data-state={task.done ? 'done' : task === next ? 'next' : 'todo'}>
            <span className="sp-setup__mark" aria-hidden="true">{task.done ? <IconCheck size={13} /> : null}</span>
            <div className="sp-setup__text">
              <p className="sp-setup__name">{task.done ? <span className="sp-visually-hidden">Done: </span> : null}{task.title}</p>
              <p className="sp-setup__note">{task.detail}</p>
            </div>
            {task.done ? (task.when ? <span className="sp-setup__when">{task.when}</span> : null) : (
              <div className="sp-setup__action">
                {task === next ? <Badge tone="subtle">Up next</Badge> : null}
                {task.action ? (
                  <Button size="sm" variant={task === next ? 'primary' : 'ghost'} onClick={task.action.onSelect}>{task.action.label}</Button>
                ) : null}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

const RADIUS = 25;
const LENGTH = 2 * Math.PI * RADIUS;

function Ring({ done, total }: { done: number; total: number }) {
  const share = total > 0 ? done / total : 0;
  return (
    <span className="sp-ring" aria-hidden="true">
      <svg viewBox="0 0 56 56" width="56" height="56">
        <circle cx="28" cy="28" r={RADIUS} />
        {share > 0 ? <circle cx="28" cy="28" r={RADIUS} className="sp-ring__done" strokeDasharray={`${share * LENGTH} ${LENGTH}`} /> : null}
      </svg>
      <span className="sp-num">{done}/{total}</span>
    </span>
  );
}
