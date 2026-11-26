import { useEffect, useId, useRef, useState } from 'react';
import { GitCompare, Loader2, ShieldAlert, X } from 'lucide-react';
import type { AppLanguage, SparseDiffResult } from '../../../shared/types';
import { applySparseUpdate, fetchSparseDiff, markSparseSynced } from '../api/client';
import { t } from '../i18n/translations';

interface SparseDiffModalProps {
  skillName: string | null;
  lang: AppLanguage;
  onConfirmedUpToDate?: (skillName: string, remoteCommit: string) => void;
  onUpdated: () => Promise<void>;
  onClose: () => void;
}

export function SparseDiffModal({
  skillName,
  lang,
  onConfirmedUpToDate,
  onUpdated,
  onClose,
}: SparseDiffModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [diffResult, setDiffResult] = useState<SparseDiffResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (skillName) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [skillName]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onClose]);

  useEffect(() => {
    if (!skillName) {
      setDiffResult(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDiffResult(null);
    fetchSparseDiff(skillName)
      .then((res) => {
        if (cancelled) return;
        setDiffResult(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to diff');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [skillName]);

  const handleApply = async () => {
    if (!skillName || !diffResult) return;
    setApplying(true);
    setError(null);
    try {
      if (diffResult.changedFiles.length === 0) {
        const { commit } = await markSparseSynced(skillName, diffResult.remoteCommit);
        onConfirmedUpToDate?.(skillName, commit);
      } else {
        await applySparseUpdate(skillName);
        await onUpdated();
      }
      dialogRef.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setApplying(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="center-modal"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {skillName && (
        <>
          <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3.5">
            <h2 id={titleId} className="flex items-center gap-2 text-base font-semibold text-[var(--ink)]">
              <GitCompare className="h-4 w-4 text-[var(--accent)]" />
              {t(lang, 'sparseDiffTitle', { name: skillName })}
            </h2>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label={t(lang, 'closeBtn')}
              className="flex h-7 w-7 items-center justify-center rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3 text-xs">
            {loading && (
              <div className="flex items-center gap-2 text-[var(--ink-secondary)] py-6 justify-center">
                <Loader2 className="h-4 w-4 animate-spin loading-spinner text-[var(--accent)]" />
                <span>{t(lang, 'checkingUpdates')}</span>
              </div>
            )}

            {error && (
              <div className="rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3 py-2 text-[var(--danger)]">
                {error}
              </div>
            )}

            {diffResult && (
              <>
                <div className="space-y-1 text-[var(--ink-secondary)]">
                  <div className="font-mono-data break-all text-[var(--ink)]">{diffResult.repoUrl}</div>
                  <div>
                    {t(lang, 'sparseBranchPath', {
                      branch: diffResult.branch,
                      subPath: diffResult.subPath || '/',
                    })}{' '}
                    · <code className="font-mono-data">{diffResult.remoteCommit.slice(0, 8)}</code>
                  </div>
                </div>

                {diffResult.changedFiles.length === 0 ? (
                  <div className="rounded-md border border-[var(--ok)]/30 bg-[var(--ok-soft)] px-3 py-2 text-[var(--ok)]">
                    {t(lang, 'sparseNoChanges')}
                  </div>
                ) : (
                  <>
                    <div className="flex items-start gap-2 rounded-md border border-[var(--ok)]/30 bg-[var(--ok-soft)] px-3 py-2 text-[var(--ok)]">
                      <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{t(lang, 'backupNotice', { dir: '~/.agent-env-hub/backups' })}</span>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {diffResult.changedFiles.map((cf) => (
                        <span
                          key={cf.path}
                          className="font-mono-data rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px]"
                        >
                          [{cf.status}] {cf.path}
                        </span>
                      ))}
                    </div>

                    <pre className="font-mono-data max-h-72 overflow-auto rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-[11px] leading-relaxed text-[var(--ink)]">
                      {diffResult.unifiedDiff}
                    </pre>
                  </>
                )}
              </>
            )}
          </div>

          <footer className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
            <button
              type="button"
              autoFocus
              disabled={applying}
              onClick={() => dialogRef.current?.close()}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              {t(lang, 'cancelBtn')}
            </button>
            {diffResult && (
              <button
                type="button"
                disabled={applying}
                onClick={handleApply}
                className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-60"
              >
                {applying ? t(lang, 'executingBtn')
                  : t(lang, diffResult.changedFiles.length ? 'sparseApplyBtn' : 'markSparseSynced')}
              </button>
            )}
          </footer>
        </>
      )}
    </dialog>
  );
}
