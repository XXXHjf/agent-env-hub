import { useId, useState } from 'react';
import { ArrowUpRight, CheckCircle2, Database, Terminal, XCircle } from 'lucide-react';
import type { AppLanguage, EnvToolItem, RemoteCheckResult, ToolLatestInfo } from '../../../shared/types';
import { t } from '../i18n/translations';
import { resolveToolCommand, usesLtsVersion } from '../../../shared/toolCommand';
import { actionClass, CopyAction, ExternalAction } from './ActionControls';

type ServiceAction = (id: string, name: string, action: 'start' | 'stop' | 'restart') => Promise<void>;

interface EnvMonitorPanelProps {
  onServiceAction: ServiceAction;
  onUpgrade: (id: string, expectedVersion?: string) => Promise<string | undefined>;
  envTools: EnvToolItem[];
  homeDir: string;
  lang: AppLanguage;
  remoteCheck: RemoteCheckResult | null;
  onGoToSettings: () => void;
}

type Upgrade = EnvMonitorPanelProps['onUpgrade'];

function ToolActions({ tool, latest, lang, onUpgrade, onServiceAction }: {
  tool: EnvToolItem; latest?: ToolLatestInfo; lang: AppLanguage; onUpgrade: Upgrade; onServiceAction?: ServiceAction;
}) {
  const [busy, setBusy] = useState<'upgrade' | 'restart' | null>(null);
  const [notice, setNotice] = useState('');
  const usesLts = usesLtsVersion(tool.id);
  const version = latest?.latestVersion;
  const line = version?.match(/^\d+\.\d+/)?.[0];
  const template = tool.guidance?.command;
  const canUpgrade = template && (!usesLts || (template.includes('{version}') && (!version || latest.outdated)));
  async function execute(action: 'upgrade' | 'restart') {
    setBusy(action);
    setNotice(action === 'upgrade' && tool.id === 'mysql' && line && !tool.version?.startsWith(line + '.')
      ? t(lang, 'toolMySQLInPlace')
      : '');
    try {
      if (action === 'upgrade') {
        const detected = await onUpgrade(tool.id, usesLts ? version : undefined);
        setNotice(detected ? t(lang, 'toolVersionAfter', { version: detected }) : t(lang, 'toolUpgradeDone'));
      } else if (tool.service && onServiceAction) {
        await onServiceAction(tool.id, tool.service.name, 'restart');
        setNotice(t(lang, 'toolRestartDone'));
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }
  const guidance = tool.guidance;
  if (!guidance) return null;
  const command = resolveToolCommand(tool, latest);
  const javaMajor = latest?.ltsTrack?.match(/^\d+$/)?.[0];
  const download = tool.id === 'node' && /^\d+(?:\.\d+)+$/.test(version ?? '')
    ? `https://nodejs.org/download/release/v${version}/`
    : tool.id === 'mysql' && line ? `https://dev.mysql.com/downloads/mysql/${line}.html`
      : tool.id === 'java' && javaMajor ? `https://adoptium.net/temurin/releases/?version=${javaMajor}`
        : guidance.downloadUrl;
  const releaseNotes = tool.id === 'mysql' && line ? `https://dev.mysql.com/doc/relnotes/mysql/${line}/en/`
    : tool.id === 'java' && javaMajor ? `https://github.com/adoptium/temurin${javaMajor}-binaries/releases`
      : guidance.releaseNotesUrl;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <ExternalAction href={download} label={t(lang, 'downloadOfficial')} />
      <ExternalAction href={releaseNotes} label={t(lang, 'releaseNotes')} />
      {tool.installed ? canUpgrade && (
        <button className={actionClass} type="button" disabled={!!busy} onClick={() => void execute('upgrade')}>
          {busy === 'upgrade' ? t(lang, 'toolUpgrading')
            : usesLts && version ? t(lang, 'toolUpgradeTo', { version }) : t(lang, 'toolUpgrade')}
        </button>
      ) : command && <CopyAction command={command} label={t(lang, 'copyInstall')} lang={lang} />}
      {!tool.installed && !command && template?.includes('{version}') && !version && (
        <span className="text-[11px] text-[var(--ink-muted)]">{t(lang, 'checkForCommand')}</span>
      )}
      {guidance.restartCommand && onServiceAction && <button type="button" className={actionClass}
        disabled={!!busy} onClick={() => void execute('restart')}>
        {t(lang, busy === 'restart' ? 'toolRestarting' : 'toolRestart')}
      </button>}
      <span role="status" className="text-[11px] text-[var(--ink-secondary)] break-all">{notice}</span>
    </div>
  );
}

function LatestVersion({ tool, latest, checked, lang }: {
  tool: EnvToolItem; latest?: ToolLatestInfo; checked: boolean; lang: AppLanguage;
}) {
  if (!latest?.latestVersion) {
    return <span className="text-[11px] text-[var(--ink-muted)]">{t(lang, checked ? 'latestUnavailable' : 'unCheckedLatest')}</span>;
  }
  return (
    <span className={`font-mono-data inline-block whitespace-nowrap rounded px-2 py-0.5 text-[11px] ${
      latest.outdated ? 'bg-[var(--warn-soft)] text-[var(--warn)]'
        : tool.installed && tool.version ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
          : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
    }`} title={latest.source}>
      {latest.latestVersion}
    </span>
  );
}

function ServiceStatus({ id, service, lang, onAction }: {
  id: string; service: NonNullable<EnvToolItem['service']>; lang: AppLanguage; onAction?: ServiceAction;
}) {
  const [pending, setPending] = useState<'start' | 'stop' | null>(null);
  const [error, setError] = useState('');
  const status = {
    Running: 'svcRunning',
    Stopped: 'svcStopped',
    Other: 'svcUnknown',
    NotFound: 'svcNotFound',
  } as const;
  const tone = service.status === 'Running' ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
    : service.status === 'Stopped' ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
      : 'bg-[var(--surface-subtle)] text-[var(--ink-muted)]';
  if (onAction && (id === 'mysql' || id === 'postgresql') && (service.status === 'Stopped' || service.status === 'Running')) {
    const action = service.status === 'Stopped' ? 'start' : 'stop';
    const label = t(lang, action === 'start' ? 'svcStart' : 'svcStop');
    const state = t(lang, status[service.status]);
    const busy = t(lang, pending === 'start' ? 'svcStarting' : 'svcStopping');
    return (
      <>
        <button type="button" disabled={!!pending} aria-label={`${service.name} · ${state} · ${pending ? busy : label}`}
          className={`service-control rounded-full px-2.5 py-1 text-xs font-medium ${tone}`}
          onClick={async () => {
            setPending(action);
            setError('');
            try { await onAction(id, service.name, action); }
            catch (err) { setError(err instanceof Error ? err.message : String(err)); }
            finally { setPending(null); }
          }}>
          {pending ? busy : <>
            <span className="service-state inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />{state}
            </span>
            <span className="service-action">{label}</span>
          </>}
        </button>
        {error && <span role="alert" className="text-xs text-[var(--danger)] break-words">{error}</span>}
      </>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ${tone}`}
      title={service.status === 'Other' ? service.rawStatus : undefined}
    >
      <span className="h-2 w-2 rounded-full bg-current" aria-hidden="true" />
      {t(lang, status[service.status])}
    </span>
  );
}

function EnvToolsTable({ tools, title, lang, remoteCheck, onServiceAction, onUpgrade, showServices = false }: {
  tools: EnvToolItem[];
  title: string;
  lang: AppLanguage;
  remoteCheck: RemoteCheckResult | null;
  onUpgrade: Upgrade;
  showServices?: boolean;
  onServiceAction?: ServiceAction;
}) {
  const captionId = useId();
  const secondColumn = t(lang, showServices ? 'colService' : 'colCategory');

  const categoryLabels = {
    runtime: 'catRuntime',
    toolchain: 'catToolchain',
    database: 'catDatabase',
    custom: 'catCustom',
  } as const;

  return (
    <div tabIndex={0} role="region" aria-labelledby={captionId} className="table-wrapper">
      <table
        className="data-table"
        style={
          {
            '--label-2': `"${secondColumn}"`,
            '--label-3': `"${t(lang, 'colStatus')}"`,
            '--label-4': `"${t(lang, 'colCurrentVer')}"`,
            '--label-5': `"${t(lang, 'colLatestVer')}"`,
            '--label-6': `"${t(lang, 'colPath')}"`,
            '--label-7': `"${t(lang, 'actions')}"`,
          } as React.CSSProperties
        }
      >
        <caption id={captionId} className="sr-only">{title}</caption>
        <thead>
          <tr>
            <th scope="col">{t(lang, 'colTool')}</th>
            <th scope="col">{secondColumn}</th>
            <th scope="col">{t(lang, 'colStatus')}</th>
            <th scope="col">{t(lang, 'colCurrentVer')}</th>
            <th scope="col">{t(lang, 'colLatestVer')}</th>
            <th scope="col">{t(lang, 'colPath')}</th>
            <th scope="col">{t(lang, 'actions')}</th>
          </tr>
        </thead>
        <tbody>
          {tools.map((tool) => {
            const latestInfo = remoteCheck?.toolLatest[tool.id];
            const service = tool.service;
            return (
              <tr key={tool.id}>
                <th scope="row">
                  <div className="flex items-center gap-2">
                    <span>{tool.name}</span>
                    {!showServices && (
                      <code className="font-mono-data text-[11px] font-normal text-[var(--ink-muted)]">
                        {tool.command}
                      </code>
                    )}
                  </div>
                </th>
                <td className="text-xs text-[var(--ink-secondary)]">
                  {showServices ? (
                    service && service.status !== 'NotFound' ? (
                      <code className="font-mono-data break-all text-[var(--ink)]">{service.name}</code>
                    ) : '—'
                  ) : t(lang, categoryLabels[tool.category])}
                </td>
                <td className="whitespace-nowrap">
                  {tool.installed ? (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ok)]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {t(lang, 'statusInstalled')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs text-[var(--ink-muted)]">
                      <XCircle className="h-3.5 w-3.5" />
                      {t(lang, 'statusMissing')}
                    </span>
                  )}
                </td>
                <td className="font-mono-data text-xs text-[var(--ink)] whitespace-nowrap">
                  {tool.installed ? tool.version ?? t(lang, showServices ? 'versionUnavailable' : 'detectedFallback') : '—'}
                </td>
                <td className="font-mono-data text-xs whitespace-nowrap">
                  <LatestVersion tool={tool} latest={latestInfo} checked={Boolean(remoteCheck)} lang={lang} />
                </td>
                <td className="font-mono-data text-[11px] text-[var(--ink-secondary)] break-all">
                  {tool.executablePath ?? t(lang, 'notInPath')}
                </td>
                <td>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {service && <ServiceStatus id={tool.id} onAction={onServiceAction} service={service} lang={lang} />}
                    <ToolActions onUpgrade={onUpgrade} onServiceAction={onServiceAction} tool={tool} latest={latestInfo} lang={lang} />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function EnvMonitorPanel({
  envTools,
  homeDir,
  lang,
  remoteCheck,
  onGoToSettings,
  onUpgrade,
  onServiceAction,
}: EnvMonitorPanelProps) {
  const dbTools = envTools.filter((tItem) => tItem.category === 'database');
  const cliTools = envTools.filter((tItem) => tItem.category !== 'database');
  const installedCount = envTools.filter((tItem) => tItem.installed).length;
  const dbTitle = t(lang, 'dbSectionTitle');
  const cliTitle = t(lang, 'cliSectionTitle');

  return (
    <div className="space-y-6">
      {/* Database & System Services */}
      <section aria-label="Database Services" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--ink)]">
            <Database className="h-4 w-4 text-[var(--accent)]" />
            {dbTitle}
          </h2>
          <span className="text-xs text-[var(--ink-muted)]">
            {t(lang, 'dbProbedCount', { count: dbTools.length })}
          </span>
        </div>

        <EnvToolsTable onUpgrade={onUpgrade} tools={dbTools} title={dbTitle} lang={lang} remoteCheck={remoteCheck} onServiceAction={onServiceAction} showServices />
      </section>

      {/* Languages & Toolchains responsive table */}
      <section aria-label="Languages and Toolchains" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--ink)]">
            <Terminal className="h-4 w-4 text-[var(--accent)]" />
            {cliTitle}
          </h2>
          <span className="text-xs text-[var(--ink-secondary)]">
            {t(lang, 'cliReadyCount', { ready: installedCount, total: envTools.length })}
          </span>
        </div>

        <EnvToolsTable onUpgrade={onUpgrade} tools={cliTools} title={cliTitle} lang={lang} remoteCheck={remoteCheck} />

        <p className="text-xs text-[var(--ink-secondary)]">{t(lang, 'toolCommandHint')}</p>
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-muted)]">
          <span>
            {t(lang, 'customToolsHint')}{' '}
            <code className="font-mono-data rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[var(--ink)]">
              {homeDir}/.agent-env-hub/tools.config.json
            </code>
          </span>
          <button
            type="button"
            onClick={onGoToSettings}
            className="inline-flex items-center gap-0.5 font-medium text-[var(--accent)] hover:underline cursor-pointer"
          >
            {t(lang, 'goToSettings')}
            <ArrowUpRight className="h-3 w-3" />
          </button>
        </div>
      </section>
    </div>
  );
}
