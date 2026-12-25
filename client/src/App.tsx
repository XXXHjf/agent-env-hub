import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Clock,
  CloudDownload,
  Download,
  Layers,
  Loader2,
  RefreshCw,
  Settings,
  TerminalSquare,
  Wrench,
} from 'lucide-react';
import type {
  AgentId,
  AppSettings,
  DiagnosticIssue,
  MutationPreview,
  RemoteCheckResult,
  SkillRecord,
  SkillUpdateStatus,
  SnapshotData,
  SparseSourcesMap,
  ThemePreference,
} from '../../shared/types';
import {
  checkRemoteUpdates,
  fetchExportText,
  fetchSettings,
  fetchSnapshot,
  fetchSparseSources,
  runFixDiagnostic,
  runTogglePlugin,
  runToggleSkillMount,
  saveSkillScope,
  saveSettings,
  changeDatabaseService,
  upgradeTool,
  triggerRescan,
} from './api/client';
import { AgentDetailPanel } from './components/AgentDetailPanel';
import { ConfirmActionModal } from './components/ConfirmActionModal';
import { EnvMonitorPanel } from './components/EnvMonitorPanel';
import { InstallSkillModal } from './components/InstallSkillModal';
import { LiveLogModal } from './components/LiveLogModal';
import { OverviewPanel } from './components/OverviewPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { SkillConflictModal } from './components/SkillConflictModal';
import { SkillDrawer } from './components/SkillDrawer';
import { SparseDiffModal } from './components/SparseDiffModal';
import { t } from './i18n/translations';

type ActiveView =
  | { kind: 'overview' }
  | { kind: 'agent'; agentId: AgentId }
  | { kind: 'env' }
  | { kind: 'settings' };

function applyColorSchemeMeta(theme: ThemePreference, persistStorage = true) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const value = theme === 'system' ? 'light dark' : theme;
  if (meta) {
    meta.setAttribute('content', value);
  }
  if (persistStorage) {
    try {
      if (theme === 'system') {
        localStorage.removeItem('color-scheme');
      } else {
        localStorage.setItem('color-scheme', theme);
      }
    } catch {
      // Ignore storage errors
    }
  }
}

function formatTimestamp(iso: string, lang: AppSettings['language']): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(d);
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>({
    language: 'zh',
    theme: 'system',
    proxyMode: 'auto',
    customProxyUrl: '',
    dismissedDiagnostics: [],
  });
  const [effectiveProxy, setEffectiveProxy] = useState<string | undefined>(undefined);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );

  const [snapshot, setSnapshot] = useState<SnapshotData | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [remoteCheck, setRemoteCheck] = useState<RemoteCheckResult | null>(null);
  const [syncedSkills, setSyncedSkills] = useState<Record<string, SkillUpdateStatus>>({});
  const [sparseSources, setSparseSources] = useState<SparseSourcesMap>({});
  const [error, setError] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>({ kind: 'overview' });
  const [selectedSkill, setSelectedSkill] = useState<SkillRecord | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    preview: MutationPreview;
    execute: () => Promise<void>;
  } | null>(null);
  const [liveUpdateOpen, setLiveUpdateOpen] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [privateInstallAt, setPrivateInstallAt] = useState<string>();
  const [sparseDiffSkill, setSparseDiffSkill] = useState<string | null>(null);
  const [conflictTarget, setConflictTarget] = useState<{ skillName: string; preferredKeepPath?: string } | null>(null);
  const [prefillSparseSkill, setPrefillSparseSkill] = useState<string | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);

  const lang = settings.language;
  const skillUpdates = { ...remoteCheck?.skills, ...syncedSkills };

  useEffect(() => {
    let current = true;
    void fetchSparseSources().then((sources) => {
      if (current) setSparseSources(sources);
    }).catch(() => {});
    return () => { current = false; };
  }, [snapshot, activeView.kind]);

  // Listen for OS prefers-color-scheme changes & cross-tab storage sync
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onMqChange = (ev: MediaQueryListEvent) => setSystemDark(ev.matches);
    mq.addEventListener('change', onMqChange);

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'color-scheme') {
        const next: ThemePreference =
          ev.newValue === 'light' || ev.newValue === 'dark' ? ev.newValue : 'system';
        applyColorSchemeMeta(next, false);
        setSettings((prev) => ({ ...prev, theme: next }));
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      mq.removeEventListener('change', onMqChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // Load settings & initial snapshot
  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    void fetchSettings()
      .then((res) => {
        if (cancelled) return;
        setSettings(res.settings);
        setEffectiveProxy(res.effectiveProxy);
        applyColorSchemeMeta(res.settings.theme);
        document.documentElement.lang = res.settings.language === 'en' ? 'en' : 'zh-CN';
      })
      .catch(() => {});

    fetchSnapshot()
      .then((res) => {
        if (cancelled) return;
        setSnapshot(res.snapshot);
        setFromCache(res.fromCache);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleUpdateSettings = useCallback(async (next: Partial<AppSettings>) => {
    const res = await saveSettings(next);
    setSettings(res.settings);
    setEffectiveProxy(res.effectiveProxy);
    applyColorSchemeMeta(res.settings.theme);
    document.documentElement.lang = res.settings.language === 'en' ? 'en' : 'zh-CN';
  }, []);

  const handleDismissDiagnostics = useCallback(
    (ids: string[], versions?: Record<string, string>) => {
      if (ids.length === 0) return;
      const merged = Array.from(new Set([...settings.dismissedDiagnostics, ...ids]));
      const mergedVersions = {
        ...(settings.dismissedDiagnosticVersions ?? {}),
        ...(versions ?? {}),
      };
      void handleUpdateSettings({
        dismissedDiagnostics: merged,
        dismissedDiagnosticVersions: mergedVersions,
      });
    },
    [settings.dismissedDiagnostics, settings.dismissedDiagnosticVersions, handleUpdateSettings],
  );

  const handleBindSparseSkill = useCallback((skillName: string) => {
    setPrefillSparseSkill(skillName);
    setActiveView({ kind: 'settings' });
  }, []);

  const handleRescan = useCallback(async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await triggerRescan();
      setSnapshot(res.snapshot);
      setFromCache(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Rescan failed');
    } finally {
      setScanning(false);
    }
  }, []);

  const handleCheckUpdates = useCallback(async () => {
    setCheckingUpdates(true);
    setError(null);
    try {
      const result = await checkRemoteUpdates(false);
      setRemoteCheck(result);
      setSyncedSkills({});
      if (result.effectiveProxy !== undefined) {
        setEffectiveProxy(result.effectiveProxy);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Remote update check failed');
    } finally {
      setCheckingUpdates(false);
    }
  }, []);

  const handleLiveUpdateFinished = useCallback(async (nextSnapshot?: SnapshotData) => {
    if (nextSnapshot) {
      setSnapshot(nextSnapshot);
      setFromCache(false);
    } else {
      await handleRescan();
    }
    await handleCheckUpdates();
  }, [handleRescan, handleCheckUpdates]);

  const handleCloseLiveUpdate = useCallback(() => {
    setLiveUpdateOpen(false);
  }, []);

  const handleOpenConflict = useCallback((skillName: string, preferredKeepPath?: string) => {
    setConflictTarget({ skillName, preferredKeepPath });
  }, []);

  const handleConflictResolved = useCallback((nextSnapshot: SnapshotData) => {
    setSnapshot(nextSnapshot);
    setFromCache(false);
    setConflictTarget(null);
    void handleCheckUpdates();
  }, [handleCheckUpdates]);

  const handleSyncedSnapshot = useCallback((nextSnapshot: SnapshotData) => {
    setSnapshot(nextSnapshot);
    setFromCache(false);
    void handleCheckUpdates();
  }, [handleCheckUpdates]);

  const handleConfirmedUpToDate = useCallback((skillName: string, remoteCommit: string) => {
    const skill = snapshot?.skills.find((item) => item.name === skillName && item.scope !== 'system');
    if (!skill) return;
    setSyncedSkills((prev) => ({
      ...prev,
      [skill.id]: {
        skillId: skill.id,
        skillName,
        sourceKind: 'sparse',
        status: 'up-to-date',
        localCommit: remoteCommit,
        remoteCommit,
        checkedAt: new Date().toISOString(),
      },
    }));
  }, [snapshot]);

  const handleFixDiagnostic = useCallback((issue: DiagnosticIssue) => {
    setError(null);
    if (issue.code === 'CROSS_AGENT_LINK') {
      setSelectedSkill(snapshot?.skills.find(s => s.diagnostics.some(d => d.id === issue.id)) ?? null);
      return;
    }
    void runFixDiagnostic(issue.id, true)
      .then(({ preview }) => {
        setPendingConfirm({
          preview,
          execute: async () => {
            const res = await runFixDiagnostic(issue.id, false);
            setSnapshot(res.snapshot);
            setFromCache(false);
            setPendingConfirm(null);
          },
        });
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Preview failed');
      });
  }, [snapshot]);

  const handleToggleSkillMount = useCallback(
    (skill: SkillRecord, agentId: string, enable: boolean) => {
      setError(null);
      void runToggleSkillMount(skill.id, agentId, enable, true)
        .then(({ preview }) => {
          setPendingConfirm({
            preview,
            execute: async () => {
              const res = await runToggleSkillMount(skill.id, agentId, enable, false);
              setSnapshot(res.snapshot);
              setFromCache(false);
              const updatedSkill = res.snapshot.skills.find((s) => s.id === skill.id) ?? null;
              setSelectedSkill(updatedSkill);
              setPendingConfirm(null);
            },
          });
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : 'Preview failed');
        });
    },
    [],
  );

  const handleTogglePlugin = useCallback(
    (agentId: string, pluginId: string, enabled: boolean) => {
      setError(null);
      void runTogglePlugin(agentId, pluginId, enabled, true)
        .then(({ preview }) => {
          setPendingConfirm({
            preview,
            execute: async () => {
              const res = await runTogglePlugin(agentId, pluginId, enabled, false);
              setSnapshot(res.snapshot);
              setFromCache(false);
              setPendingConfirm(null);
            },
          });
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : 'Preview failed');
        });
    },
    [],
  );

  const handleCopyMarkdownExport = async () => {
    try {
      const text = await fetchExportText('markdown', lang);
      await navigator.clipboard.writeText(text);
      setCopiedMd(true);
      setTimeout(() => {
        setCopiedMd(false);
        setExportMenuOpen(false);
      }, 1200);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    }
  };

  const currentAgent =
    activeView.kind === 'agent' && snapshot
      ? snapshot.agents.find((a) => a.id === activeView.agentId)
      : undefined;
  const currentAgentDetail =
    currentAgent && snapshot ? snapshot.agentDetails[currentAgent.id] : undefined;

  return (
    <div className="min-h-dvh flex flex-col">
      {/* Top Workbench Header */}
      <header className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[var(--ink)] text-[var(--surface)]">
              <TerminalSquare className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-[15px] font-semibold leading-tight text-[var(--ink)]">
                  AgentEnv Hub
                </h1>
                {snapshot?.demoMode && (
                  <span className="rounded bg-[var(--warn-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warn)]">
                    {t(lang, 'demoBadge')}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--ink-muted)]">{t(lang, 'appSubtitle')}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {snapshot && (
              <div className="hidden md:flex items-center gap-1.5 text-xs text-[var(--ink-muted)] mr-1">
                <Clock className="h-3.5 w-3.5" />
                <span>
                  {fromCache ? t(lang, 'cachedSnapshot') : t(lang, 'justScanned')} ·{' '}
                  {formatTimestamp(snapshot.scannedAt, lang)}
                </span>
                <span className="font-mono-data text-[11px]">({snapshot.scanDurationMs}ms)</span>
              </div>
            )}

            {/* Export menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setExportMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                {t(lang, 'exportBtn')}
              </button>
              {exportMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-48 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] py-1 shadow-lg z-20 text-xs">
                  <button
                    type="button"
                    onClick={() => void handleCopyMarkdownExport()}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--surface-hover)] cursor-pointer"
                  >
                    <span>{copiedMd ? t(lang, 'exportCopied') : t(lang, 'exportCopyMd')}</span>
                    {copiedMd && <Check className="h-3.5 w-3.5 text-[var(--ok)]" />}
                  </button>
                  <a
                    href={`/api/export?format=markdown&lang=${lang}`}
                    download="agent-env-snapshot.md"
                    onClick={() => setExportMenuOpen(false)}
                    className="block px-3 py-2 text-[var(--ink)] hover:bg-[var(--surface-hover)]"
                  >
                    {t(lang, 'exportDownloadMd')}
                  </a>
                  <a
                    href={`/api/export?format=json&lang=${lang}`}
                    download="agent-env-snapshot.json"
                    onClick={() => setExportMenuOpen(false)}
                    className="block px-3 py-2 text-[var(--ink)] hover:bg-[var(--surface-hover)]"
                  >
                    {t(lang, 'exportDownloadJson')}
                  </a>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleCheckUpdates}
              disabled={checkingUpdates || !snapshot}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-60 cursor-pointer"
            >
              {checkingUpdates ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin loading-spinner" />
              ) : (
                <CloudDownload className="h-3.5 w-3.5" />
              )}
              {checkingUpdates ? t(lang, 'checkingUpdates') : t(lang, 'checkUpdates')}
            </button>

            <button
              type="button"
              onClick={handleRescan}
              disabled={scanning}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin loading-spinner' : ''}`} />
              {scanning ? t(lang, 'rescanning') : t(lang, 'rescan')}
            </button>
          </div>
        </div>

        {/* Primary Section Navigation */}
        {snapshot && (
          <nav
            aria-label="Primary Navigation"
            className="mx-auto flex max-w-[1320px] items-center gap-1 overflow-x-auto border-t border-[var(--border)] px-4 sm:px-6"
          >
            <button
              type="button"
              aria-current={activeView.kind === 'overview' ? 'page' : undefined}
              onClick={() => setActiveView({ kind: 'overview' })}
              className={`relative inline-flex shrink-0 items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium cursor-pointer ${
                activeView.kind === 'overview'
                  ? 'text-[var(--accent)] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-[var(--accent)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              {t(lang, 'navOverview')}
              <span className="font-mono-data rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)]">
                {snapshot.skills.filter((s) => s.scope !== 'system').length}
              </span>
            </button>

            <span className="mx-1 h-4 w-px bg-[var(--border)] shrink-0" aria-hidden="true" />

            {snapshot.agents.map((agent) => {
              const isCurrent = activeView.kind === 'agent' && activeView.agentId === agent.id;
              return (
                <button
                  key={agent.id}
                  type="button"
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={() => setActiveView({ kind: 'agent', agentId: agent.id })}
                  className={`relative inline-flex shrink-0 items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium cursor-pointer ${
                    isCurrent
                      ? 'text-[var(--accent)] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-[var(--accent)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                  }`}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--ok)]" aria-hidden="true" />
                  {agent.name}
                </button>
              );
            })}

            <span className="mx-1 h-4 w-px bg-[var(--border)] shrink-0" aria-hidden="true" />

            <button
              type="button"
              aria-current={activeView.kind === 'env' ? 'page' : undefined}
              onClick={() => setActiveView({ kind: 'env' })}
              className={`relative inline-flex shrink-0 items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium cursor-pointer ${
                activeView.kind === 'env'
                  ? 'text-[var(--accent)] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-[var(--accent)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
              }`}
            >
              <Wrench className="h-3.5 w-3.5" />
              {t(lang, 'navEnv')}
              <span className="font-mono-data rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)]">
                {snapshot.envTools.filter((item) => item.installed).length}/{snapshot.envTools.length}
              </span>
            </button>

            <button
              type="button"
              aria-current={activeView.kind === 'settings' ? 'page' : undefined}
              onClick={() => setActiveView({ kind: 'settings' })}
              className={`relative ml-auto inline-flex shrink-0 items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium cursor-pointer ${
                activeView.kind === 'settings'
                  ? 'text-[var(--accent)] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-[var(--accent)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
              }`}
            >
              <Settings className="h-3.5 w-3.5" />
              {t(lang, 'navSettings')}
            </button>
          </nav>
        )}
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-6 sm:px-6">
        {error && (
          <div className="mb-4 rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-4 py-3 text-sm text-[var(--danger)]">
            {error}
          </div>
        )}

        {loading && !snapshot ? (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-6 py-16 text-center text-sm text-[var(--ink-muted)]">
            {t(lang, 'loadingInitial')}
          </div>
        ) : snapshot ? (
          <>
            {activeView.kind === 'overview' && (
              <OverviewPanel
                snapshot={snapshot}
                lang={lang}
                skillUpdates={skillUpdates}
                sparseSources={sparseSources}
                privateInstallAt={privateInstallAt}
                dismissedDiagnostics={settings.dismissedDiagnostics}
                dismissedDiagnosticVersions={settings.dismissedDiagnosticVersions}
                onSelectSkill={setSelectedSkill}
                onJumpToAgent={(id) => setActiveView({ kind: 'agent', agentId: id })}
                onFixDiagnostic={handleFixDiagnostic}
                onOpenConflict={(skillName) => handleOpenConflict(skillName)}
                onDismissDiagnostics={handleDismissDiagnostics}
                onOpenLiveUpdate={() => setLiveUpdateOpen(true)}
                onOpenInstall={() => setInstallOpen(true)}
                onOpenSparseDiff={(name) => setSparseDiffSkill(name)}
                onBindSparseSkill={handleBindSparseSkill}
              />
            )}

            {activeView.kind === 'agent' && currentAgent && currentAgentDetail && (
              <AgentDetailPanel
                agent={currentAgent}
                detail={currentAgentDetail}
                platform={snapshot.platform}
                allSkills={snapshot.skills}
                lang={lang}
                onSelectSkill={setSelectedSkill}
                onTogglePlugin={handleTogglePlugin}
              />
            )}

            {activeView.kind === 'env' && (
              <EnvMonitorPanel
                envTools={snapshot.envTools}
                onUpgrade={async (id, expectedVersion) => {
                  const { snapshot: next, targetVersion, targetReached } = await upgradeTool(id, expectedVersion);
                  setSnapshot(next);
                  const version = next.envTools.find(tool => tool.id === id)?.version;
                  if (targetVersion && !targetReached) {
                    throw new Error(t(lang, 'toolUpgradeUnconfirmed', { version: targetVersion }));
                  }
                  setRemoteCheck(prev => {
                    const info = prev?.toolLatest[id];
                    if (!prev || !info || !version || (targetVersion ?? version) !== info.latestVersion) return prev;
                    return { ...prev, toolLatest: { ...prev.toolLatest, [id]: { ...info, outdated: false } } };
                  });
                  return version;
                }}
                onServiceAction={async (id, name, action) => {
                  const next = await changeDatabaseService(id, name, action);
                  setSnapshot(next);
                  const service = next.envTools.find(tool => tool.id === id)?.service;
                  if (service?.name !== name || service.status !== (action === 'stop' ? 'Stopped' : 'Running')) {
                    throw new Error(t(lang, 'svcUnconfirmed'));
                  }
                }}
                homeDir={snapshot.homeDir}
                lang={lang}
                remoteCheck={remoteCheck}
                onGoToSettings={() => setActiveView({ kind: 'settings' })}
              />
            )}

            {activeView.kind === 'settings' && (
              <SettingsPanel
                settings={settings}
                effectiveProxy={effectiveProxy}
                systemDark={systemDark}
                snapshot={snapshot}
                prefillSparseSkill={prefillSparseSkill}
                onClearPrefill={() => setPrefillSparseSkill(null)}
                onUpdateSettings={handleUpdateSettings}
                onSnapshotChange={(nextSnap) => {
                  setSnapshot(nextSnap);
                  setFromCache(false);
                }}
              />
            )}
          </>
        ) : null}
      </main>

      <SkillDrawer
        skill={selectedSkill}
        sparse={selectedSkill && Object.hasOwn(sparseSources, selectedSkill.name) ? sparseSources[selectedSkill.name] : undefined}
        remoteStatus={selectedSkill ? skillUpdates[selectedSkill.id] : undefined}
        agents={snapshot?.agents.filter(a => snapshot.agentDetails[a.id]?.supportsSkillMountToggle) ?? []}
        onSaveScope={snapshot?.demoMode ? undefined : async (skill, scope) => {
          const res = await saveSkillScope(skill.id, scope);
          setSnapshot(res.snapshot);
          setFromCache(false);
          setSelectedSkill(res.snapshot.skills.find(s => s.id === res.skillId) ?? null);
        }}
        lang={lang}
        onToggleMount={handleToggleSkillMount}
        onOpenSparseDiff={(name) => setSparseDiffSkill(name)}
        onBindSparseSkill={handleBindSparseSkill}
        onClose={() => setSelectedSkill(null)}
      />

      <ConfirmActionModal
        preview={pendingConfirm?.preview ?? null}
        lang={lang}
        onConfirm={async () => {
          if (pendingConfirm) await pendingConfirm.execute();
        }}
        onClose={() => setPendingConfirm(null)}
      />

      <LiveLogModal
        open={liveUpdateOpen}
        lang={lang}
        onFinished={handleLiveUpdateFinished}
        onOpenConflict={handleOpenConflict}
        onSyncedSnapshot={handleSyncedSnapshot}
        onClose={handleCloseLiveUpdate}
      />

      <SkillConflictModal
        skillName={conflictTarget?.skillName ?? null}
        initialKeepPath={conflictTarget?.preferredKeepPath}
        lang={lang}
        onResolved={handleConflictResolved}
        onClose={() => setConflictTarget(null)}
      />

      {installOpen && snapshot && (
        <InstallSkillModal
          agents={snapshot.agents.filter((agent) => snapshot.agentDetails[agent.id]?.supportsSkillMountToggle)}
          lang={lang}
          onInstalled={(next) => {
            const existing = new Set(snapshot.skills.map((skill) => skill.id));
            if (next.skills.some((skill) => !existing.has(skill.id) && !skill.inSharedPool && skill.scope === 'exclusive')) {
              setPrivateInstallAt(next.scannedAt);
            }
            setSnapshot(next);
            setFromCache(false);
          }}
          onClose={() => setInstallOpen(false)}
        />
      )}

      <SparseDiffModal
        skillName={sparseDiffSkill}
        lang={lang}
        onConfirmedUpToDate={handleConfirmedUpToDate}
        onUpdated={async () => {
          await handleRescan();
          await handleCheckUpdates();
        }}
        onClose={() => setSparseDiffSkill(null)}
      />
    </div>
  );
}
