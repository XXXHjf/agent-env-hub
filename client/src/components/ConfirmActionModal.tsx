import { useEffect, useId, useRef, useState } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import type { AppLanguage, MutationPreview } from '../../../shared/types';
import { t } from '../i18n/translations';

interface ConfirmActionModalProps {
  preview: MutationPreview | null;
  lang: AppLanguage;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmActionModal({
  preview,
  lang,
  onConfirm,
  onClose,
}: ConfirmActionModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (preview) {
      setError(null);
      setExecuting(false);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [preview]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    const handleCancel = (e: Event) => {
      if (executing) e.preventDefault();
    };
    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('cancel', handleCancel);
    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('cancel', handleCancel);
    };
  }, [onClose, executing]);

  const handleConfirm = async () => {
    setExecuting(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Execution failed');
    } finally {
      setExecuting(false);
    }
  };

  return (
    <dialog ref={dialogRef} className="center-modal" aria-labelledby={titleId}>
      {preview && (
        <>
          <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3.5">
            <h2 id={titleId} className="text-base font-semibold text-[var(--ink)]">
              {t(lang, 'confirmTitle')}
            </h2>
            <button
              type="button"
              disabled={executing}
              onClick={() => dialogRef.current?.close()}
              aria-label={t(lang, 'cancelBtn')}
              className="flex h-7 w-7 items-center justify-center rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-xs">
            <p className="text-sm font-medium text-[var(--ink)]">{preview.description}</p>

            <div className="flex items-start gap-2 rounded-md border border-[var(--ok)]/30 bg-[var(--ok-soft)] px-3 py-2 text-[var(--ok)]">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{t(lang, 'backupNotice', { dir: preview.backupDirPreview })}</span>
            </div>

            <div>
              <div className="font-medium text-[var(--ink-secondary)] mb-1">
                {t(lang, 'targetFilesLabel')}
              </div>
              <ul className="space-y-1">
                {preview.targetFiles.map((f) => (
                  <li
                    key={f}
                    className="font-mono-data break-all rounded bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] text-[var(--ink)]"
                  >
                    {f}
                  </li>
                ))}
              </ul>
            </div>

            {preview.diffText && (
              <div>
                <div className="font-medium text-[var(--ink-secondary)] mb-1">
                  {t(lang, 'diffPreviewLabel')}
                </div>
                <pre className="font-mono-data max-h-60 overflow-auto rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-[11px] leading-relaxed text-[var(--ink)]">
                  {preview.diffText}
                </pre>
              </div>
            )}

            {error && (
              <div className="rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3 py-2 text-[var(--danger)]">
                {error}
              </div>
            )}
          </div>

          <footer className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
            <button
              type="button"
              autoFocus
              disabled={executing}
              onClick={() => dialogRef.current?.close()}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)] cursor-pointer disabled:opacity-50"
            >
              {t(lang, 'cancelBtn')}
            </button>
            <button
              type="button"
              disabled={executing}
              onClick={handleConfirm}
              className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-60"
            >
              {executing ? t(lang, 'executingBtn') : t(lang, 'confirmExecuteBtn')}
            </button>
          </footer>
        </>
      )}
    </dialog>
  );
}
