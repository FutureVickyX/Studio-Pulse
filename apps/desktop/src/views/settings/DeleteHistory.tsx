import { useEffect, useId, useState } from 'react';
import { Button, Card, Dialog, IconTrash, SegmentedControl, TextInput } from '@studio-pulse/ui';
import { InlineError } from '../../components/common';
import { useAccount } from '../../hooks/useCloud';
import { call, toCommandError } from '../../lib/api';
import type { ApiError } from '../../lib/api';
import { CLEAR_RANGES, clearBefore, mayClear } from '../../lib/clearHistory';
import type { ClearRange } from '../../lib/clearHistory';
import { plural } from '../../lib/format';
import { finishedDaysStore } from '../../lib/stores';

/** Settings › General: removes recorded intervals from this device. */
export function DeleteHistory({ onExport }: { onExport: () => void }) {
  const account = useAccount();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <Card title="Delete history" description="Removes recorded time from this device. It can’t be recovered.">
      <div className="app-button-row">
        <Button variant="danger" icon={<IconTrash size={14} />} onClick={() => { setNotice(null); setOpen(true); }}>
          Clear history
        </Button>
      </div>
      {notice ? (
        <p className="app-setting__status" role="status">
          {notice}
        </p>
      ) : null}
      <DeleteHistoryDialog
        open={open}
        syncAvailable={account.data !== undefined && account.data.state !== 'notConfigured'}
        onClose={() => setOpen(false)}
        onExport={onExport}
        onDeleted={(deleted) => {
          setOpen(false);
          setNotice(`Deleted ${plural(deleted, 'interval', 'intervals')}.`);
        }}
      />
    </Card>
  );
}

function DeleteHistoryDialog({
  open,
  syncAvailable,
  onClose,
  onExport,
  onDeleted,
}: {
  open: boolean;
  /** Sync exists in this build, so some intervals may also have been uploaded to a workspace. */
  syncAvailable: boolean;
  onClose: () => void;
  onExport: () => void;
  onDeleted: (deleted: number) => void;
}) {
  const [range, setRange] = useState<ClearRange>('90');
  const [typed, setTyped] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const confirmId = useId();

  useEffect(() => {
    if (open) {
      setRange('90');
      setTyped('');
      setError(null);
    }
  }, [open]);

  const all = range === 'all';
  const ready = mayClear(range, typed);

  async function confirm() {
    // Enter in the field below gets here too, also while a deletion runs.
    if (pending || !ready) return;
    setPending(true);
    setError(null);
    try {
      const result = await call('delete_tracking_events', { beforeMs: clearBefore(range, Date.now()) });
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
      open={open}
      onClose={onClose}
      dismissible={!pending}
      title="Clear history"
      description={
        all
          ? 'Every recorded interval on this device is removed. Your settings and applications stay.'
          : `Intervals that ended more than ${range} days ago are removed. Recent history stays.`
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
      <SegmentedControl<ClearRange> aria-label="What to delete" className="app-clear-range" value={range} options={CLEAR_RANGES}
        disabled={pending} onChange={setRange} />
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
