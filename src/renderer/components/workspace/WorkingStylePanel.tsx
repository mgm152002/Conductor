import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { WorkingStyleProposalView, WorkingStyleSkillView } from '@shared/working-style';
import { WORKING_STYLE_LIMITS } from '@shared/working-style';
import { relativeTime } from '../../lib/time';
import { useWorkspaceStore } from '../../stores/workspace-store';
import { SettingsGroup, SettingsRow, SettingsSection } from '../settings/SettingsLayout';
import { MenuSelect } from '../ui/MenuSelect';
import { Badge, Button, EmptyState, textareaClassName } from '../ui/primitives';
import { SparklesIcon } from '../ui/icons';

// Learning tab, "Working style": skills proposed from the user's answers (or
// noticed by an agent) wait here for approval; approved ones are injected into
// watched runs. Nothing applies before the user approves it.

type Edits = { preference?: string; scope?: 'global' | 'project'; scopeRef?: string };

const GLOBAL = '';

function ago(iso: string): string {
  const t = relativeTime(iso);
  return t === '' ? '' : t === 'now' ? 'just now' : t.endsWith('m') || t.endsWith('h') || t.endsWith('d') ? `${t} ago` : t;
}

function scopeEdits(value: string): Pick<Edits, 'scope' | 'scopeRef'> {
  return value === GLOBAL ? { scope: 'global', scopeRef: '' } : { scope: 'project', scopeRef: value };
}

function ScopeSelect({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }): React.JSX.Element {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const unavailable = value !== GLOBAL && !workspaces.some((workspace) => workspace.id === value);
  return (
    <MenuSelect label={label} value={value} onChange={onChange} variant="box" className="w-auto max-w-44"
      disabled={workspaces.length === 0 && value === GLOBAL}
      options={[
        { value: GLOBAL, label: 'Everywhere' },
        ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
        ...(unavailable ? [{ value, label: 'Unavailable project', disabled: true }] : []),
      ]} />
  );
}

function PreferenceEditor({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }): React.JSX.Element {
  return (
    <div className="pb-3">
      <textarea aria-label={label} className={textareaClassName} rows={3} maxLength={WORKING_STYLE_LIMITS.preferenceChars}
        value={value} onChange={(e) => { onChange(e.target.value); }} />
      <p className="mt-1 text-xs text-muted-foreground">{value.length}/{WORKING_STYLE_LIMITS.preferenceChars}</p>
    </div>
  );
}

function ProposalRow({ proposal, busy, onApprove, onReject }: {
  proposal: WorkingStyleProposalView; busy: boolean;
  onApprove: (edits: Edits | undefined) => void; onReject: () => void;
}): React.JSX.Element {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const [scope, setScope] = useState(proposal.scope === 'project' ? proposal.scopeRef : GLOBAL);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(proposal.preference);
  const knownScope = scope === GLOBAL || workspaces.some((w) => w.id === scope);
  const source = proposal.origin === 'answer' ? 'From your answer' : 'Noticed by an agent';
  const approve = (): void => {
    const changedScope = scope !== (proposal.scope === 'project' ? proposal.scopeRef : GLOBAL);
    const trimmed = text.trim();
    const edits: Edits = {
      ...(changedScope ? scopeEdits(scope) : {}),
      ...(trimmed !== '' && trimmed !== proposal.preference ? { preference: trimmed } : {}),
    };
    onApprove(Object.keys(edits).length > 0 ? edits : undefined);
  };
  return (
    <SettingsRow title={editing ? proposal.name : proposal.preference}
      description={<>{source}{proposal.reason !== '' ? ` · ${proposal.reason}` : ''}{ago(proposal.createdAt) !== '' ? ` · ${ago(proposal.createdAt)}` : ''}</>}
      control={(
        <>
          <ScopeSelect label={`Scope for ${proposal.name}`} value={scope} onChange={setScope} />
          <Button size="sm" variant="primary" disabled={busy || !knownScope || (editing && text.trim() === '')} onClick={approve}>Approve</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => { setEditing((v) => !v); }}>Edit</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={onReject}>Reject</Button>
        </>
      )}>
      {editing ? <PreferenceEditor label={`Edit ${proposal.name}`} value={text} onChange={setText} /> : null}
    </SettingsRow>
  );
}

function SkillRow({ skill, busy, onSave, onToggle, onRemove }: {
  skill: WorkingStyleSkillView; busy: boolean;
  onSave: (edits: Edits) => void; onToggle: () => void; onRemove: () => void;
}): React.JSX.Element {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(skill.preference);
  const scopeName = skill.scope === 'project' ? workspaces.find((w) => w.id === skill.scopeRef)?.name ?? 'Unavailable project' : 'Everywhere';
  return (
    <SettingsRow title={skill.preference}
      description={<>{scopeName} · applied {skill.appliedCount}×{skill.enabled ? '' : ' · Off'}</>}
      control={editing ? (
        <>
          <Button size="sm" variant="primary" disabled={busy || text.trim() === ''} onClick={() => { onSave({ preference: text.trim() }); setEditing(false); }}>Save</Button>
          <Button size="sm" variant="outline" onClick={() => { setText(skill.preference); setEditing(false); }}>Cancel</Button>
        </>
      ) : (
        <>
          <ScopeSelect label={`Scope for ${skill.name}`} value={skill.scope === 'project' ? skill.scopeRef : GLOBAL}
            onChange={(v) => { onSave(scopeEdits(v)); }} />
          <Button size="sm" variant="outline" disabled={busy} onClick={() => { setEditing(true); }}>Edit</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={onToggle}>{skill.enabled ? 'Turn off' : 'Turn on'}</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={onRemove}>Delete</Button>
        </>
      )}>
      {editing ? <PreferenceEditor label={`Edit ${skill.name}`} value={text} onChange={setText} /> : null}
    </SettingsRow>
  );
}

export function WorkingStylePanel(): React.JSX.Element {
  const noProjects = useWorkspaceStore((s) => !s.loading && s.workspaces.length === 0);
  const [proactive, setProactive] = useState(false);
  const [learningLlm, setLearningLlm] = useState(false);
  const [proposals, setProposals] = useState<WorkingStyleProposalView[]>([]);
  const [skills, setSkills] = useState<WorkingStyleSkillView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadProposals = useCallback(async () => {
    const [p, s] = await Promise.all([window.conductor.workingStyle.proposals(), window.conductor.workingStyle.skills()]);
    setProposals(p); setSkills(s);
  }, []);
  const refresh = useCallback(async () => {
    try {
      const config = await window.conductor.workingStyle.config();
      setProactive(config.proactiveMode); setLearningLlm(config.learningLlm);
      await loadProposals();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }, [loadProposals]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (busy) return;
    const timer = window.setInterval(() => { void refresh(); }, 5_000);
    return () => { window.clearInterval(timer); };
  }, [busy, refresh]);

  async function act(run: () => Promise<unknown>): Promise<void> {
    setError(null); setBusy(true);
    try {
      await run();
      await loadProposals();
    }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }
  const ws = (): typeof window.conductor.workingStyle => window.conductor.workingStyle;
  const empty = proposals.length === 0 && skills.length === 0;

  return (
    <SettingsSection title={<><SparklesIcon size={14} className="text-muted-foreground" />Working style</>}
      action={<><Badge tone={proactive ? 'success' : 'neutral'}>Proactive mode: {proactive ? 'On' : 'Off'}</Badge><Link to="/settings/proactive" className="text-xs text-muted-foreground hover:text-foreground">Settings</Link></>}>
      {error !== null ? <p role="alert" className="px-3 text-xs text-destructive-foreground sm:px-4">{error}</p> : null}

      {proposals.length > 0 ? (
        <>
          <h3 className="px-3 text-sm font-medium text-foreground sm:px-4">Proposed ({proposals.length})</h3>
          <SettingsGroup>
            {proposals.map((p) => (
              <ProposalRow key={p.id} proposal={p} busy={busy}
                onApprove={(edits) => { void act(() => ws().approve({ id: p.id, ...(edits !== undefined ? { edits } : {}) })); }}
                onReject={() => { void act(() => ws().reject(p.id)); }} />
            ))}
          </SettingsGroup>
        </>
      ) : null}

      {skills.length > 0 ? (
        <>
          <h3 className="px-3 text-sm font-medium text-foreground sm:px-4">Active ({skills.length})</h3>
          <SettingsGroup>
            {skills.map((s) => (
              <SkillRow key={s.skillId} skill={s} busy={busy}
                onSave={(edits) => { void act(() => ws().edit({ skillId: s.skillId, edits })); }}
                onToggle={() => { void act(() => ws().setEnabled(s.skillId, !s.enabled)); }}
                onRemove={() => { void act(() => ws().remove(s.skillId)); }} />
            ))}
          </SettingsGroup>
        </>
      ) : null}

      {empty ? (
        <SettingsGroup>
          <EmptyState title={!proactive ? 'Turn on Proactive mode in Settings to start' : !learningLlm ? 'Approve a Learning LLM to turn your answers into skills' : 'No working-style skills yet'}
            description={proactive && learningLlm ? 'As you work, agents can notice preferences or ask about them. Proposed skills will show up here.' : undefined} />
        </SettingsGroup>
      ) : proactive && !learningLlm ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">Approve a Learning LLM to turn your answers into skills</p>
      ) : null}

      {!empty && noProjects ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          <Link to="/settings/projects" className="underline underline-offset-2 hover:text-foreground">Add a project</Link> to limit where a skill applies.
        </p>
      ) : null}
    </SettingsSection>
  );
}
