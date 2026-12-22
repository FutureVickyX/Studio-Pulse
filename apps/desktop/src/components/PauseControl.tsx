import { useLayoutEffect, useRef } from 'react';
import { Button, IconChevronDown, IconPause, IconPlay, Menu, SidebarAlert, SidebarTip, cx } from '@studio-pulse/ui';
import type { MenuItem } from '@studio-pulse/ui';
import type { TrackerState } from '@studio-pulse/shared-types';
import { useTrackerActions } from '../hooks/useLive';
import { pauseAction } from '../lib/status';
import { InlineError } from './common';

export const PAUSE_OPTIONS: ReadonlyArray<{ id: string; label: string; minutes: number | null }> = [
  { id: '15m', label: 'For 15 minutes', minutes: 15 },
  { id: '1h', label: 'For 1 hour', minutes: 60 },
  { id: 'resume', label: 'Until I resume', minutes: null },
];

const NONE_REASON: Partial<Record<TrackerState, string>> = {
  notStarted: 'Tracking starts after setup',
  disabled: 'Tracking is switched off in Settings',
};

export interface PauseControlProps {
  state: TrackerState | undefined;
  size?: 'sm' | 'md';
  className?: string;
  /** Only the icon, for the collapsed sidebar: the same actions, named and with a tooltip. */
  compact?: boolean;
  /** Show command errors under the button. */
  showError?: boolean;
  placement?: 'bottom-start' | 'top-start' | 'bottom-end';
}

/** Pause (with a 15 min / 1 hour / until resumed menu) or Resume, from confirmed tracker state. */
export function PauseControl({
  state, size = 'sm', className, compact = false, showError = true, placement = 'bottom-start',
}: PauseControlProps) {
  const actions = useTrackerActions();
  const mode = state ? pauseAction(state) : 'none';

  // Pause and Resume are different buttons, so a confirmed change replaces the focused element.
  // When the user acted from this control, put focus on its replacement instead of the page body.
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const refocus = useRef(false);
  const run = (action: () => Promise<void>) => {
    refocus.current = !!wrapperRef.current?.contains(document.activeElement);
    void action();
  };
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const active = document.activeElement;
    // Respect a move the user made meanwhile; only rescue focus that fell to the page.
    if (active && active !== document.body && !wrapperRef.current?.contains(active)) return;
    wrapperRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  }, [mode]);

  const buttonClass = cx(compact && 'sp-btn--icon', className);
  let control;
  if (mode === 'resume') {
    control = (
      <SidebarTip text="Resume tracking">
        <Button
          size={size}
          variant="primary"
          icon={<IconPlay size={13} />}
          pending={actions.pending}
          onClick={() => run(actions.resume)}
          aria-label={compact ? 'Resume tracking' : undefined}
          className={buttonClass}
        >
          {compact ? null : 'Resume'}
        </Button>
      </SidebarTip>
    );
  } else if (mode === 'pause') {
    const items: MenuItem[] = PAUSE_OPTIONS.map((option) => ({
      id: option.id,
      label: option.label,
      disabled: actions.pending,
      onSelect: () => {
        if (!actions.pending) run(() => actions.pause(option.minutes));
      },
    }));
    control = (
      <Menu
        aria-label="Pause tracking"
        label="Pause tracking"
        items={items}
        placement={placement}
        trigger={(props) => (
          <SidebarTip text="Pause tracking">
            <Button
              {...props}
              size={size}
              icon={<IconPause size={13} />}
              iconAfter={compact ? null : <IconChevronDown size={13} className="app-pause__chevron" />}
              pending={actions.pending}
              aria-label={compact ? 'Pause tracking' : undefined}
              className={buttonClass}
            >
              {compact ? null : 'Pause'}
            </Button>
          </SidebarTip>
        )}
      />
    );
  } else {
    const reason = (state && NONE_REASON[state]) ?? 'Loading tracker status';
    control = (
      <Button size={size} icon={<IconPause size={13} />} disabled title={reason} aria-description={reason}
        aria-label={compact ? 'Pause tracking' : undefined} className={buttonClass}>
        {compact ? null : 'Pause'}
      </Button>
    );
  }

  return (
    // `display: contents`: the wrapper only scopes focus handling and adds no layout box.
    <span ref={wrapperRef} className="app-pause">
      {control}
      {!showError ? null : compact && actions.error
        ? <SidebarAlert>{actions.error.message}</SidebarAlert>
        : <InlineError error={actions.error} />}
    </span>
  );
}
