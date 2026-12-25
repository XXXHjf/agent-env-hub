import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitMerge,
  Loader2,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  AppLanguage,
  SkillConflictCopy,
  SkillConflictInspectResult,
  SnapshotData,
} from '../../../shared/types';
import { inspectSkillConflict, resolveSkillConflict } from '../api/client';
import { t, type TranslationKey } from '../i18n/translations';

interface SkillConflictModalProps {
  skillName: string | null;
  initialKeepPath?: string;
  lang: AppLanguage;
  onResolved: (snapshot: SnapshotData) => void;
  onClose: () => void;
}

function locationBadgeKey(kind: SkillConflictCopy['locationKind']): TranslationKey {
  switch (kind) {
    case 'managed':
      return 'conflictLocationManaged';
    case 'shared-pool':
      return 'conflictLocationShared';
    case 'agent-private':
      return 'conflictLocationPrivate';
    default:
      return 'conflictLocationExternal';
  }
}

function formatDateTime(iso: string | undefined, lang: AppLanguage): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function SkillConflictModal({
  skillName,
  initialKeepPath,
  lang,
  onResolved,
  onClose,
}: SkillConflictModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  const onResolvedRef = useRef(onResolved);

  const [selectedKeepPath, setSelectedKeepPath] = useState<string | undefined>(initialKeepPath);
  const [inspectResult, setInspectResult] = useState<SkillConflictInspectResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    onResolvedRef.current = onResolved;
  }, [onResolved]);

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
      onCloseRef.current();
    };
    const handleCancel = (ev: Event) => {
      if (applying) ev.preventDefault();
    };
    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('cancel', handleCancel);
    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('cancel', handleCancel);
    };
  }, [applying]);

  useEffect(() => {
    setInspectResult(null);
    setError(null);
    setSelectedKeepPath(initialKeepPath);
  }, [skillName, initialKeepPath]);

  useEffect(() => {
    if (!skillName) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    inspectSkillConflict(skillName, selectedKeepPath)
      .then((res) => {
        if (cancelled) return;
        setInspectResult(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to inspect skill conflict');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [skillName, selectedKeepPath]);

  const activeKeepPath = inspectResult?.selectedKeepPath ?? selectedKeepPath;

  const handleResolve = async () => {
    if (!skillName || !activeKeepPath) return;
    setApplying(true);
    setError(null);
    try {
      const res = await resolveSkillConflict(skillName, activeKeepPath);
      onResolvedRef.current(res.snapshot);
      dialogRef.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve conflict');
    } finally {
      setApplying(false);
    }
  };

  const hasAnyDiff = inspectResult?.diffs.some((d) => d.changedFiles.length > 0) ?? false;

  return (
    <dialog ref={dialogRef} className="center-modal" aria-labelledby={titleId}>
      {skillName && (
        <>
          <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3.5">
            <h2 id={titleId} className="flex items-center gap-2 text-base font-semibold text-[var(--ink)]">
              <GitMerge className="h-4 w-4 text-[var(--accent)]" />
              {t(lang, 'conflictTitle', { name: skillName })}
            </h2>
            <button
              type="button"
              disabled={applying}
              onClick={() => dialogRef.current?.close()}
              aria-label={t(lang, 'closeBtn')}
              className="flex h-7 w-7 items-center justify-center rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-xs">
            {loading && !inspectResult && (
              <div className="flex items-center justify-center gap-2 py-8 text-[var(--ink-secondary)]">
                <Loader2 className="h-4 w-4 animate-spin loading-spinner text-[var(--accent)]" />
                <span>{t(lang, 'conflictLoading')}</span>
              </div>
            )}

            {error && (
              <div className="rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3 py-2 text-[var(--danger)]">
                {error}
              </div>
            )}

            {inspectResult && (
              <>
                <div className="flex items-start gap-2 rounded-md border border-[var(--ok)]/30 bg-[var(--ok-soft)] px-3 py-2 text-[var(--ok)]">
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{t(lang, 'backupNotice', { dir: inspectResult.backupDirPreview })}</span>
                </div>

                {/* Copies selector */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between gap-2 font-medium text-[var(--ink)]">
                    <span>{t(lang, 'conflictCopyHeading')}</span>
                    {loading && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin loading-spinner text-[var(--accent)]" />
                    )}
                  </div>

                  <div className="space-y-2">
                    {inspectResult.copies.map((copy) => {
                      const isSelected = copy.canonicalPath === activeKeepPath;
                      const isRecommended = copy.canonicalPath === inspectResult.recommendedKeepPath;
                      return (
                        <label
                          key={copy.canonicalPath}
                          className={`block rounded-lg border p-3 transition-colors cursor-pointer ${
                            isSelected
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                              : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <input
                              type="radio"
                              name="conflict-keep-path"
                              checked={isSelected}
                              disabled={applying}
                              onChange={() => setSelectedKeepPath(copy.canonicalPath)}
                              className="mt-0.5 shrink-0"
                            />
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink)]">
                                  {t(lang, locationBadgeKey(copy.locationKind))}
                                </span>
                                {isRecommended && (
                                  <span className="rounded bg-[var(--ok-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ok)]">
                                    {t(lang, 'conflictRecommendedBadge')}
                                  </span>
                                )}
                                <span className="text-[11px] text-[var(--ink-muted)]">
                                  {t(lang, 'conflictFilesLabel', { count: copy.fileCount })}
                                </span>
                                <span className="font-mono-data text-[10px] text-[var(--ink-muted)]">
                                  #{copy.contentHash}
                                </span>
                              </div>

                              <div className="font-mono-data break-all text-[11px] text-[var(--ink)]">
                                {copy.canonicalPath}
                              </div>

                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--ink-secondary)]">
                                <span>
                                  {t(lang, 'conflictUpdatedLabel')}{' '}
                                  <strong className="font-medium text-[var(--ink)]">
                                    {formatDateTime(copy.updatedAt, lang)}
                                  </strong>
                                </span>
                                <span className="flex flex-wrap items-center gap-1">
                                  <span>{t(lang, 'conflictMountsLabel')}</span>
                                  {copy.attachments.length === 0 ? (
                                    <span className="text-[var(--ink-muted)]">
                                      {t(lang, 'conflictMountsNone')}
                                    </span>
                                  ) : (
                                    copy.attachments.map((att) => (
                                      <span
                                        key={`${att.agentId}:${att.linkPath}`}
                                        className="rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--ink)]"
                                      >
                                        {att.agentName}
                                      </span>
                                    ))
                                  )}
                                </span>
                              </div>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </section>

                {/* Mount conflicts */}
                {inspectResult.mountConflicts.length > 0 && (
                  <section className="space-y-1.5 rounded-lg border border-[var(--warn)]/35 bg-[var(--warn-soft)] p-3">
                    <div className="flex items-center gap-1.5 font-medium text-[var(--warn)]">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>{t(lang, 'conflictMountIssuesHeading')}</span>
                    </div>
                    <ul className="space-y-1 text-[11px] text-[var(--ink-secondary)]">
                      {inspectResult.mountConflicts.map((mount) => (
                        <li key={mount.diagnosticId} className="font-mono-data break-all">
                          •{' '}
                          {mount.entryKind === 'symlink'
                            ? t(lang, 'conflictMountIssueLink', {
                                agent: mount.agentName,
                                target: mount.actualTarget ?? mount.entryPath,
                              })
                            : t(lang, 'conflictMountIssueDir', {
                                agent: mount.agentName,
                                entry: mount.entryPath,
                              })}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {/* Diffs */}
                <section className="space-y-2">
                  <div className="font-medium text-[var(--ink)]">
                    {t(lang, 'conflictDiffHeading')}
                  </div>

                  {inspectResult.diffs.length === 0 ? (
                    <div className="flex items-center gap-2 rounded-md border border-[var(--ok)]/30 bg-[var(--ok-soft)] px-3 py-2 text-[var(--ok)]">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>{t(lang, 'conflictMountOnlyNotice')}</span>
                    </div>
                  ) : !hasAnyDiff ? (
                    <div className="flex items-center gap-2 rounded-md border border-[var(--ok)]/30 bg-[var(--ok-soft)] px-3 py-2 text-[var(--ok)]">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>{t(lang, 'conflictNoDiff')}</span>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {inspectResult.diffs.map((diff) => (
                        <div
                          key={`${diff.fromPath}->${diff.toPath}`}
                          className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3"
                        >
                          <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                            {t(lang, 'conflictDiffPair', {
                              from: diff.fromLabel,
                              to: diff.toLabel,
                            })}
                          </div>
                          {diff.changedFiles.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {diff.changedFiles.map((cf) => (
                                <span
                                  key={cf.path}
                                  className="font-mono-data rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px]"
                                >
                                  [{cf.status}] {cf.path}
                                </span>
                              ))}
                            </div>
                          )}
                          {diff.unifiedDiff && (
                            <pre className="font-mono-data max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-[11px] leading-relaxed text-[var(--ink)]">
                              {diff.unifiedDiff}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>

          <footer className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
            <button
              type="button"
              autoFocus
              disabled={applying}
              onClick={() => dialogRef.current?.close()}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)] cursor-pointer disabled:opacity-50"
            >
              {t(lang, 'cancelBtn')}
            </button>
            {inspectResult && (
              <button
                type="button"
                disabled={applying || loading || !activeKeepPath}
                onClick={() => void handleResolve()}
                className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-60"
              >
                {applying
                  ? t(lang, 'executingBtn')
                  : t(
                      lang,
                      inspectResult.copies.length > 1
                        ? 'conflictApplyMerge'
                        : 'conflictApplyMount',
                    )}
              </button>
            )}
          </footer>
        </>
      )}
    </dialog>
  );
}
