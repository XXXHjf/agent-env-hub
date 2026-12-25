import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpCircle,
  FileCode2,
  GitBranch,
  GitCompare,
  HardDrive,
  Info,
  Link2,
  Plus,
  Search,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AgentId,
  AppLanguage,
  DiagnosticIssue,
  SkillRecord,
  SnapshotData,
  SparseSourcesMap,
  SkillUpdateStatus,
} from '../../../shared/types';
import { formatDiagnosticMessage, t } from '../i18n/translations';
import { UpstreamLinks } from './UpstreamLinks';

interface OverviewPanelProps {
  snapshot: SnapshotData;
  lang: AppLanguage;
  skillUpdates: Record<string, SkillUpdateStatus>;
  sparseSources: SparseSourcesMap;
  privateInstallAt?: string;
  dismissedDiagnostics: string[];
  dismissedDiagnosticVersions?: Record<string, string>;
  onSelectSkill: (skill: SkillRecord) => void;
  onJumpToAgent: (agentId: AgentId) => void;
  onFixDiagnostic: (issue: DiagnosticIssue) => void;
  onOpenConflict: (skillName: string) => void;
  onDismissDiagnostics: (ids: string[], versions?: Record<string, string>) => void;
  onOpenLiveUpdate: () => void;
  onOpenInstall: () => void;
  onOpenSparseDiff: (skillName: string) => void;
  onBindSparseSkill: (skillName: string) => void;
}

type ScopeFilter = 'shared' | 'global' | 'partial' | 'all';
type SourceFilter = 'all' | 'github' | 'local' | 'untracked';

function formatShortDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getSkillVersionFingerprint(skill: SkillRecord | undefined): string | undefined {
  if (!skill) return undefined;
  return skill.lock?.commit || skill.contentHash || undefined;
}

export function OverviewPanel({
  snapshot,
  lang,
  skillUpdates,
  sparseSources,
  privateInstallAt,
  dismissedDiagnostics,
  dismissedDiagnosticVersions,
  onSelectSkill,
  onJumpToAgent,
  onFixDiagnostic,
  onOpenConflict,
  onDismissDiagnostics,
  onOpenLiveUpdate,
  onOpenInstall,
  onOpenSparseDiff,
  onBindSparseSkill,
}: OverviewPanelProps) {
  const [query, setQuery] = useState('');
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [showAllDiagnostics, setShowAllDiagnostics] = useState(false);
  const [bannerClosed, setBannerClosed] = useState(false);

  useEffect(() => {
    setBannerClosed(false);
  }, [snapshot.scannedAt]);

  useEffect(() => {
    if (privateInstallAt) setScopeFilter('all');
  }, [privateInstallAt]);

  const skillByDiagId = useMemo(() => {
    const map = new Map<string, SkillRecord>();
    for (const s of snapshot.skills) {
      for (const d of s.diagnostics) {
        map.set(d.id, s);
      }
    }
    return map;
  }, [snapshot.skills]);

  const dismissedSet = useMemo(() => {
    const active = new Set<string>();
    for (const id of dismissedDiagnostics) {
      const savedVersion = dismissedDiagnosticVersions?.[id];
      if (savedVersion) {
        const currentVersion = getSkillVersionFingerprint(skillByDiagId.get(id));
        if (currentVersion && currentVersion !== savedVersion) {
          continue;
        }
      }
      active.add(id);
    }
    return active;
  }, [dismissedDiagnostics, dismissedDiagnosticVersions, skillByDiagId]);

  const nonSystemSkills = useMemo(
    () => snapshot.skills.filter((s) => s.scope !== 'system'),
    [snapshot.skills],
  );

  const counts = useMemo(() => {
    const global = nonSystemSkills.filter((s) => s.scope === 'global').length;
    const partial = nonSystemSkills.filter((s) => s.scope === 'partial').length;
    const exclusive = nonSystemSkills.filter((s) => s.scope === 'exclusive').length;
    const withIssues = nonSystemSkills.filter((s) =>
      s.diagnostics.some((d) => !dismissedSet.has(d.id)),
    ).length;
    const shared = nonSystemSkills.filter((skill) => skill.inSharedPool || skill.scope !== 'exclusive').length;
    return { global, partial, exclusive, shared, withIssues };
  }, [nonSystemSkills, dismissedSet]);

  const statuses = Object.values(skillUpdates);
  const updatable = statuses.filter((status) => status.status === 'update-available');
  const updatableCount = updatable.length;
  const remoteErrorCount = statuses.filter((status) => status.status === 'error').length;
  const updatableGithubCount = updatable.filter((status) => status.sourceKind === 'github').length;

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return nonSystemSkills.filter((skill) => {
      const sparse = Object.hasOwn(sparseSources, skill.name) ? sparseSources[skill.name] : undefined;
      if (scopeFilter === 'shared' && !skill.inSharedPool && skill.scope === 'exclusive') {
        return false;
      }
      if (scopeFilter === 'global' && skill.scope !== 'global') return false;
      if (scopeFilter === 'partial' && skill.scope !== 'partial') return false;

      if (sourceFilter === 'github' && skill.lock?.sourceType !== 'github') return false;
      if (sourceFilter === 'local' && skill.lock?.sourceType !== 'local' && !sparse) return false;
      if (sourceFilter === 'untracked' && (skill.lock || sparse)) return false;

      if (agentFilter !== 'all') {
        if (!skill.attachments.some((a) => a.agentId === agentFilter && !a.broken)) return false;
      }

      if (onlyIssues && !skill.diagnostics.some((d) => !dismissedSet.has(d.id))) return false;

      if (q) {
        const source = sparse?.repoUrl ?? skill.lock?.source ?? '';
        const hay = `${skill.name} ${skill.displayName} ${skill.description} ${source}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [nonSystemSkills, query, scopeFilter, sourceFilter, agentFilter, onlyIssues, dismissedSet, sparseSources]);

  const visibleDiagnostics = useMemo(
    () => snapshot.diagnostics.filter((d) => !dismissedSet.has(d.id)),
    [snapshot.diagnostics, dismissedSet],
  );
  const seriousDiagnostics = visibleDiagnostics.filter((d) => d.severity !== 'info');
  const displayedDiagnostics: DiagnosticIssue[] = showAllDiagnostics
    ? visibleDiagnostics
    : visibleDiagnostics.slice(0, 3);

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <button type="button" onClick={onOpenInstall}
          className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer">
          <Plus aria-hidden="true" className="h-4 w-4" />
          {t(lang, 'installSkill')}
        </button>
      </div>
      {/* Installed Agents strip */}
      <section aria-label="Detected Agents" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {snapshot.agents.map((agent) => (
          <button
            key={agent.id}
            type="button"
            onClick={() => onJumpToAgent(agent.id)}
            className="group flex flex-col justify-between rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-left hover:border-[var(--accent)] cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-[var(--ok)]" aria-hidden="true" />
                <span className="text-[15px] font-semibold text-[var(--ink)]">{agent.name}</span>
                {agent.tier === 'tier2' && (
                  <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-muted)]">
                    {t(lang, 'tier2Badge')}
                  </span>
                )}
              </div>
              <span className="text-xs font-medium text-[var(--accent)] opacity-85 group-hover:opacity-100">
                {t(lang, 'viewPanel')}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--ink-secondary)]">
              <span>
                Skills <strong className="font-mono-data text-[var(--ink)]">{agent.summary.skillCount}</strong>
                {agent.summary.systemSkillCount > 0 && (
                  <span className="text-[var(--ink-muted)]">
                    {' '}
                    (+{agent.summary.systemSkillCount} {t(lang, 'builtinSuffix')})
                  </span>
                )}
              </span>
              <span>
                Plugins{' '}
                <strong className="font-mono-data text-[var(--ink)]">
                  {agent.summary.enabledPluginCount}/{agent.summary.pluginCount}
                </strong>
              </span>
              <span>
                MCP <strong className="font-mono-data text-[var(--ink)]">{agent.summary.mcpCount}</strong>
              </span>
            </div>
            <div className="font-mono-data mt-2 truncate text-[11px] text-[var(--ink-muted)]">
              {agent.configDir}
            </div>
          </button>
        ))}
      </section>

      {/* Remote Updates Available Banner */}
      {updatableCount > 0 && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-4 py-3 text-xs">
          <div className="flex items-center gap-2 font-medium text-[var(--accent)]">
            <ArrowUpCircle className="h-4 w-4 shrink-0" />
            <span>{t(lang, 'updateAvailableBanner', { count: updatableCount })}</span>
          </div>
          {updatableGithubCount > 0 && (
            <button
              type="button"
              onClick={onOpenLiveUpdate}
              className="rounded-md bg-[var(--accent)] px-3 py-1.5 font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              {t(lang, 'updateGithubBtn')}
            </button>
          )}
        </section>
      )}

      {updatableCount === 0 && remoteErrorCount > 0 && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--warn)]/35 bg-[var(--warn-soft)] px-4 py-2.5 text-xs text-[var(--warn)]">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{t(lang, 'remoteCheckPartialError', { count: remoteErrorCount })}</span>
          </div>
        </section>
      )}

      {/* Diagnostics summary panel */}
      {visibleDiagnostics.length > 0 && !bannerClosed && (
        <section
          aria-label="Diagnostics"
          className={`rounded-lg border px-4 py-3.5 ${
            seriousDiagnostics.length > 0
              ? 'border-[var(--warn)]/35 bg-[var(--warn-soft)]'
              : 'border-[var(--border)] bg-[var(--surface)]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-[var(--ink)]">
              {seriousDiagnostics.length > 0 ? (
                <AlertTriangle className="h-4 w-4 text-[var(--warn)]" />
              ) : (
                <Info className="h-4 w-4 text-[var(--accent)]" />
              )}
              <span>
                {t(lang, 'diagSummary', { total: visibleDiagnostics.length })}
                {seriousDiagnostics.length > 0
                  ? t(lang, 'diagSerious', { count: seriousDiagnostics.length })
                  : ''}
                {lang === 'zh' ? '）' : ')'}
              </span>
            </div>

            <div className="flex items-center gap-3">
              {visibleDiagnostics.length > 3 && (
                <button
                  type="button"
                  onClick={() => setShowAllDiagnostics((v) => !v)}
                  className="text-xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {showAllDiagnostics
                    ? t(lang, 'diagCollapse')
                    : t(lang, 'diagExpand', { count: visibleDiagnostics.length })}
                </button>
              )}
              <button
                type="button"
                onClick={() => setBannerClosed(true)}
                title={t(lang, 'closeDiagBanner')}
                aria-label={t(lang, 'closeDiagBanner')}
                className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <ul className="mt-2.5 space-y-2 text-xs">
            {displayedDiagnostics.map((issue) => {
              const canFix = issue.code === 'CROSS_AGENT_LINK' || issue.code === 'BROKEN_LINK';
              const canResolveConflict =
                issue.code === 'DIVERGENT_COPY' ||
                issue.code === 'DUPLICATE_NAME' ||
                (issue.code === 'MANAGED_MOUNT_FAILED' &&
                  issue.diagnosticParams?.reason !== 'antigravity-manifest' &&
                  issue.diagnosticParams?.reason !== 'codex-disabled');
              return (
                <li
                  key={issue.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-[var(--ink-secondary)]"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    {issue.severity === 'error' ? (
                      <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--danger)]" />
                    ) : issue.severity === 'warning' ? (
                      <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--warn)]" />
                    ) : (
                      <Info className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--accent)]" />
                    )}
                    <span>
                      <strong className="font-mono-data text-[var(--ink)]">{issue.skillName}</strong>:{' '}
                      {formatDiagnosticMessage(issue, lang)}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {canFix && (
                      <button
                        type="button"
                        onClick={() => onFixDiagnostic(issue)}
                        className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                      >
                        <Wrench className="h-3 w-3" />
                        {t(lang, 'diagFixBtn')}
                      </button>
                    )}
                    {canResolveConflict && (
                      <button
                        type="button"
                        onClick={() => onOpenConflict(issue.skillName)}
                        className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                      >
                        <Wrench className="h-3 w-3" />
                        {t(lang, 'diagResolveBtn')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const fp = getSkillVersionFingerprint(skillByDiagId.get(issue.id));
                        onDismissDiagnostics([issue.id], fp ? { [issue.id]: fp } : undefined);
                      }}
                      className="rounded px-2 py-1 text-[11px] text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      {t(lang, 'dismissDiag')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Filter & search controls */}
      <section aria-label="Filters" className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['shared', t(lang, 'scopeShared', { count: counts.shared })],
                ['global', t(lang, 'scopeGlobal', { count: counts.global })],
                ['partial', t(lang, 'scopePartial', { count: counts.partial })],
                ['all', t(lang, 'scopeAll', { count: nonSystemSkills.length })],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setScopeFilter(value)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium border cursor-pointer ${
                  scopeFilter === value
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[220px] flex-1 max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t(lang, 'searchPlaceholder')}
              aria-label={t(lang, 'searchAria')}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--canvas)] py-1.5 pl-8 pr-3 text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:bg-[var(--surface)] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-3 text-xs">
          <label className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
            <span>{t(lang, 'filterSource')}</span>
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as SourceFilter)}
              className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--ink)]"
            >
              <option value="all">{t(lang, 'sourceAll')}</option>
              <option value="github">{t(lang, 'sourceGithub')}</option>
              <option value="local">{t(lang, 'sourceLocal')}</option>
              <option value="untracked">{t(lang, 'sourceUntracked')}</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
            <span>{t(lang, 'filterAgent')}</span>
            <select
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--ink)]"
            >
              <option value="all">{t(lang, 'agentAll')}</option>
              {snapshot.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyIssues}
              onChange={(e) => setOnlyIssues(e.target.checked)}
              className="rounded border-[var(--border)]"
            />
            <span>{t(lang, 'onlyIssues', { count: counts.withIssues })}</span>
          </label>

          <span className="ml-auto text-[var(--ink-muted)]">
            {t(lang, 'showingCount', { count: filteredSkills.length })}
          </span>
        </div>
      </section>

      {/* Skills Grid */}
      {filteredSkills.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-6 py-12 text-center text-sm text-[var(--ink-muted)]">
          {t(lang, 'emptySkills')}
        </div>
      ) : (
        <section aria-label="Skills List" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filteredSkills.map((skill) => {
            const hasError = skill.diagnostics.some((d) => d.severity === 'error');
            const hasWarn = skill.diagnostics.some((d) => d.severity === 'warning');
            const remoteStatus = skillUpdates[skill.id];
            const sparse = Object.hasOwn(sparseSources, skill.name) ? sparseSources[skill.name] : undefined;

            return (
              <article
                key={skill.id}
                className={`flex flex-col justify-between rounded-lg border bg-[var(--surface)] p-4 ${
                  hasError
                    ? 'border-[var(--danger)]/60'
                    : hasWarn
                      ? 'border-[var(--warn)]/60'
                      : 'border-[var(--border)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectSkill(skill)}
                      className="text-left group cursor-pointer"
                    >
                      <h3 className="text-[15px] font-semibold text-[var(--ink)] group-hover:text-[var(--accent)]">
                        {skill.displayName}
                      </h3>
                      {skill.displayName !== skill.name && (
                        <div className="font-mono-data text-[11px] text-[var(--ink-muted)]">{skill.name}</div>
                      )}
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {remoteStatus?.status === 'update-available' && (
                        <span className="rounded bg-[var(--warn-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--warn)]">
                          {t(lang, 'badgeUpdateAvailable')}
                        </span>
                      )}
                      {remoteStatus?.status === 'error' && (
                        <span
                          title={remoteStatus.error}
                          className="rounded bg-[var(--danger-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--danger)]"
                        >
                          {t(lang, 'badgeCheckError')}
                        </span>
                      )}
                      <span
                        className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                          skill.scope === 'global'
                            ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                            : skill.scope === 'partial'
                              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                        }`}
                      >
                        {skill.scope === 'global'
                          ? t(lang, 'badgeGlobal')
                          : skill.scope === 'partial'
                            ? t(lang, 'badgePartial')
                            : skill.managedScope?.mode === 'selected' && !skill.managedScope.agentIds.length
                              ? (lang === 'zh' ? '仅存入 Hub' : 'Hub storage only')
                              : t(lang, 'badgeExclusive')}
                      </span>
                    </div>
                  </div>

                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[var(--ink-secondary)] min-h-[2.4rem]">
                    {skill.description || t(lang, 'noDesc')}
                  </p>

                  {/* Agent sync badges */}
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {skill.attachments.map((att) => (
                      <span
                        key={`${att.agentId}-${att.linkPath}`}
                        title={`${att.agentName} (${att.mode}): ${att.linkPath}`}
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                          att.broken
                            ? 'border-[var(--danger)]/40 bg-[var(--danger-soft)] text-[var(--danger)]'
                            : att.mode === 'native' || att.mode === 'manifest'
                              ? 'border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink)]'
                        }`}
                      >
                        {att.agentName}
                        {att.mode === 'native' && <span className="opacity-75">· {t(lang, 'badgeNative')}</span>}
                        {att.mode === 'manifest' && <span className="opacity-75">· {t(lang, 'badgeManifest')}</span>}
                        {att.broken && <span>· {t(lang, 'badgeBroken')}</span>}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2">
                    <UpstreamLinks skill={skill} sparse={sparse} status={remoteStatus} lang={lang} />
                  </div>
                </div>

                {/* Card footer metadata */}
                <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--ink-muted)]">
                  <div className="flex min-w-0 items-center gap-1.5 truncate">
                    {skill.lock?.sourceType === 'github' ? (
                      <>
                        <GitBranch className="h-3 w-3 shrink-0 text-[var(--ink-secondary)]" />
                        <span className="truncate font-mono-data" title={skill.lock.source}>
                          {skill.lock.source}
                        </span>
                      </>
                    ) : skill.lock?.sourceType === 'local' || sparse ? (
                      <>
                        <HardDrive className="h-3 w-3 shrink-0 text-[var(--warn)]" />
                        <span className="text-[var(--warn)] font-medium">{t(lang, 'sourceLocalLabel')}</span>
                      </>
                    ) : (
                      <>
                        <HardDrive className="h-3 w-3 shrink-0" />
                        <span>{t(lang, 'sourceDirLabel')}</span>
                      </>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    {sparse && skill.lock?.sourceType !== 'github' && (
                      <button
                        type="button"
                        onClick={() => onOpenSparseDiff(skill.name)}
                        className="inline-flex items-center gap-1 font-medium text-[var(--warn)] hover:underline cursor-pointer"
                      >
                        <GitCompare className="h-3 w-3" />
                        {t(lang, 'viewSparseDiff')}
                      </button>
                    )}
                    {remoteStatus?.status === 'unmapped' && (
                      <button
                        type="button"
                        onClick={() => onBindSparseSkill(skill.name)}
                        className="inline-flex items-center gap-1 font-medium text-[var(--ink-secondary)] hover:text-[var(--accent)] cursor-pointer"
                      >
                        <Link2 className="h-3 w-3" />
                        {t(lang, 'bindUpstream')}
                      </button>
                    )}
                    {skill.lock?.updatedAt && !remoteStatus && <span>{formatShortDate(skill.lock.updatedAt)}</span>}
                    <button
                      type="button"
                      onClick={() => onSelectSkill(skill)}
                      className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      <FileCode2 className="h-3 w-3" />
                      {t(lang, 'viewDoc')}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
