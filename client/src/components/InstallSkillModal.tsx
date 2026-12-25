import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Plus, Terminal, X } from 'lucide-react';
import { SKILLS_CLI_AGENTS } from '../../../shared/github';
import type { AgentDetection, AppLanguage, SkillInstallRequest, SnapshotData } from '../../../shared/types';
import { installSkill } from '../api/client';
import { t } from '../i18n/translations';

interface InstallSkillModalProps {
  agents: AgentDetection[];
  lang: AppLanguage;
  onInstalled: (snapshot: SnapshotData) => void;
  onClose: () => void;
}

const inputClass = 'mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono-data text-xs text-[var(--ink)]';

export function InstallSkillModal({ agents, lang, onInstalled, onClose }: InstallSkillModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const logPane = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const statusId = useId();
  const [mode, setMode] = useState<SkillInstallRequest['mode']>('github');
  const [repository, setRepository] = useState('');
  const [skill, setSkill] = useState('');
  const [branch, setBranch] = useState('');
  const [subPath, setSubPath] = useState('');
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState('');
  const targets = agents.filter(({ id }) => mode === 'sparse' || Object.hasOwn(SKILLS_CLI_AGENTS, id));

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  useEffect(() => {
    const pane = logPane.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [lines]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running || installed) return;
    setError('');
    setLines([]);
    setRunning(true);
    try {
      const result = await installSkill(
        { mode, repository, skill, branch, subPath, agentIds: targets.filter(({ id }) => agentIds.includes(id)).map(({ id }) => id) },
        (line) => setLines((prev) => [...prev.slice(-299), line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')]),
      );
      if (result.snapshot) onInstalled(result.snapshot);
      if (result.code !== 0) throw new Error(result.error ?? t(lang, 'installFailed'));
      setInstalled(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t(lang, 'installFailed'));
    } finally {
      setRunning(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="center-modal"
      aria-labelledby={titleId}
      aria-describedby={statusId}
      onClose={onClose}
      onCancel={(event) => { if (running) event.preventDefault(); }}
    >
      <form onSubmit={(event) => void submit(event)}>
        <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
          <h2 id={titleId} className="flex items-center gap-2 font-semibold text-[var(--ink)]">
            <Plus aria-hidden="true" className="h-4 w-4 text-[var(--accent)]" />
            {t(lang, 'installSkill')}
          </h2>
          <button type="button" aria-label={t(lang, 'installClose')} disabled={running} onClick={() => dialog.current?.close()}
            className="rounded-md p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </header>
        <div className="space-y-4 px-5 py-4 text-xs">
          <fieldset disabled={running || installed} className="space-y-3">
            <div className="flex flex-wrap gap-3">
              {(['github', 'sparse'] as const).map((option) => (
                <label key={option} className="inline-flex items-center gap-1.5">
                  <input type="radio" name="install-mode" checked={mode === option} onChange={() => setMode(option)} />
                  {t(lang, option === 'github' ? 'installViaCli' : 'installViaSparse')}
                </label>
              ))}
            </div>
            <label className="block">
              {t(lang, 'installRepository')}
              <input autoFocus required value={repository} onChange={(event) => setRepository(event.target.value)}
                placeholder="owner/repo" autoComplete="off" spellCheck={false} className={inputClass} />
            </label>
            {mode === 'github' ? (
              <label className="block">
                {t(lang, 'installSkillName')}
                <input value={skill} onChange={(event) => setSkill(event.target.value)} placeholder="skill-name"
                  spellCheck={false} className={inputClass} />
                <span className="mt-1 block text-[var(--ink-secondary)]">{t(lang, 'installAllHint')}</span>
              </label>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  {t(lang, 'installBranch')}
                  <input value={branch} onChange={(event) => setBranch(event.target.value)}
                    placeholder="main" spellCheck={false} className={inputClass} />
                </label>
                <label className="block">
                  {t(lang, 'installSubPath')}
                  <input value={subPath} onChange={(event) => setSubPath(event.target.value)}
                    placeholder="skills/example" spellCheck={false} className={inputClass} />
                </label>
              </div>
            )}
            <fieldset className="space-y-2">
              <legend className="font-medium">{t(lang, 'installTargets')}</legend>
              <div className="flex flex-wrap gap-2">
                {targets.map((agent) => (
                  <label key={agent.id} className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] px-2 py-1">
                    <input type="checkbox" checked={agentIds.includes(agent.id)}
                      onChange={(event) => setAgentIds(event.target.checked ? [...agentIds, agent.id] : agentIds.filter((id) => id !== agent.id))} />
                    {agent.name}
                  </label>
                ))}
              </div>
              <p className="text-[var(--ink-secondary)]">{mode === 'github' ? t(lang, 'installSharedOnly') : lang === 'zh' ? '不勾选时仅存入 Hub；全选后也会应用到以后检测到的 Agent。' : 'Select none for Hub storage only, or all to include future agents.'}</p>
            </fieldset>
          </fieldset>

          {(running || lines.length > 0) && (
            <div>
              <div className="mb-1 flex items-center gap-1.5 text-[var(--ink-secondary)]">
                <Terminal aria-hidden="true" className="h-3.5 w-3.5" />
                {t(lang, 'installLog')}
              </div>
              <div ref={logPane} role="log" aria-label={t(lang, 'installLog')} tabIndex={0}
                className="font-mono-data max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-md border border-[var(--border)] bg-[var(--canvas)] p-2.5 text-[11px]">
                {lines.map((line, index) => <div key={index}>{line}</div>)}
              </div>
            </div>
          )}
          <div id={statusId} role="status">
            {error ? <p className="text-[var(--danger)]">{error}</p>
              : installed ? <p className="text-[var(--ok)]">{t(lang, 'installComplete')}</p>
              : running ? <p>{t(lang, 'installRunning')}</p> : null}
          </div>
        </div>
        <footer className="flex flex-wrap justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3 text-xs">
          <button type="button" disabled={running} onClick={() => dialog.current?.close()}
            className="rounded-md border border-[var(--border)] px-3.5 py-1.5 hover:bg-[var(--surface-hover)] disabled:opacity-50">
            {t(lang, installed ? 'installClose' : 'cancelBtn')}
          </button>
          {!installed && (
            <button type="submit" disabled={running} className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50">
              {t(lang, running ? 'installRunning' : 'installSkill')}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
