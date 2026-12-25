import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpCircle, CheckCircle2, Loader2, Terminal, X, XCircle } from 'lucide-react';
import type { AppLanguage, ManagedSyncCandidate, SnapshotData } from '../../../shared/types';
import { resolveSkillConflict, runGlobalSkillUpdate } from '../api/client';
import { t } from '../i18n/translations';

interface LiveLogModalProps {
  open: boolean;
  lang: AppLanguage;
  onFinished: (snapshot?: SnapshotData) => void;
  onOpenConflict: (skillName: string, preferredKeepPath?: string) => void;
  onSyncedSnapshot: (snapshot: SnapshotData) => void;
  onClose: () => void;
}

export function LiveLogModal({
  open,
  lang,
  onFinished,
  onOpenConflict,
  onSyncedSnapshot,
  onClose,
}: LiveLogModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const logRef = useRef<HTMLPreElement>(null);
  const onFinishedRef = useRef(onFinished);
  const onOpenConflictRef = useRef(onOpenConflict);
  const onSyncedSnapshotRef = useRef(onSyncedSnapshot);
  const onCloseRef = useRef(onClose);
  const [lines, setLines] = useState<string[]>([]);
  const [status, setStatus] = useState<'running' | 'success' | 'error'>('running');
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [syncCandidates, setSyncCandidates] = useState<ManagedSyncCandidate[]>([]);
  const [syncingSkill, setSyncingSkill] = useState<string | null>(null);
  const [syncedSkills, setSyncedSkills] = useState<Record<string, boolean>>({});
  const [syncError, setSyncError] = useState<string | null>(null);

  useEffect(() => {
    onFinishedRef.current = onFinished;
  }, [onFinished]);

  useEffect(() => {
    onOpenConflictRef.current = onOpenConflict;
  }, [onOpenConflict]);

  useEffect(() => {
    onSyncedSnapshotRef.current = onSyncedSnapshot;
  }, [onSyncedSnapshot]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      onCloseRef.current();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, []);

  useEffect(() => {
    const pre = logRef.current;
    if (pre) pre.scrollTop = pre.scrollHeight;
  }, [lines]);

  useEffect(() => {
    if (!open) return;
    setLines([]);
    setStatus('running');
    setExitCode(null);
    setErrorMessage(null);
    setSyncCandidates([]);
    setSyncingSkill(null);
    setSyncedSkills({});
    setSyncError(null);

    const controller = new AbortController();
    let active = true;
    let completed = false;

    void runGlobalSkillUpdate(
      (line) => {
        if (!active) return;
        setLines((prev) => [...prev.slice(-499), line]);
      },
      controller.signal,
    )
      .then((result) => {
        completed = true;
        if (!active) return;
        setExitCode(result.code);
        setSyncCandidates(result.syncCandidates ?? []);
        if (result.code === 0) {
          setStatus('success');
          onFinishedRef.current(result.snapshot);
        } else {
          setErrorMessage(result.error ?? null);
          setStatus('error');
          if (result.snapshot) onFinishedRef.current(result.snapshot);
        }
      })
      .catch((err: unknown) => {
        completed = true;
        if (!active || controller.signal.aborted) return;
        setExitCode(1);
        setErrorMessage(err instanceof Error ? err.message : null);
        setStatus('error');
      });

    return () => {
      active = false;
      if (!completed) controller.abort();
    };
  }, [open]);

  return (
    <dialog ref={dialogRef} className="center-modal" aria-labelledby={titleId}>
      {open && (
        <>
          <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3.5">
            <h2 id={titleId} className="flex items-center gap-2 text-base font-semibold text-[var(--ink)]">
              <Terminal className="h-4 w-4 text-[var(--accent)]" />
              {t(lang, 'liveUpdateTitle')}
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

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-medium">
              {status === 'running' && (
                <>
                  <Loader2 className="h-4 w-4 animate-spin loading-spinner text-[var(--accent)]" />
                  <span className="text-[var(--ink-secondary)]">{t(lang, 'liveUpdating')}</span>
                </>
              )}
              {status === 'success' && (
                <>
                  <CheckCircle2 className="h-4 w-4 text-[var(--ok)]" />
                  <span className="text-[var(--ok)]">{t(lang, 'liveUpdateSuccess')}</span>
                </>
              )}
              {status === 'error' && (
                <>
                  <XCircle className="h-4 w-4 text-[var(--danger)]" />
                  <span className="text-[var(--danger)]">
                    {errorMessage ?? t(lang, 'liveUpdateFailed', { code: exitCode ?? 1 })}
                  </span>
                </>
              )}
            </div>

            <pre
              ref={logRef}
              className="font-mono-data min-h-[200px] max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5 text-[11px] leading-relaxed text-[var(--ink)]"
            >
              {lines.length > 0 ? lines.join('\n') : '…'}
            </pre>

            {syncCandidates.length > 0 && (
              <section className="space-y-2.5 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] p-3.5 text-xs">
                <div className="flex items-center gap-2 font-medium text-[var(--accent)]">
                  <ArrowUpCircle className="h-4 w-4 shrink-0" />
                  <span>{t(lang, 'liveSyncBannerTitle')}</span>
                </div>
                <p className="text-[11px] text-[var(--ink-secondary)]">
                  {t(lang, 'liveSyncBannerDesc')}
                </p>
                {syncError && (
                  <div className="rounded border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-2.5 py-1.5 text-[11px] text-[var(--danger)]">
                    {syncError}
                  </div>
                )}
                <ul className="space-y-2">
                  {syncCandidates.map((candidate) => {
                    const isSynced = Boolean(syncedSkills[candidate.skillName]);
                    const isSyncing = syncingSkill === candidate.skillName;
                    const isExternalNewer =
                      candidate.hasContentDiff &&
                      Boolean(candidate.externalUpdatedAt) &&
                      (!candidate.managedUpdatedAt || candidate.externalUpdatedAt! > candidate.managedUpdatedAt);
                    return (
                      <li
                        key={candidate.skillName}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono-data font-semibold text-[var(--ink)]">
                              {candidate.skillName}
                            </span>
                            {isSynced ? (
                              <span className="rounded bg-[var(--ok-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ok)]">
                                {t(lang, 'liveSyncDoneBadge')}
                              </span>
                            ) : !candidate.hasContentDiff ? (
                              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-muted)]">
                                {t(lang, 'liveSyncIdenticalBadge')}
                              </span>
                            ) : !isExternalNewer ? (
                              <span className="rounded bg-[var(--warn-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warn)]">
                                {t(lang, 'liveSyncExternalOlderBadge')}
                              </span>
                            ) : null}
                          </div>
                          <div className="font-mono-data truncate text-[10px] text-[var(--ink-muted)]">
                            {candidate.externalPath} → {candidate.managedPath}
                          </div>
                        </div>

                        {!isSynced && (
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(syncingSkill)}
                              onClick={() => {
                                dialogRef.current?.close();
                                onOpenConflictRef.current(
                                  candidate.skillName,
                                  isExternalNewer ? candidate.externalPath : candidate.managedPath,
                                );
                              }}
                              className="rounded border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer disabled:opacity-50"
                            >
                              {t(lang, 'liveSyncInspectBtn')}
                            </button>
                            {isExternalNewer && (
                              <button
                                type="button"
                                disabled={Boolean(syncingSkill)}
                                onClick={() => {
                                  setSyncingSkill(candidate.skillName);
                                  setSyncError(null);
                                  void resolveSkillConflict(candidate.skillName, candidate.externalPath)
                                    .then((res) => {
                                      setSyncedSkills((prev) => ({ ...prev, [candidate.skillName]: true }));
                                      onSyncedSnapshotRef.current(res.snapshot);
                                    })
                                    .catch((err: unknown) => {
                                      setSyncError(err instanceof Error ? err.message : 'Sync failed');
                                    })
                                    .finally(() => {
                                      setSyncingSkill(null);
                                    });
                                }}
                                className="rounded bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-60"
                              >
                                {isSyncing ? t(lang, 'liveSyncingBtn') : t(lang, 'liveSyncQuickBtn')}
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>

          <footer className="flex justify-end border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
            <button
              type="button"
              autoFocus
              onClick={() => dialogRef.current?.close()}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              {t(lang, 'closeBtn')}
            </button>
          </footer>
        </>
      )}
    </dialog>
  );
}
