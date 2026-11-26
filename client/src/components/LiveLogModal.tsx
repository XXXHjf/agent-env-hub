import { useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, Loader2, Terminal, X, XCircle } from 'lucide-react';
import type { AppLanguage } from '../../../shared/types';
import { t } from '../i18n/translations';

interface LiveLogModalProps {
  open: boolean;
  lang: AppLanguage;
  onFinished: () => void;
  onClose: () => void;
}

export function LiveLogModal({ open, lang, onFinished, onClose }: LiveLogModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [status, setStatus] = useState<'running' | 'success' | 'error'>('running');
  const [exitCode, setExitCode] = useState<number | null>(null);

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
      onClose();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    setLines([]);
    setStatus('running');
    setExitCode(null);

    const es = new EventSource('/api/actions/skills-update/stream');
    es.addEventListener('log', (ev) => {
      const msg = (ev as MessageEvent<string>).data;
      setLines((prev) => [...prev, msg]);
    });
    es.addEventListener('done', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent<string>).data) as { code: number };
        setExitCode(parsed.code);
        setStatus(parsed.code === 0 ? 'success' : 'error');
      } catch {
        setStatus('error');
      }
      es.close();
      onFinished();
    });
    es.onerror = () => {
      setStatus((cur) => (cur === 'running' ? 'error' : cur));
      es.close();
    };

    return () => es.close();
  }, [open, onFinished]);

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
                    {t(lang, 'liveUpdateFailed', { code: exitCode ?? 1 })}
                  </span>
                </>
              )}
            </div>

            <pre className="font-mono-data min-h-[200px] max-h-[360px] overflow-auto rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5 text-[11px] leading-relaxed text-[var(--ink)]">
              {lines.length > 0 ? lines.join('\n') : '…'}
            </pre>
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
