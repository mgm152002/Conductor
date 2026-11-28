import { useEffect, useState } from 'react';
import { Switch } from '../ui/primitives';
import { SettingsGroup, SettingsRow, SettingsSection } from './SettingsLayout';

// Proactive mode: agents ask how the user likes to work and propose skills
// that only apply once approved in Learning. Off by default.

export function ProactiveSettings(): React.JSX.Element {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    window.conductor.workingStyle.config()
      .then((config) => { if (live) setEnabled(config.proactiveMode); })
      .catch((err: unknown) => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, []);

  async function toggle(next: boolean): Promise<void> {
    setBusy(true); setError(null);
    try {
      const result = await window.conductor.workingStyle.setProactive(next);
      setEnabled(result.config.proactiveMode);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  }

  return (
    <SettingsSection title="Proactive mode">
      <SettingsGroup>
        <SettingsRow title="Proactive mode" description="Agents learn how you like to work as you go. Review proposed skills in Learning."
          control={<Switch label="Proactive mode" checked={enabled} disabled={busy} onChange={(v) => { void toggle(v); }} />}>
          {error !== null ? <p role="alert" className="pb-2 text-xs text-destructive-foreground">{error}</p> : null}
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}
