import { useEffect, useState } from 'react';
import { ArrowUpRight, Copy, FolderOpen } from 'lucide-react';
import type { AppLanguage } from '../../../shared/types';
import { revealPath } from '../api/client';
import { t } from '../i18n/translations';

export const actionClass = 'inline-flex min-h-6 items-center gap-1.5 rounded border border-[var(--border)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--surface-subtle)] cursor-pointer';

export function ExternalAction({ href, label }: { href: string; label: string }) {
  return (
    <a className={actionClass} href={href} target="_blank" rel="noreferrer">
      {label}
      <ArrowUpRight aria-hidden="true" className="h-3 w-3 shrink-0" />
    </a>
  );
}

export function CopyAction({ command, label, lang }: { command: string; label: string; lang: AppLanguage }) {
  const [result, setResult] = useState<{ ok: boolean }>();
  useEffect(() => {
    if (!result?.ok) return;
    const timer = setTimeout(() => setResult(undefined), 1800);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setResult({ ok: true });
    } catch {
      setResult({ ok: false });
    }
  }

  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
      <button type="button" className={actionClass} title={command} onClick={() => void copy()}>
        <Copy aria-hidden="true" className="h-3 w-3 shrink-0" />
        {label}
      </button>
      <span role="status" className="text-[11px] text-[var(--ink-secondary)]">
        {result?.ok === true ? t(lang, 'copied') : result?.ok === false ? t(lang, 'copyFailed') : ''}
      </span>
      {result?.ok === false && <code className="font-mono-data break-all text-[11px] select-all">{command}</code>}
    </span>
  );
}

export function RevealAction({ kind, id, lang }: { kind: 'agent' | 'skill' | 'backup'; id: string; lang: AppLanguage }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function reveal() {
    setBusy(true);
    setNotice('');
    try {
      const result = await revealPath(kind, id);
      if (result.demoMode) setNotice(t(lang, 'demoBadge'));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t(lang, 'openFolderFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
      <button type="button" disabled={busy} className={actionClass} onClick={() => void reveal()}>
        <FolderOpen aria-hidden="true" className="h-3 w-3 shrink-0" />
        {busy ? t(lang, 'openingFolder') : t(lang, 'openFolder')}
      </button>
      <span className="text-[11px] text-[var(--ink-secondary)]" role="status">{notice}</span>
    </span>
  );
}
