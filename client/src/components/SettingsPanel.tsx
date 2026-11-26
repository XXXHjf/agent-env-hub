import { useEffect, useRef, useState } from 'react';
import { RevealAction } from './ActionControls';
import {
  ArchiveRestore,
  BellOff,
  Check,
  GitBranch,
  Globe,
  Languages,
  Monitor,
  Moon,
  Plus,
  RotateCcw,
  Sun,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  AppLanguage,
  AppSettings,
  BackupRecord,
  CustomToolConfig,
  ProxyMode,
  SnapshotData,
  SparseSourcesMap,
  ThemePreference,
} from '../../../shared/types';
import {
  fetchBackups,
  fetchCustomTools,
  fetchSparseSources,
  saveCustomTools,
  saveSparseSources,
} from '../api/client';
import { t } from '../i18n/translations';

interface SettingsPanelProps {
  settings: AppSettings;
  effectiveProxy?: string;
  systemDark: boolean;
  snapshot: SnapshotData;
  prefillSparseSkill?: string | null;
  onClearPrefill?: () => void;
  onUpdateSettings: (next: Partial<AppSettings>) => Promise<void>;
  onSnapshotChange: (snap: SnapshotData) => void;
}

export function SettingsPanel({
  settings,
  effectiveProxy,
  systemDark,
  snapshot,
  prefillSparseSkill,
  onClearPrefill,
  onUpdateSettings,
  onSnapshotChange,
}: SettingsPanelProps) {
  const lang: AppLanguage = settings.language;
  const sparseSectionRef = useRef<HTMLElement>(null);

  const [proxyMode, setProxyMode] = useState<ProxyMode>(settings.proxyMode);
  const [customProxyUrl, setCustomProxyUrl] = useState(settings.customProxyUrl);
  const [savedNotice, setSavedNotice] = useState(false);

  const [sparseMap, setSparseMap] = useState<SparseSourcesMap>({});
  const [sparseName, setSparseName] = useState('');
  const [sparseRepo, setSparseRepo] = useState('');
  const [sparseBranch, setSparseBranch] = useState('main');
  const [sparseSubPath, setSparseSubPath] = useState('');
  const [sparseSaved, setSparseSaved] = useState(false);

  const [customTools, setCustomTools] = useState<CustomToolConfig[]>([]);
  const [toolName, setToolName] = useState('');
  const [toolCmd, setToolCmd] = useState('');
  const [toolArgs, setToolArgs] = useState('--version');
  const [toolsSaved, setToolsSaved] = useState(false);

  const [backups, setBackups] = useState<BackupRecord[]>([]);

  useEffect(() => {
    setProxyMode(settings.proxyMode);
    setCustomProxyUrl(settings.customProxyUrl);
  }, [settings]);

  useEffect(() => {
    void fetchSparseSources().then(setSparseMap).catch(() => {});
    void fetchCustomTools().then(setCustomTools).catch(() => {});
    void fetchBackups().then(setBackups).catch(() => {});
  }, []);

  useEffect(() => {
    if (!prefillSparseSkill) return;
    setSparseName(prefillSparseSkill);
    setSparseSubPath(`skills/${prefillSparseSkill}`);
    sparseSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    onClearPrefill?.();
  }, [prefillSparseSkill, onClearPrefill]);

  const handleSaveProxy = async () => {
    await onUpdateSettings({ proxyMode, customProxyUrl });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleAddOrUpdateSparse = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = sparseName.trim();
    const repoUrl = sparseRepo.trim();
    if (!key || !repoUrl) return;
    const branch = sparseBranch.trim() || 'main';
    const subPath = sparseSubPath.trim().replace(/^\/+|\/+$/g, '');
    const existing = sparseMap[key];
    const sameUpstream =
      existing &&
      existing.repoUrl === repoUrl &&
      existing.branch === branch &&
      existing.subPath.replace(/^\/+|\/+$/g, '') === subPath;
    const next: SparseSourcesMap = {
      ...sparseMap,
      [key]: {
        repoUrl,
        branch,
        subPath,
        ...(sameUpstream && existing.trackedCommit ? { trackedCommit: existing.trackedCommit } : {}),
        ...(sameUpstream && existing.trackedTreeSha ? { trackedTreeSha: existing.trackedTreeSha } : {}),
        ...(sameUpstream && existing.updatedAt ? { updatedAt: existing.updatedAt } : {}),
      },
    };
    const saved = await saveSparseSources(next);
    setSparseMap(saved);
    setSparseName('');
    setSparseRepo('');
    setSparseSubPath('');
    setSparseSaved(true);
    setTimeout(() => setSparseSaved(false), 1800);
  };

  const handleRemoveSparse = async (key: string) => {
    const next = { ...sparseMap };
    delete next[key];
    const saved = await saveSparseSources(next);
    setSparseMap(saved);
  };

  const handleAddTool = (e: React.FormEvent) => {
    e.preventDefault();
    const name = toolName.trim();
    const cmd = toolCmd.trim();
    if (!name || !cmd) return;
    const args = toolArgs
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setCustomTools((prev) => [
      ...prev.filter((x) => x.command !== cmd),
      {
        id: cmd.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
        name,
        command: cmd,
        versionArgs: args.length > 0 ? args : ['--version'],
        category: 'custom',
      },
    ]);
    setToolName('');
    setToolCmd('');
    setToolArgs('--version');
  };

  const handleSaveTools = async () => {
    const res = await saveCustomTools(customTools);
    setCustomTools(res.tools);
    if (res.snapshot) {
      onSnapshotChange(res.snapshot);
    }
    setToolsSaved(true);
    setTimeout(() => setToolsSaved(false), 1800);
  };

  const unmappedLocal = snapshot.localSourceSkills.filter((name) => !sparseMap[name]);
  const systemStateText = systemDark
    ? lang === 'en'
      ? 'Dark'
      : '深色'
    : lang === 'en'
      ? 'Light'
      : '浅色';

  return (
    <div className="space-y-6">
      <h2 className="text-lg font-semibold text-[var(--ink)]">{t(lang, 'settingsTitle')}</h2>

      {/* 1. Language & Appearance */}
      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 space-y-5">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
          <Languages className="h-4 w-4 text-[var(--accent)]" />
          {t(lang, 'prefSectionTitle')}
        </h3>

        <div className="grid gap-5 md:grid-cols-2">
          <div className="space-y-2">
            <div className="text-xs font-medium text-[var(--ink-secondary)]">
              {t(lang, 'languageLabel')}
            </div>
            <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-1 text-xs">
              {(
                [
                  ['zh', '简体中文'],
                  ['en', 'English'],
                ] as const
              ).map(([code, label]) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => void onUpdateSettings({ language: code })}
                  className={`rounded px-3.5 py-1.5 font-medium cursor-pointer ${
                    settings.language === code
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-[var(--ink-secondary)]">
              {t(lang, 'themeLabel')}
            </div>
            <div className="inline-flex flex-wrap rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-1 text-xs gap-1">
              {(
                [
                  ['system', t(lang, 'themeSystem', { current: systemStateText }), Monitor],
                  ['light', t(lang, 'themeLight'), Sun],
                  ['dark', t(lang, 'themeDark'), Moon],
                ] as Array<[ThemePreference, string, typeof Sun]>
              ).map(([mode, label, Icon]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => void onUpdateSettings({ theme: mode })}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 font-medium cursor-pointer ${
                    settings.theme === mode
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 2. Network & Proxy */}
      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
            <Globe className="h-4 w-4 text-[var(--accent)]" />
            {t(lang, 'proxySectionTitle')}
          </h3>
          <span className="text-xs text-[var(--ink-muted)]">
            {t(lang, 'proxyEffective')}{' '}
            <code className="font-mono-data text-[var(--ink)]">
              {effectiveProxy || t(lang, 'proxyNone')}
            </code>
          </span>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="text-[var(--ink-secondary)]">{t(lang, 'proxyModeLabel')}</span>
            <select
              value={proxyMode}
              onChange={(e) => setProxyMode(e.target.value as ProxyMode)}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-xs text-[var(--ink)]"
            >
              <option value="auto">{t(lang, 'proxyAuto')}</option>
              <option value="direct">{t(lang, 'proxyDirect')}</option>
              <option value="custom">{t(lang, 'proxyCustom')}</option>
            </select>
          </label>

          {proxyMode === 'custom' && (
            <label className="space-y-1 text-xs">
              <span className="text-[var(--ink-secondary)]">{t(lang, 'proxyCustom')}</span>
              <input
                type="url"
                value={customProxyUrl}
                onChange={(e) => setCustomProxyUrl(e.target.value)}
                placeholder="http://127.0.0.1:7890"
                className="font-mono-data w-full rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-xs text-[var(--ink)]"
              />
            </label>
          )}
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void handleSaveProxy()}
            className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer"
          >
            {t(lang, 'saveSettings')}
          </button>
          {savedNotice && (
            <span className="inline-flex items-center gap-1 text-xs text-[var(--ok)]">
              <Check className="h-3.5 w-3.5" />
              {t(lang, 'settingsSaved')}
            </span>
          )}
        </div>
      </section>

      {/* 3. Sparse / Local Skill Upstream Mappings */}
      <section
        ref={sparseSectionRef}
        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4"
      >
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
            <GitBranch className="h-4 w-4 text-[var(--accent)]" />
            {t(lang, 'sparseSectionTitle')}
          </h3>
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">{t(lang, 'sparseSectionDesc')}</p>
        </div>

        {unmappedLocal.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-[var(--warn)]/30 bg-[var(--warn-soft)] px-3 py-2 text-xs">
            <span className="text-[var(--warn)] font-medium">{t(lang, 'sparseUnmappedHint')}</span>
            {unmappedLocal.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => {
                  setSparseName(name);
                  if (!sparseSubPath) setSparseSubPath(`skills/${name}`);
                }}
                className="font-mono-data rounded border border-[var(--warn)]/40 bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
              >
                + {name}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={handleAddOrUpdateSparse} className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <input
            type="text"
            required
            value={sparseName}
            onChange={(e) => setSparseName(e.target.value)}
            placeholder={t(lang, 'sparseSkillName')}
            className="font-mono-data rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs text-[var(--ink)]"
          />
          <input
            type="url"
            required
            value={sparseRepo}
            onChange={(e) => setSparseRepo(e.target.value)}
            placeholder="https://github.com/owner/repo.git"
            className="font-mono-data rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs text-[var(--ink)]"
          />
          <input
            type="text"
            value={sparseBranch}
            onChange={(e) => setSparseBranch(e.target.value)}
            placeholder={t(lang, 'sparseBranch')}
            className="font-mono-data rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs text-[var(--ink)]"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={sparseSubPath}
              onChange={(e) => setSparseSubPath(e.target.value)}
              placeholder={t(lang, 'sparseSubPath')}
              className="font-mono-data min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs text-[var(--ink)]"
            />
            <button
              type="submit"
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {t(lang, 'sparseAddBtn')}
            </button>
          </div>
        </form>

        {Object.keys(sparseMap).length > 0 && (
          <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
            {Object.entries(sparseMap).map(([name, cfg]) => (
              <div key={name} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                <div className="min-w-0 space-y-0.5">
                  <div className="font-mono-data font-semibold text-[var(--ink)]">{name}</div>
                  <div className="font-mono-data text-[11px] text-[var(--ink-secondary)] break-all">
                    {cfg.repoUrl} ({cfg.branch}) · {cfg.subPath || '/'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRemoveSparse(name)}
                  aria-label={`Remove ${name}`}
                  className="rounded p-1.5 text-[var(--ink-muted)] hover:text-[var(--danger)] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {sparseSaved && (
          <div className="inline-flex items-center gap-1 text-xs text-[var(--ok)]">
            <Check className="h-3.5 w-3.5" />
            {t(lang, 'settingsSaved')}
          </div>
        )}
      </section>

      {/* 4. Custom CLI Tools Monitor */}
      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
            <Terminal className="h-4 w-4 text-[var(--accent)]" />
            {t(lang, 'customToolsSectionTitle')}
          </h3>
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">{t(lang, 'customToolsDesc')}</p>
        </div>

        <form onSubmit={handleAddTool} className="grid gap-2.5 sm:grid-cols-3">
          <input
            type="text"
            required
            value={toolName}
            onChange={(e) => setToolName(e.target.value)}
            placeholder={t(lang, 'toolNamePlaceholder')}
            className="rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs text-[var(--ink)]"
          />
          <input
            type="text"
            required
            value={toolCmd}
            onChange={(e) => setToolCmd(e.target.value)}
            placeholder={t(lang, 'toolCmdPlaceholder')}
            className="font-mono-data rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs text-[var(--ink)]"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={toolArgs}
              onChange={(e) => setToolArgs(e.target.value)}
              placeholder={t(lang, 'toolArgsPlaceholder')}
              className="font-mono-data min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs text-[var(--ink)]"
            />
            <button
              type="submit"
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {t(lang, 'addToolBtn')}
            </button>
          </div>
        </form>

        {customTools.length > 0 && (
          <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
            {customTools.map((tool) => (
              <div key={tool.id} className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs">
                <div>
                  <span className="font-medium text-[var(--ink)]">{tool.name}</span>{' '}
                  <code className="font-mono-data text-[11px] text-[var(--ink-muted)]">
                    {tool.command} {tool.versionArgs.join(' ')}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => setCustomTools((prev) => prev.filter((x) => x.id !== tool.id))}
                  aria-label={`Remove ${tool.name}`}
                  className="rounded p-1 text-[var(--ink-muted)] hover:text-[var(--danger)] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void handleSaveTools()}
            className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer"
          >
            {t(lang, 'saveToolsBtn')}
          </button>
          {toolsSaved && (
            <span className="inline-flex items-center gap-1 text-xs text-[var(--ok)]">
              <Check className="h-3.5 w-3.5" />
              {t(lang, 'settingsSaved')}
            </span>
          )}
        </div>
      </section>

      {/* 5. Recent Backups */}
      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
          <ArchiveRestore className="h-4 w-4 text-[var(--accent)]" />
          {t(lang, 'backupsSectionTitle')}
        </h3>
        {backups.length === 0 ? (
          <p className="text-xs text-[var(--ink-muted)]">{t(lang, 'backupsEmpty')}</p>
        ) : (
          <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
            {backups.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                <div className="min-w-0">
                  <div className="font-medium text-[var(--ink)]">{b.label}</div>
                  <div className="font-mono-data truncate text-[11px] text-[var(--ink-muted)]">{b.path}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono-data text-[11px] text-[var(--ink-secondary)]">
                    {b.createdAt ? new Date(b.createdAt).toLocaleString() : b.id}
                  </span>
                  <RevealAction kind="backup" id={b.id} lang={lang} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 6. Dismissed Diagnostics */}
      {settings.dismissedDiagnostics.length > 0 && (
        <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
              <BellOff className="h-4 w-4 text-[var(--accent)]" />
              {t(lang, 'dismissedSectionTitle')} ({settings.dismissedDiagnostics.length})
            </h3>
            <button
              type="button"
              onClick={() =>
                void onUpdateSettings({ dismissedDiagnostics: [], dismissedDiagnosticVersions: {} })
              }
              className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              {t(lang, 'restoreAllBtn')}
            </button>
          </div>
          <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
            {settings.dismissedDiagnostics.map((id) => (
              <div key={id} className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs">
                <code className="font-mono-data text-[11px] text-[var(--ink-secondary)] break-all">
                  {id}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    const nextVersions = { ...(settings.dismissedDiagnosticVersions ?? {}) };
                    delete nextVersions[id];
                    void onUpdateSettings({
                      dismissedDiagnostics: settings.dismissedDiagnostics.filter((x) => x !== id),
                      dismissedDiagnosticVersions: nextVersions,
                    });
                  }}
                  className="shrink-0 font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {t(lang, 'restoreBtn')}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
