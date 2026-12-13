import { useState } from 'react';
import type { MaintenanceReport } from '@shared/desk';
import { Button } from '../ui/primitives';
import { errorText } from '../desk/controls';
import { SettingsGroup, SettingsRow, SettingsSection } from './SettingsLayout';

const mb = (bytes: number): string => (bytes / 1048576).toFixed(1) + ' MB';

/** Settings > Local diagnostics: host details, diagnostics export and database upkeep. */
export function LocalDiagnostics({ title = 'Local diagnostics' }: { title?: string }): React.JSX.Element {
  const [health, inspect] = useState<Record<string, string>>({});
  const [report, setReport] = useState<MaintenanceReport | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true); setError(''); setStatus('');
    try { await action(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  const maintain = (vacuum: boolean): Promise<void> => run(async () => {
    if (vacuum && !confirm('Compact the database? Conductor rewrites the database file and pauses database access until it finishes. This is refused while agents are running.')) return;
    setReport(await window.conductor.desk.maintenance({ vacuum, confirmed: vacuum }));
  });
  return <SettingsSection title={title} action={<div className="flex gap-2">
    <Button variant="outline" size="sm" disabled={busy} onClick={() => void window.conductor.desk.health().then(inspect).catch((e: unknown) => inspect({ Error: errorText(e) }))}>Inspect host</Button>
    <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(async () => {
      const path = await window.conductor.desk.exportDiagnostics();
      if (path) setStatus('Diagnostics saved to ' + path + '. Secrets, tokens, keys and email addresses are redacted; review it before sharing.');
    })}>Export diagnostics</Button>
  </div>}>
    <SettingsGroup>
      {Object.entries(health).map(([name, value]) => <SettingsRow key={name} title={name} control={<span className="font-mono text-xs">{value}</span>} />)}
      <SettingsRow title="Database maintenance" description="Check the database for corruption and refresh its query statistics. Compacting also reclaims unused space."
        control={<>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void maintain(false)}>Check and optimize</Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void maintain(true)}>Compact…</Button>
        </>} />
      {report && <SettingsRow title={report.ok ? 'Integrity check passed' : 'Integrity problems found'}
        description={report.ok ? undefined : report.integrity.join('; ')}
        control={<span className="font-mono text-xs">{mb(report.before.fileBytes + report.before.walBytes)} → {mb(report.after.fileBytes + report.after.walBytes)}{report.vacuumed ? ' · compacted' : ''} · {mb(report.after.freeBytes)} free</span>} />}
    </SettingsGroup>
    {error && <p role="alert" className="px-3 text-xs text-warning">{error}</p>}
    {status && <p role="status" className="px-3 text-xs text-success">{status}</p>}
  </SettingsSection>;
}
