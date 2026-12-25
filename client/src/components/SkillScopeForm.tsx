import { useState } from 'react';
import type { AgentDetection, AppLanguage, ManagedScope, SkillRecord } from '../../../shared/types';

interface Props {
  skill: SkillRecord;
  agents: AgentDetection[];
  lang: AppLanguage;
  onSave: (scope: ManagedScope) => Promise<void>;
}

export function SkillScopeForm({ skill, agents, lang, onSave }: Props) {
  const zh = lang === 'zh';
  const [global, setGlobal] = useState(skill.managedScope?.mode === 'global');
  const [selected, setSelected] = useState<string[]>(skill.managedScope?.mode === 'selected'
    ? skill.managedScope.agentIds : skill.attachments.filter(a => !a.broken && !a.disabledByConfig).map(a => a.agentId));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const ids = agents.map(a => a.id);
  const title = skill.managedScope ? (zh ? '保存适用范围' : 'Save scope') : (zh ? '迁入管理' : 'Migrate to Hub');
  return <form onSubmit={async event => {
    event.preventDefault();
    if (!skill.managedScope && !global && !selected.length) {
      setMessage(zh ? '请选择至少一个 Agent。' : 'Select at least one agent.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      await onSave(global ? { mode: 'global' } : { mode: 'selected', agentIds: selected });
      setMessage(zh ? '适用范围已保存。' : 'Scope saved.');
    } catch (err) { setMessage(String(err instanceof Error ? err.message : err)); }
    finally { setBusy(false); }
  }}>
    <fieldset disabled={busy} className="space-y-2">
      <legend className="font-medium">{zh ? '适用范围' : 'Agent access'}</legend>
      <label className="flex items-center gap-2">
        <input name="global" type="checkbox" checked={global} onChange={e => {
          setGlobal(e.target.checked);
          setSelected(e.target.checked ? ids : []);
        }} />
        {zh ? '全选（全局，含以后检测到的 Agent）' : 'Select all (global, including future agents)'}
      </label>
      <div className="flex flex-wrap gap-x-4 gap-y-2">{agents.map(a =>
        <label className="flex items-center gap-1" key={a.id}>
          <input name="agents" value={a.id} type="checkbox" checked={global || selected.includes(a.id)}
            onChange={e => {
              const current = global ? ids : selected;
              const next = e.target.checked ? [...current, a.id] : current.filter(id => id !== a.id);
              setSelected(next);
              setGlobal(ids.every(id => next.includes(id)));
            }} />{a.name}
        </label>)}</div>
      {!skill.managedScope && <p>{zh ? '迁入后，原目录会移至' : 'Migration moves the original directory to'} <code>~/.agent-env-hub/skills/</code></p>}
      <button type="submit" className="rounded border border-[var(--accent)] px-3 py-1 text-[var(--accent)]">{title}</button>
    </fieldset>
    <p role="status">{message}</p>
  </form>;
}
