import { useEffect, useId, useRef, useState } from 'react';
import {
  Blocks,
  Cpu,
  FileCode2,
  FolderCog,
  Plug,
  Slash,
} from 'lucide-react';
import type { AgentDetail, AgentDetection, AppLanguage, SkillRecord } from '../../../shared/types';
import { t } from '../i18n/translations';
import { getAgentGuidance } from '../utils/agentGuidance';
import { CopyAction, ExternalAction, RevealAction } from './ActionControls';

interface AgentDetailPanelProps {
  agent: AgentDetection;
  detail: AgentDetail;
  allSkills: SkillRecord[];
  lang: AppLanguage;
  platform?: string;
  onSelectSkill: (skill: SkillRecord) => void;
  onTogglePlugin: (agentId: string, pluginId: string, enabled: boolean) => void;
}

type SubTabId = 'skills' | 'plugins' | 'mcp';

export function AgentDetailPanel({
  agent,
  detail,
  allSkills,
  lang,
  platform,
  onSelectSkill,
  onTogglePlugin,
}: AgentDetailPanelProps) {
  const baseId = useId();
  const [activeTab, setActiveTab] = useState<SubTabId>('skills');
  const panelRefs = useRef<Record<SubTabId, HTMLDivElement | null>>({
    skills: null,
    plugins: null,
    mcp: null,
  });

  useEffect(() => {
    setActiveTab('skills');
  }, [agent.id]);

  useEffect(() => {
    const cleanups: Array<() => void> = [];
    (['skills', 'plugins', 'mcp'] as SubTabId[]).forEach((tabId) => {
      const el = panelRefs.current[tabId];
      if (!el) return;
      const handler = () => setActiveTab(tabId);
      el.addEventListener('beforematch', handler);
      cleanups.push(() => el.removeEventListener('beforematch', handler));
    });
    return () => cleanups.forEach((fn) => fn());
  }, []);

  const skillLookup = new Map(allSkills.map((s) => [s.id, s]));
  const guidance = getAgentGuidance(agent, platform);

  const tabs: Array<{ id: SubTabId; label: string; count: number }> = [
    {
      id: 'skills',
      label: t(lang, 'tabSkills'),
      count: detail.skills.length + detail.systemSkills.length,
    },
    { id: 'plugins', label: t(lang, 'tabPlugins'), count: detail.plugins.length },
    { id: 'mcp', label: t(lang, 'tabMcp'), count: detail.mcpServers.length },
  ];

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = e.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
      setActiveTab(tabs[next].id);
      document.getElementById(`${baseId}-tab-${tabs[next].id}`)?.focus();
    }
  };

  const modeBadge = (mode: string) => {
    if (mode === 'junction') return `${t(lang, 'modeJunction')}`;
    if (mode === 'symlink') return t(lang, 'modeSymlink');
    if (mode === 'directory') return t(lang, 'modeDirectory');
    if (mode === 'native') return `${t(lang, 'modeNative')} (~/.agents/skills)`;
    if (mode === 'manifest') return t(lang, 'modeManifest');
    return mode;
  };

  return (
    <div className="space-y-5">
      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-lg font-semibold text-[var(--ink)]">{agent.name}</h2>
              {agent.executablePath && (
                <code className="font-mono-data rounded bg-[var(--surface-subtle)] px-2 py-0.5 text-xs">
                  {agent.cliVersion ? `v${agent.cliVersion}` : t(lang, 'versionUnavailable')}
                </code>
              )}
              <span className="rounded bg-[var(--ok-soft)] px-2 py-0.5 text-xs font-medium text-[var(--ok)]">
                {t(lang, 'installedBadge')}
              </span>
              <span className="rounded bg-[var(--surface-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                {agent.tier === 'tier1' ? t(lang, 'tier1Badge') : t(lang, 'tier2Badge')}
              </span>
            </div>
            <div className="mt-2 space-y-1 text-xs text-[var(--ink-secondary)]">
              <div className="flex flex-wrap items-center gap-2">
                <FolderCog className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                <span>{t(lang, 'configDirLabel')}</span>
                <code className="font-mono-data text-[var(--ink)]">{detail.configDir}</code>
                <RevealAction kind="agent" id={agent.id} lang={lang} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Blocks className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                <span>{t(lang, 'skillsDirLabel')}</span>
                <code className="font-mono-data text-[var(--ink)]">{detail.skillsDir}</code>
              </div>
              {agent.executablePath && (
                <div className="flex flex-wrap items-center gap-2">
                  <Cpu className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                  <span>{t(lang, 'cliPathLabel')}</span>
                  <code className="font-mono-data text-[var(--ink)]">{agent.executablePath}</code>
                </div>
              )}
            </div>
          </div>
          {guidance && (
            <div className="flex flex-wrap items-center gap-1.5">
              <ExternalAction href={guidance.releases} label={t(lang, 'releaseNotes')} />
              {guidance.command && <CopyAction command={guidance.command} lang={lang} label={t(lang, 'copyUpgrade')} />}
            </div>
          )}
        </div>

        {/* Sub-tablist inside Agent Panel */}
        <div
          className="sub-tablist mt-5"
          role="tablist"
          aria-label={`${agent.name} sections`}
          {...({ focusgroup: 'tablist nomemory' } as Record<string, string>)}
        >
          {tabs.map((tab, idx) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`${baseId}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                {...(selected ? ({ focusgroupstart: '' } as Record<string, string>) : {})}
              >
                {tab.label}{' '}
                <span className="font-mono-data ml-1 rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)]">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="sub-tabpanel-stack">
          {/* Panel 1: Skills */}
          <div
            ref={(el) => {
              panelRefs.current.skills = el;
            }}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-skills`}
            tabIndex={activeTab === 'skills' ? 0 : undefined}
            {...(activeTab !== 'skills' ? ({ hidden: 'until-found' } as Record<string, string>) : {})}
          >
            <div className="pt-5 space-y-6">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink)]">
                  {t(lang, 'userSkillsHeading', { count: detail.skills.length })}
                </h3>
                {detail.skills.length === 0 ? (
                  <p className="mt-2 text-xs text-[var(--ink-muted)]">{t(lang, 'noUserSkills')}</p>
                ) : (
                  <div className="mt-3 grid gap-2.5 md:grid-cols-2">
                    {detail.skills.map((entry) => {
                      const fullRecord = skillLookup.get(entry.id);
                      return (
                        <div
                          key={`${entry.id}-${entry.entryPath}`}
                          className="flex flex-col justify-between rounded-md border border-[var(--border)] bg-[var(--canvas)]/60 p-3.5"
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-medium text-[var(--ink)]">{entry.displayName}</span>
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] ${
                                  entry.broken
                                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : entry.mode === 'native' || entry.mode === 'manifest'
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                      : entry.mode === 'directory'
                                        ? 'bg-[var(--surface)] border border-[var(--border)] text-[var(--ink-secondary)]'
                                        : 'bg-[var(--ok-soft)] text-[var(--ok)]'
                                }`}
                              >
                                {entry.broken ? t(lang, 'badgeBroken') : modeBadge(entry.mode)}
                              </span>
                            </div>
                            <p className="mt-1 line-clamp-2 text-xs text-[var(--ink-secondary)]">
                              {entry.description || t(lang, 'noDesc')}
                            </p>
                          </div>

                          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--border)] pt-2 text-[11px] text-[var(--ink-muted)]">
                            <span className="truncate font-mono-data" title={entry.entryPath}>
                              {entry.sharedWithAgents.length > 0
                                ? t(lang, 'sharedToolsCount', { count: entry.sharedWithAgents.length + 1 })
                                : t(lang, 'exclusiveToAgent')}
                            </span>
                            {fullRecord && (
                              <button
                                type="button"
                                onClick={() => onSelectSkill(fullRecord)}
                                className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent)] hover:underline cursor-pointer"
                              >
                                <FileCode2 className="h-3 w-3" />
                                {t(lang, 'previewBtn')}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {detail.disabledSharedSkills.length > 0 && (
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--ink)]">
                    <Slash className="h-3.5 w-3.5 text-[var(--warn)]" />
                    {t(lang, 'disabledSharedHeading', { count: detail.disabledSharedSkills.length })}
                  </h3>
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">
                    {t(lang, 'disabledSharedHint', { agent: agent.name })}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {detail.disabledSharedSkills.map((item) => (
                      <span
                        key={item.name}
                        className="font-mono-data rounded border border-[var(--warn)]/35 bg-[var(--warn-soft)] px-2 py-1 text-xs text-[var(--warn)]"
                      >
                        {item.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {detail.systemSkills.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold text-[var(--ink)]">
                    {t(lang, 'systemSkillsHeading', { count: detail.systemSkills.length })}
                  </h3>
                  <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {detail.systemSkills.map((sys) => {
                      const fullRecord = skillLookup.get(sys.id);
                      return (
                        <div
                          key={sys.id}
                          className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-[var(--ink)] truncate">{sys.displayName}</div>
                            <div className="font-mono-data text-[11px] text-[var(--ink-muted)] truncate">
                              .system/{sys.name}
                            </div>
                          </div>
                          {fullRecord && (
                            <button
                              type="button"
                              onClick={() => onSelectSkill(fullRecord)}
                              className="shrink-0 text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              {t(lang, 'docShort')}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Panel 2: Plugins */}
          <div
            ref={(el) => {
              panelRefs.current.plugins = el;
            }}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-plugins`}
            tabIndex={activeTab === 'plugins' ? 0 : undefined}
            {...(activeTab !== 'plugins' ? ({ hidden: 'until-found' } as Record<string, string>) : {})}
          >
            <div className="pt-5 space-y-6">
              {detail.plugins.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)]">{t(lang, 'noPlugins')}</p>
              ) : (
                <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
                  {detail.plugins.map((pl) => (
                    <div key={pl.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[var(--ink)]">{pl.name}</span>
                          {pl.source && (
                            <span className="font-mono-data rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)]">
                              @{pl.source}
                            </span>
                          )}
                          {pl.version && (
                            <span className="font-mono-data text-xs text-[var(--ink-secondary)]">
                              v{pl.version}
                            </span>
                          )}
                        </div>
                        {(pl.installPath || pl.cachedVersions?.length) && (
                          <div className="font-mono-data mt-1 truncate text-[11px] text-[var(--ink-muted)]">
                            {pl.installPath
                              ? pl.installPath
                              : t(lang, 'cachedVerLabel', { versions: pl.cachedVersions?.join(', ') ?? '' })}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <span
                          className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            pl.enabled
                              ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                              : 'bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                          }`}
                        >
                          {pl.enabled ? t(lang, 'pluginEnabled') : t(lang, 'pluginDisabled')}
                        </span>
                        {detail.supportsPluginToggle && (
                          <button
                            type="button"
                            onClick={() => onTogglePlugin(agent.id, pl.id, !pl.enabled)}
                            className="rounded border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-0.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                          >
                            {pl.enabled ? t(lang, 'pluginToggleDisable') : t(lang, 'pluginToggleEnable')}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {detail.pluginCacheEntries.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold text-[var(--ink)]">
                    {t(lang, 'pluginCacheHeading', { count: detail.pluginCacheEntries.length })}
                  </h3>
                  <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {detail.pluginCacheEntries.map((c) => (
                      <div
                        key={`${c.marketplace}/${c.name}`}
                        className="rounded-md border border-[var(--border)] bg-[var(--canvas)]/60 px-3 py-2 text-xs"
                      >
                        <div className="font-medium text-[var(--ink)] truncate">{c.name}</div>
                        <div className="font-mono-data text-[11px] text-[var(--ink-muted)] truncate">
                          {c.marketplace}
                        </div>
                        <div className="font-mono-data mt-1 text-[11px] text-[var(--ink-secondary)] truncate">
                          {c.versions.length > 0 ? c.versions.join(', ') : t(lang, 'noVersionDir')}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Panel 3: MCP */}
          <div
            ref={(el) => {
              panelRefs.current.mcp = el;
            }}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-mcp`}
            tabIndex={activeTab === 'mcp' ? 0 : undefined}
            {...(activeTab !== 'mcp' ? ({ hidden: 'until-found' } as Record<string, string>) : {})}
          >
            <div className="pt-5">
              {detail.mcpServers.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)]">
                  {t(lang, 'noMcp', { count: detail.configFilesRead.length })}
                </p>
              ) : (
                <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
                  {detail.mcpServers.map((mcp) => (
                    <div key={mcp.name} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Plug className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                          <span className="font-medium text-[var(--ink)]">{mcp.name}</span>
                          <span className="font-mono-data rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)]">
                            {mcp.transport}
                          </span>
                        </div>
                        {(mcp.command || mcp.url) && (
                          <div className="font-mono-data mt-1 truncate text-[11px] text-[var(--ink-muted)]">
                            {mcp.command ?? mcp.url}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono-data text-[11px] text-[var(--ink-muted)]">
                          {mcp.sourceFile}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 font-medium ${
                            mcp.enabled
                              ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                              : 'bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                          }`}
                        >
                          {mcp.enabled ? t(lang, 'mcpEnabled') : t(lang, 'mcpDisabled')}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
