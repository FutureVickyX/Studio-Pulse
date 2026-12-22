import { useId, useState } from 'react';
import type { DataSummary, ExportFormat, ExportResult } from '@studio-pulse/shared-types';
import { currentTimeZone } from '@studio-pulse/time-engine';
import { Banner, Button, Card, IconDownload, PanelRow, SegmentedControl, Separator, SkeletonLines } from '@studio-pulse/ui';
import { ErrorBanner, InlineError } from '../../components/common';
import { useCommandAction } from '../../hooks/useCloud';
import { useDataSummary } from '../../hooks/useDataSummary';
import { call } from '../../lib/api';
import { count, dateTime, plural } from '../../lib/format';

const FORMAT_NOTES: Record<ExportFormat, string> = {
  csv: 'A table with one row per interval, for Excel, Google Sheets and other spreadsheets.',
  json: 'The same intervals as structured data, for scripts and other tools.',
};

export function ExportSettings() {
  const { summary, error, loading, reload } = useDataSummary();
  const [format, setFormat] = useState<ExportFormat>('csv');
  /** `null`: the save dialog was cancelled. */
  const [result, setResult] = useState<ExportResult | null | undefined>();
  const exporting = useCommandAction(() => call('export_tracking_events', { format }));
  const noteId = useId();
  const empty = summary?.eventCount === 0;

  async function save() {
    setResult(undefined);
    setResult(await exporting.run());
  }

  return (
    <Card title="Export tracking history" description="Everything recorded on this device, in one file.">
      <div className="app-export">
        {summary ? <Contents summary={summary} />
          : error ? <ErrorBanner title="The data summary could not be loaded" error={error} onRetry={() => void reload()} retrying={loading} />
          : <SkeletonLines lines={2} label="Loading data summary" />}
        <Separator />
        <PanelRow title="Format" note={FORMAT_NOTES[format]}>
          <SegmentedControl<ExportFormat> aria-label="Format" value={format} onChange={setFormat}
            options={[{ value: 'csv', label: 'CSV' }, { value: 'json', label: 'JSON' }]} />
        </PanelRow>
        <Separator />
        <div className="app-export__footer">
          <p id={noteId}>
            {empty
              ? 'Nothing has been recorded yet, so there is nothing to export.'
              : 'Saved to this computer, where you choose. Nothing is uploaded.'}
          </p>
          <Button variant="primary" icon={<IconDownload size={14} />} aria-describedby={noteId}
            disabled={empty} pending={exporting.pending} onClick={() => void save()}>
            Export
          </Button>
        </div>
        {result ? (
          <Banner tone="success" compact title={`Exported ${plural(result.count, 'interval', 'intervals')}`}>
            <code className="sp-mono app-break">{result.path}</code>
          </Banner>
        ) : null}
        {result === null ? <p className="app-setting__status" role="status">Export cancelled. Nothing was saved.</p> : null}
        <InlineError error={exporting.error} />
      </div>
    </Card>
  );
}

function Contents({ summary }: { summary: DataSummary }) {
  const timeZone = currentTimeZone();
  return (
    <dl className="app-facts app-facts--row">
      <div><dt>Intervals</dt><dd className="sp-num">{count(summary.eventCount)}</dd></div>
      <div><dt>From</dt><dd>{dateTime(summary.oldestEventAt, timeZone)}</dd></div>
      <div><dt>To</dt><dd>{dateTime(summary.newestEventAt, timeZone)}</dd></div>
    </dl>
  );
}
