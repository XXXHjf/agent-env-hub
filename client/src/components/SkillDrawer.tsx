import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  FileText,
  Folder,
  GitCommitHorizontal,
  GitCompare,
  Link2,
  X,
} from 'lucide-react';
import { marked } from 'marked';
import type {
  AgentDetection,
  ManagedScope,
  AppLanguage,
  SkillDocResponse,
  SkillRecord,
  SkillUpdateStatus,
  SparseSourceConfig,
} from '../../../shared/types';
import { fetchSkillDoc } from '../api/client';
import { SkillScopeForm } from './SkillScopeForm';
import { RevealAction } from './ActionControls';
import { UpstreamLinks } from './UpstreamLinks';
import { formatDiagnosticMessage, t } from '../i18n/translations';
import { safeSetHTML } from '../utils/sanitize';

interface SkillDrawerProps {
  skill: SkillRecord | null;
  agents: AgentDetection[];
  lang: AppLanguage;
  sparse?: SparseSourceConfig;
  remoteStatus?: SkillUpdateStatus;
  onSaveScope?: (skill: SkillRecord, scope: ManagedScope) => Promise<void>;
  onToggleMount: (skill: SkillRecord, agentId: string, enable: boolean) => void;
  onOpenSparseDiff: (skillName: string) => void;
  onBindSparseSkill: (skillName: string) => void;
  onClose: () => void;
}

function formatDate(iso: string | undefined, lang: AppLanguage): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function SkillDrawer({
  skill,
  agents,
  lang,
  sparse,
  remoteStatus,
  onSaveScope,
  onToggleMount,
  onOpenSparseDiff,
  onBindSparseSkill,
  onClose,
}: SkillDrawerProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  const [doc, setDoc] = useState<SkillDocResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [copiedPath, setCopiedPath] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (skill) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [skill]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    let cleanupFallback: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const rect = dialog.getBoundingClientRect();
        return (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        );
      };
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e) && dialog.open) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      cleanupFallback = () => {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      cleanupFallback?.();
    };
  }, [onClose]);

  useEffect(() => {
    if (!skill) {
      setDoc(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDoc(null);
    setViewMode('rendered');

    fetchSkillDoc(skill.id)
      .then((res) => {
        if (!cancelled) setDoc(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t(lang, 'docLoadFailed'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [skill, lang]);

  useEffect(() => {
    if (viewMode !== 'rendered' || !doc || !previewRef.current) return;
    let cancelled = false;
    const html = marked.parse(doc.bodyMarkdown, { async: false }) as string;
    void safeSetHTML(previewRef.current, html).catch(() => {
      if (!cancelled && previewRef.current) {
        previewRef.current.textContent = doc.bodyMarkdown;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [doc, viewMode]);

  const handleCopyPath = async () => {
    if (!skill) return;
    try {
      await navigator.clipboard.writeText(skill.canonicalPath);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const modeLabel = (mode: string) => {
    if (mode === 'junction') return t(lang, 'modeJunction');
    if (mode === 'symlink') return t(lang, 'modeSymlink');
    if (mode === 'directory') return t(lang, 'modeDirectory');
    if (mode === 'native') return t(lang, 'modeNative');
    if (mode === 'manifest') return t(lang, 'modeManifest');
    return mode;
  };

  const isSparseMapped = Boolean(sparse?.repoUrl && skill?.lock?.sourceType !== 'github');
  const sourceCommit = isSparseMapped ? remoteStatus?.localCommit ?? sparse?.trackedCommit : skill?.lock?.commit;

  return (
    <dialog
      ref={dialogRef}
      className="skill-drawer"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {skill && (
        <>
          <header className="flex items-start justify-between gap-4 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-6 py-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={titleId} className="text-lg font-semibold text-[var(--ink)]">
                  {skill.displayName}
                </h2>
                {skill.displayName !== skill.name && (
                  <span className="font-mono-data rounded bg-[var(--surface)] px-1.5 py-0.5 text-xs text-[var(--ink-muted)] border border-[var(--border)]">
                    {skill.name}
                  </span>
                )}
              </div>
              {skill.description && (
                <p className="mt-1 text-xs text-[var(--ink-secondary)] leading-relaxed">
                  {skill.description}
                </p>
              )}
              <div className="mt-2">
                <UpstreamLinks skill={skill} sparse={sparse} status={remoteStatus} lang={lang} />
              </div>
            </div>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label={t(lang, 'closeDrawerAria')}
              autoFocus
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          {/* Metadata strip */}
          <section className="border-b border-[var(--border)] bg-[var(--surface)] px-6 py-3.5 text-xs space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[var(--ink-muted)] shrink-0">{t(lang, 'canonicalPath')}</span>
              <code className="font-mono-data break-all rounded bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] text-[var(--ink)]">
                {skill.canonicalPath}
              </code>
              <button
                type="button"
                onClick={handleCopyPath}
                className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
              >
                {copiedPath ? <Check className="h-3 w-3 text-[var(--ok)]" /> : <Copy className="h-3 w-3" />}
                {copiedPath ? t(lang, 'copied') : t(lang, 'copyPath')}
              </button>
              <RevealAction kind="skill" id={skill.id} lang={lang} />
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[var(--ink-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <Folder className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                {t(lang, 'fileCount')} <strong className="font-medium text-[var(--ink)]">{skill.fileCount}</strong>
              </span>
              <span>
                {t(lang, 'contentHash')} <code className="font-mono-data text-[11px]">{skill.contentHash}</code>
              </span>
              {(skill.lock || isSparseMapped) && (
                <>
                  <span>
                    {t(lang, 'sourceLabel')}{' '}
                    <strong className="font-medium text-[var(--ink)]">
                      {skill.lock?.sourceType === 'github'
                        ? skill.lock.source
                        : isSparseMapped || skill.lock?.sourceType === 'local'
                          ? t(lang, 'sourceLocalLabel')
                          : skill.lock?.source || '—'}
                    </strong>
                  </span>
                  {sourceCommit && (
                    <span className="inline-flex items-center gap-1">
                      <GitCommitHorizontal className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                      <code className="font-mono-data text-[11px]">{sourceCommit.slice(0, 8)}</code>
                    </span>
                  )}
                  {skill.lock?.installedAt && <span>{t(lang, 'installedAt')} {formatDate(skill.lock.installedAt, lang)}</span>}
                  {(sparse?.updatedAt || skill.lock?.updatedAt) && (
                    <span>{t(lang, 'updatedAt')} {formatDate(sparse?.updatedAt ?? skill.lock?.updatedAt, lang)}</span>
                  )}
                </>
              )}
            </div>

            {/* Sparse upstream quick action */}
            {(isSparseMapped || skill.lock?.sourceType === 'local') && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {isSparseMapped ? (
                  <button
                    type="button"
                    onClick={() => onOpenSparseDiff(skill.name)}
                    className="inline-flex items-center gap-1.5 rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    <GitCompare className="h-3.5 w-3.5" />
                    {t(lang, 'viewSparseDiff')}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      dialogRef.current?.close();
                      onBindSparseSkill(skill.name);
                    }}
                    className="inline-flex items-center gap-1.5 rounded border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    {t(lang, 'bindUpstream')}
                  </button>
                )}
              </div>
            )}

            {onSaveScope && skill.scope !== 'system' && skill.hasSkillMd && (
              <SkillScopeForm key={skill.id} skill={skill} agents={agents} lang={lang}
                onSave={scope => onSaveScope(skill, scope)} />
            )}
            {/* Legacy mounts for skills outside Hub management. */}
            {!skill.managedScope && skill.scope !== 'system' && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[var(--ink-muted)] mr-1">{t(lang, 'mountManageTitle')}</span>
                {agents.map((ag) => {
                  const att = skill.attachments.find((a) => a.agentId === ag.id && !a.broken);
                  const mounted = Boolean(att);
                  const isDirectoryLocked = att?.mode === 'directory' || att?.mode === 'manifest';
                  const canToggle = !isDirectoryLocked && (skill.inSharedPool || ag.id !== 'codex');

                  return (
                    <button
                      key={ag.id}
                      type="button"
                      disabled={!canToggle}
                      title={mounted ? t(lang, 'mountActionDisable') : t(lang, 'mountActionEnable')}
                      onClick={() => onToggleMount(skill, ag.id, !mounted)}
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium border ${
                        mounted
                          ? 'border-[var(--ok)]/35 bg-[var(--ok-soft)] text-[var(--ok)]'
                          : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                      } ${canToggle ? 'hover:border-[var(--accent)] cursor-pointer' : 'opacity-75 cursor-default'}`}
                    >
                      <span>{mounted ? '✓' : '+'}</span>
                      <span>{ag.name}</span>
                      {att && <span className="opacity-75">· {modeLabel(att.mode)}</span>}
                    </button>
                  );
                })}
              </div>
            )}

            {skill.diagnostics.length > 0 && (
              <div className="rounded-md border border-[var(--warn)]/30 bg-[var(--warn-soft)] px-3 py-2 text-xs text-[var(--warn)] space-y-1">
                {skill.diagnostics.map((d) => (
                  <div key={d.id} className="flex items-start gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                    <span>{formatDiagnosticMessage(d, lang)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* View mode bar */}
          <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface-subtle)] px-6 py-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              <FileText className="h-3.5 w-3.5" />
              {t(lang, 'docSectionTitle')}
            </span>
            <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('rendered')}
                className={`rounded px-2.5 py-1 cursor-pointer ${
                  viewMode === 'rendered'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-medium'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                }`}
              >
                {t(lang, 'docRendered')}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('raw')}
                className={`rounded px-2.5 py-1 cursor-pointer ${
                  viewMode === 'raw'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-medium'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                }`}
              >
                {t(lang, 'docRaw')}
              </button>
            </div>
          </div>

          {/* Document content */}
          <div className="flex-1 overflow-y-auto px-6 py-5">
            {loading && <p className="text-sm text-[var(--ink-muted)]">{t(lang, 'loadingDoc')}</p>}
            {error && (
              <div className="rounded-md border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-3.5 text-sm text-[var(--danger)]">
                {error}
              </div>
            )}
            {doc && viewMode === 'rendered' && <div ref={previewRef} className="skill-prose" />}
            {doc && viewMode === 'raw' && (
              <pre className="font-mono-data whitespace-pre-wrap break-words rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-4 text-xs leading-relaxed text-[var(--ink)]">
                {doc.rawContent}
              </pre>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
