import { useState } from 'react';
import { ACCOUNT_KINDS, accountAdapterId, argProblem, formatEnvLines, parseEnvLines, type AccountKind, type AgentAccount } from '@shared/agent-accounts';
import { Button } from '../ui/primitives';
import { errorText } from '../desk/controls';

/** Saved Claude Code / Codex accounts with Sign in, Edit and Remove. */
export function AgentAccountList({ accounts, onChange, onEdit, blocked }: {
  accounts: AgentAccount[]; onChange: (next: AgentAccount[]) => void; onEdit: (account: AgentAccount) => void; blocked: (adapterId: string) => string | undefined;
}): React.JSX.Element | null {
  const [message, setMessage] = useState('');
  if (accounts.length === 0) return null;
  return <div className="my-2 flex flex-col gap-1">
    {accounts.map((a) => {
      const reason = blocked(accountAdapterId(a));
      return <div key={a.id} className="flex items-center gap-2">
        <strong>{a.name}</strong>
        <span className="flex-1 truncate text-muted-foreground" title={a.configDir}>{ACCOUNT_KINDS[a.kind].label} · {accountAdapterId(a)}{reason ? ' · ' + reason : ''}</span>
        <Button size="xs" variant="ghost" onClick={() => void window.conductor.desk.accountLogin(a.id)
          .then((command) => setMessage('Finish signing in in Terminal. It runs: ' + command)).catch((e: unknown) => setMessage(errorText(e)))}>Sign in</Button>
        <Button size="xs" variant="ghost" onClick={() => onEdit(a)}>Edit</Button>
        <Button size="xs" variant="ghost" onClick={() => {
          if (confirm('Remove ' + a.name + '? Its configuration folder and sign-in stay on this Mac.')) void window.conductor.desk.accounts({ op: 'remove', id: a.id }).then(onChange).catch((e: unknown) => setMessage(errorText(e)));
        }}>Remove</Button>
      </div>;
    })}
    {message && <p role="status" className="text-muted-foreground">{message}</p>}
  </div>;
}

/** Add or edit a Claude Code / Codex account profile. */
export function AgentAccountForm({ kind, editing, onSaved, onCancel }: {
  kind: AccountKind; editing?: AgentAccount; onSaved: (next: AgentAccount[]) => void; onCancel?: () => void;
}): React.JSX.Element {
  const [name, setName] = useState(editing?.name ?? '');
  const [configDir, setConfigDir] = useState(editing?.configDir ?? '');
  const [envText, setEnvText] = useState(editing ? formatEnvLines(editing.env) : '');
  const [argsText, setArgsText] = useState(editing ? editing.args.join('\n') : '');
  const [error, setError] = useState('');
  const spec = ACCOUNT_KINDS[editing?.kind ?? kind];
  const parsedEnv = parseEnvLines(envText);
  const args = argsText.split('\n').map((a) => a.trim()).filter(Boolean);
  const problems = [...parsedEnv.errors, ...args.flatMap((a) => argProblem(a) ?? [])];
  function save(): void {
    const account = { kind: editing?.kind ?? kind, name: name.trim(), configDir: configDir.trim(), env: parsedEnv.env, args };
    const request = editing ? window.conductor.desk.accounts({ op: 'update', id: editing.id, account }) : window.conductor.desk.accounts({ op: 'add', account });
    void request.then((list) => { setError(''); onSaved(list); }).catch((e: unknown) => setError(errorText(e)));
  }
  return <div className="flex flex-col gap-2">
    <p className="text-muted-foreground">Runs {spec.command} with its own {spec.configVar} folder, so it can sign in to a different account. It is used only when you pick it in the composer and never takes over from other agents.</p>
    <input className="desk-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Display name, such as Work" aria-label="Account name" />
    <div className="flex items-center gap-2">
      <input className="desk-input flex-1" value={configDir} onChange={(e) => setConfigDir(e.target.value)} aria-label={spec.configVar + ' folder'} placeholder={`${spec.configVar} folder (default: a new folder in Conductor's data)`} />
      <Button variant="outline" size="sm" onClick={() => void window.conductor.system.pickDirectory({ title: 'Select account folder' }).then((p) => { if (p) setConfigDir(p); }).catch((e: unknown) => setError(errorText(e)))}>Browse</Button>
    </div>
    <textarea className="desk-input font-mono" value={envText} onChange={(e) => setEnvText(e.target.value)} aria-label="Environment overrides" placeholder={'Environment overrides, one KEY=VALUE per line\n(PATH and HOME cannot be changed)'} />
    <textarea className="desk-input font-mono" value={argsText} onChange={(e) => setArgsText(e.target.value)} aria-label="Extra launch arguments" placeholder="Optional extra launch arguments, one per line" />
    {problems.length > 0 && <p role="alert" className="text-warning">{problems.join('. ')}</p>}
    {error && <p role="alert" className="text-warning">{error}</p>}
    <div className="flex gap-2">
      <Button variant="outline" disabled={!name.trim() || problems.length > 0} onClick={save}>{editing ? 'Save account' : 'Add account'}</Button>
      {onCancel && <Button variant="ghost" onClick={onCancel}>Cancel</Button>}
    </div>
    <p className="text-muted-foreground">After adding it, choose Sign in, then allow the account to receive context in Execution &amp; data.</p>
  </div>;
}
