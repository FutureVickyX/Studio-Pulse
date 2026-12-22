import type { Route } from '@studio-pulse/shared-types';
import { SetupChecklist, usePreference } from '@studio-pulse/ui';
import { useAccount } from '../hooks/useCloud';
import { useDataSummary } from '../hooks/useDataSummary';
import { useApplications } from '../hooks/useLive';
import { useStartupStatus } from '../hooks/useStartupStatus';
import { gettingStartedTasks, loaded } from '../lib/gettingStarted';
import { GETTING_STARTED_KEY } from '../lib/preferences';

interface GettingStartedProps {
  onNavigate: (route: Route) => void;
  /** Today's report has something in it. It is live, unlike the data summary. */
  recordedToday: boolean;
}

/** What is left to set up, above the statistics on Home until it is done or hidden. */
export function GettingStarted(props: GettingStartedProps) {
  const [hidden, setHidden] = usePreference(GETTING_STARTED_KEY, (text) => text === 'true');
  return hidden ? null : <Checklist {...props} onHide={() => setHidden(() => true)} />;
}

/** Apart, so that nothing is read for a hidden list. */
function Checklist({ onNavigate, recordedToday, onHide }: GettingStartedProps & { onHide: () => void }) {
  const applications = useApplications();
  const data = useDataSummary();
  const startup = useStartupStatus();
  const account = useAccount();
  const tasks = gettingStartedTasks({
    applications: loaded(applications.data, applications.error),
    recorded: recordedToday || loaded(data.summary && data.summary.eventCount > 0, data.error),
    startup: loaded(startup.status, startup.error),
    account: loaded(account.data, account.error),
  }, onNavigate);
  return tasks.length > 0 ? <SetupChecklist title="Getting started" tasks={tasks} onHide={onHide} /> : null;
}
