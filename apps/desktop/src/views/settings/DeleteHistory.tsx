import { useEffect, useId, useState } from 'react';
import { Button, Card, Dialog, IconTrash, TextInput } from '@studio-pulse/ui';
import { InlineError } from '../../components/common';
import { useAccount } from '../../hooks/useCloud';
import { call, toCommandError } from '../../lib/api';
import type { ApiError } from '../../lib/api';
import { plural } from '../../lib/format';
import { finishedDaysStore } from '../../lib/stores';

type DeleteChoice = { kind: 'older'; days: 30 | 90 } | { kind: 'all' };

/** Settings › General: removes recorded intervals from this device. */
export function DeleteHistory({ onExport }: { onExport: () => void }) {
  const account = useAccount();
  const [choice, setChoice] = useState<DeleteChoice | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <Card title="Delete history" description="Removes recorded time from this device. It can’t be recovered.">
      <div className="app-button-row">
        <Button variant="danger" icon={<IconTrash size={14} />} onClick={() => setChoice({ kind: 'older', days: 30 })}>
          Older than 30 days
        </Button>
        <Button variant="danger" icon={<IconTrash size={14} />} onClick={() => setChoice({ kind: 'older', days: 90 })}>
          Older than 90 days
        </Button>
        <Button variant="danger" icon={<IconTrash size={14} />} onClick={() => setChoice({ kind: 'all' })}>
          Everything
        </Button>
      </div>
      {notice ? (
        <p className="app-setting__status" role="status">
          {notice}
        </p>
      ) : null}
      <DeleteHistoryDialog
        choice={choice}
        syncAvailable={account.data !== undefined && account.data.state !== 'notConfigured'}
        onClose={() => setChoice(null)}
        onExport={onExport}
        onDeleted={(deleted) => {
          setChoice(null);
          setNotice(`Deleted ${plural(deleted, 'interval', 'intervals')}.`);
        }}
      />
    </Card>
  );
}

const DAY_MS = 86_400_000;

function DeleteHistoryDialog({
  choice,
  syncAvailable,
  onClose,
  onExport,
  onDeleted,
}: {
  choice: DeleteChoice | null;
  /** Sync exists in this build, so some intervals may also have been uploaded to a workspace. */
  syncAvailable: boolean;
  onClose: () => void;
  onExport: () => void;
  onDeleted: (deleted: number) => void;
}) {
  const [typed, setTyped] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const confirmId = useId();

  useEffect(() => {
    if (choice) {
      setTyped('');
      setError(null);
    }
  }, [choice]);

  const all = choice?.kind === 'all';
  const ready = !all || typed.trim() === 'DELETE';

  async function confirm() {
    if (!choice || !ready) return;
    setPending(true);
    setError(null);
    try {
      const beforeMs = choice.kind === 'all' ? null : Date.now() - choice.days * DAY_MS;
      const result = await call('delete_tracking_events', { beforeMs });
      finishedDaysStore.clear();
      onDeleted(result.deleted);
    } catch (caught) {
      setError(toCommandError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={choice !== null}
      onClose={onClose}
      dismissible={!pending}
      title={all ? 'Delete all tracking history?' : `Delete history older than ${choice?.kind === 'older' ? choice.days : ''} days?`}
      description={
        all
          ? 'Every recorded interval on this device is removed. Your settings and applications stay.'
          : 'Intervals that ended before that point are removed. Recent history stays.'
      }
      footerStart={<InlineError error={error} />}
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="danger" icon={<IconTrash size={14} />} pending={pending} disabled={!ready} onClick={() => void confirm()}>
            Delete
          </Button>
        </>
      }
    >
      {all ? (
        <form
          className="app-confirm"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <label htmlFor={confirmId} className="app-confirm-label">
            Type <strong>DELETE</strong> to confirm
          </label>
          <TextInput
            id={confirmId}
            value={typed}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTyped(event.currentTarget.value)}
          />
        </form>
      ) : null}
      <p className="app-dialog-text">
        This cannot be undone.{' '}
        <button type="button" className="app-link" disabled={pending} onClick={onExport}>Export first</button> if you want a copy.
      </p>
      {syncAvailable ? (
        <p className="app-dialog-text">
          This deletes intervals on this device only, including any that haven’t uploaded yet. Copies already
          uploaded to a workspace are not removed.
        </p>
      ) : null}
    </Dialog>
  );
}
