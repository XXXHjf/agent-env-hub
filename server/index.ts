import { serve } from '@hono/node-server';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { stream } from 'hono/streaming';
import type {
  AppLanguage,
  AppSettings,
  CustomToolConfig,
  SkillConflictResolveResult,
  SkillDocResponse,
  SnapshotData,
  SparseSourcesMap,
} from '../shared/types.js';
import { listBackups } from './core/backup.js';
import { readCachedSnapshot } from './core/cache.js';
import { getHomePaths, isPathInside } from './core/paths.js';
import { buildProxyEnv, resolveEffectiveProxy } from './core/proxy.js';
import {
  readCustomTools,
  readSettings,
  readSparseSources,
  writeCustomTools,
  writeSettings,
  writeSparseSources,
} from './core/settings.js';
import {
  applyDemoSkillUpdate,
  buildDemoConflictInspect,
  buildDemoRemoteCheck,
  buildDemoSnapshot,
  buildDemoSparseDiff,
  buildDemoSyncCandidates,
  DEMO_BACKUPS,
  DEMO_SPARSE_SOURCES,
  getDemoSkillDoc,
} from './demo/demoData.js';
import { readSkillDocument } from './scanners/skills/junctionResolver.js';
import { runToolUpgrade } from './updaters/toolUpgrade.js';
import { resolveToolCommand, usesLtsVersion } from '../shared/toolCommand.js';
import { checkToolLatestVersions, compareSemver } from './updaters/toolLatest.js';
import { controlDatabaseService, DEFAULT_TOOL_SPECS, scanDevEnvironment } from './scanners/env/envScanner.js';
import { runFullScan } from './scanners/runFullScan.js';
import {
  fixBrokenLink,

  generateExportReport,
  togglePlugin,
  toggleSkillAttachment,
} from './updaters/mutations.js';
import { runRemoteCheck } from './updaters/remoteCheck.js';
import {
  applySparseUpdate,
  generateSparseDiff,
  markSparseSynced,
  runSkillsCliUpdate,
} from './updaters/skillActions.js';
import { saveManagedScope, withSkillLock } from './updaters/managedSkills.js';
import {
  findManagedExternalSyncCandidates, inspectSkillConflict, isSkillConflictName, resolveSkillConflict, SkillConflictError,
} from './updaters/skillConflicts.js';
import { installSkill, parseInstallRequest } from './updaters/skillInstall.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PORT = Number(process.env.PORT ?? 3847);
const HOST = '127.0.0.1';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function isLocalOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  } catch {
    return false;
  }
}

export interface CreateAppOptions {
  demoMode?: boolean;
  homeDir?: string;
}

export function createApp(options: CreateAppOptions = {}) {
  const demoMode = Boolean(options.demoMode);
  const paths = getHomePaths(options.homeDir);
  const app = new Hono();

  let memorySnapshot: SnapshotData | null = demoMode ? buildDemoSnapshot() : null;
  let demoPostUpdateConflict = false;
  let demoResolvedKeepPath: string | undefined;
  let scanInFlight: Promise<SnapshotData> | null = null;
  const activeTools = new Set<string>();
  let installingSkill = false;
  let updatingSkills = false;
  let demoSettings: AppSettings = {
    language: 'zh',
    theme: 'system',
    proxyMode: 'auto',
    customProxyUrl: '',
    dismissedDiagnostics: [],
  };
  let demoSparseSources: SparseSourcesMap = { ...DEMO_SPARSE_SOURCES };
  let demoCustomTools: CustomToolConfig[] = [];

  async function triggerScan(): Promise<SnapshotData> {
    if (demoMode) {
      memorySnapshot = buildDemoSnapshot();
      applyDemoSkillUpdate(memorySnapshot, demoPostUpdateConflict, demoResolvedKeepPath);
      return memorySnapshot;
    }
    if (!scanInFlight) {
      scanInFlight = runFullScan({ homeDir: paths.homeDir })
        .then((snap) => {
          memorySnapshot = snap;
          return snap;
        })
        .finally(() => {
          scanInFlight = null;
        });
    }
    return scanInFlight;
  }

  async function ensureSnapshot(): Promise<{ data: SnapshotData; fromCache: boolean }> {
    if (memorySnapshot) {
      return { data: memorySnapshot, fromCache: true };
    }
    if (demoMode) {
      memorySnapshot = buildDemoSnapshot();
      return { data: memorySnapshot, fromCache: false };
    }
    const cached = await readCachedSnapshot(paths.cacheFile);
    if (cached?.envTools.some((tool) => tool.id === 'node' && tool.guidance)) {
      memorySnapshot = cached;
      return { data: cached, fromCache: true };
    }
    const fresh = await triggerScan();
    return { data: fresh, fromCache: false };
  }

  // CSRF / cross-origin guard for mutating endpoints on localhost
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (!isLocalOriginAllowed(origin)) {
        return c.json({ error: '拒绝非本地来源的写操作请求' }, 403);
      }
    }
    await next();
  });

  app.get('/api/health', (c) =>
    c.json({ ok: true, host: HOST, demoMode, hasSnapshot: Boolean(memorySnapshot) }),
  );

  app.get('/api/snapshot', async (c) => {
    const { data, fromCache } = await ensureSnapshot();
    return c.json({ fromCache, snapshot: data });
  });

  app.post('/api/scan', async (c) => {
    const snapshot = await triggerScan();
    return c.json({ fromCache: false, snapshot });
  });

  app.post('/api/actions/tool-upgrade', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!DEFAULT_TOOL_SPECS.some(tool => tool.id === body?.id)) return c.json({ error: 'Unknown tool' }, 400);
    const id: string = body.id;
    if (activeTools.has(id)) return c.json({ error: '该工具正在执行操作' }, 409);
    activeTools.add(id);
    try {
      const demo = demoMode ? (await ensureSnapshot()).data : undefined;
      const tools = demo?.envTools ?? await scanDevEnvironment(paths.toolsConfigFile);
      const tool = tools.find(item => item.id === id);
      if (!tool?.installed || !tool.guidance?.command) return c.json({ error: '该工具没有可执行的升级操作。' }, 409);
      const useLts = usesLtsVersion(id);
      let latest = demo ? buildDemoRemoteCheck().toolLatest[id] : undefined;
      if (!demo && (useLts || tool.guidance.command.includes('{version}'))) {
        const settings = await readSettings(paths.settingsFile);
        const proxy = await resolveEffectiveProxy(settings);
        const versions = await checkToolLatestVersions(
          [tool], proxy, false, paths.toolLatestCacheFile, buildProxyEnv(proxy, settings.proxyMode),
        );
        latest = versions[id];
      }
      const targetVersion = useLts ? latest?.latestVersion : undefined;
      if (body.targetVersion !== undefined && body.targetVersion !== targetVersion) {
        return c.json({ error: '升级目标已变化，请重新检查远程更新。' }, 409);
      }
      const command = resolveToolCommand(tool, latest);
      if (!command) return c.json({ error: '未能获取适用于当前安装的升级版本。' }, 409);
      if (targetVersion && (!tool.version || !/^\d+\./.test(tool.version))) {
        return c.json({ error: '无法读取当前版本，请刷新本地扫描。' }, 409);
      }
      if (demo) {
        tool.version = latest?.latestVersion ?? tool.latestVersion ?? tool.version;
        return c.json({ snapshot: demo, targetVersion, targetReached: Boolean(targetVersion) });
      }
      const crossSeriesMySQL = id === 'mysql' && process.platform === 'win32' && targetVersion
        && !tool.version?.startsWith(targetVersion.split('.').slice(0, 2).join('.') + '.');
      if (targetVersion && compareSemver(tool.version, targetVersion) > 0) {
        return c.json({ error: '当前版本高于最新 LTS。' }, 409);
      }
      if (crossSeriesMySQL) {
        if (tool.version?.startsWith('8.0.') && !targetVersion.startsWith('8.4.')) {
          return c.json({ error: 'MySQL 8.0 需要先迁移到 8.4 LTS，再升级到目标版本。' }, 409);
        }
        if (tool.service?.status === 'Stopped') {
          await controlDatabaseService(id, tool.service.name, 'start');
        } else if (tool.service?.status !== 'Running') {
          return c.json({ error: '无法确认要升级的 MySQL 服务，请刷新本地扫描。' }, 409);
        }
      }
      if (!tool.guidance.command.includes('{version}')
        || (targetVersion ? compareSemver(tool.version, targetVersion) < 0 : tool.version !== latest?.latestVersion)) {
        await runToolUpgrade(command);
      }
      if (scanInFlight) await scanInFlight;
      const snapshot = await triggerScan();
      const scanned = snapshot.envTools.find(item => item.id === id);
      const targetReached = Boolean(targetVersion && scanned?.version && /^\d+\./.test(scanned.version)
        && compareSemver(scanned.version, targetVersion) === 0
        && (!crossSeriesMySQL || (scanned.service?.status === 'Running' && scanned.service.clientExecutablePath
          && scanned.service.clientExecutablePath === scanned.executablePath)));
      return c.json({ snapshot, targetVersion, targetReached });
    } catch (err) {
      const detail = err as { stderr?: string; stdout?: string; message?: string };
      return c.json({ error: (detail.stderr?.trim() || detail.stdout?.trim() || detail.message || '升级失败').slice(-2000) }, 500);
    } finally {
      activeTools.delete(id);
    }
  });

  app.post('/api/actions/database-service', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || !['mysql', 'postgresql'].includes(body.id) || typeof body.name !== 'string'
      || !['start', 'stop', 'restart'].includes(body.action)) {
      return c.json({ error: '无效的服务操作' }, 400);
    }
    if (activeTools.has(body.id)) return c.json({ error: '该工具正在执行操作' }, 409);
    const target = body.action === 'stop' ? 'Stopped' : 'Running';
    if (demoMode) {
      const snapshot = (await ensureSnapshot()).data;
      const service = snapshot.envTools.find(tool => tool.id === body.id)?.service;
      if (!service || service.name !== body.name || service.status === 'NotFound') return c.json({ error: '未找到服务' }, 404);
      service.status = target;
      service.rawStatus = target;
      return c.json({ snapshot });
    }
    activeTools.add(body.id);
    try {
      await controlDatabaseService(body.id, body.name, body.action);
      if (scanInFlight) await scanInFlight;
      const snapshot = await triggerScan();
      return c.json({ snapshot });
    } catch (error) {
      const detail = (error as { stderr?: string }).stderr?.trim();
      return c.json({ error: detail || (error instanceof Error ? error.message : '服务操作失败') }, 500);
    } finally {
      activeTools.delete(body.id);
    }
  });

  app.get('/api/skills/:id/doc', async (c) => {
    const id = c.req.param('id');
    if (demoMode) {
      const demoDoc = getDemoSkillDoc(id);
      return demoDoc ? c.json(demoDoc) : c.json({ error: '未找到对应的技能记录' }, 404);
    }

    const { data } = await ensureSnapshot();
    const skill = data.skills.find((s) => s.id === id);
    if (!skill) {
      return c.json({ error: '未找到对应的技能记录' }, 404);
    }

    const doc = await readSkillDocument(skill.canonicalPath);
    if (!doc) {
      return c.json({ error: '该技能目录下未找到可读的 SKILL.md 文件' }, 404);
    }

    const payload: SkillDocResponse = {
      id: skill.id,
      name: skill.name,
      canonicalPath: skill.canonicalPath,
      skillMdPath: doc.skillMdPath,
      rawContent: doc.rawContent,
      bodyMarkdown: doc.bodyMarkdown,
      frontmatter: doc.frontmatter,
    };
    return c.json(payload);
  });

  // Settings
  app.get('/api/settings', async (c) => {
    if (demoMode) {
      return c.json({ settings: demoSettings, effectiveProxy: 'http://127.0.0.1:7890' });
    }
    const settings = await readSettings(paths.settingsFile);
    const effectiveProxy = await resolveEffectiveProxy(settings);
    return c.json({ settings, effectiveProxy });
  });

  app.put('/api/settings', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<AppSettings>;
    if (demoMode) {
      demoSettings = {
        ...demoSettings,
        ...(body.language ? { language: body.language } : {}),
        ...(body.theme ? { theme: body.theme } : {}),
        ...(body.proxyMode ? { proxyMode: body.proxyMode } : {}),
        ...(typeof body.customProxyUrl === 'string' ? { customProxyUrl: body.customProxyUrl } : {}),
        ...(Array.isArray(body.dismissedDiagnostics)
          ? { dismissedDiagnostics: body.dismissedDiagnostics }
          : {}),
        ...(body.dismissedDiagnosticVersions && typeof body.dismissedDiagnosticVersions === 'object'
          ? { dismissedDiagnosticVersions: body.dismissedDiagnosticVersions }
          : {}),
      };
      return c.json({ settings: demoSettings, effectiveProxy: 'http://127.0.0.1:7890' });
    }
    const settings = await writeSettings(body, paths.settingsFile);
    const effectiveProxy = await resolveEffectiveProxy(settings);
    return c.json({ settings, effectiveProxy });
  });

  // Custom CLI Tools config
  app.get('/api/tools-config', async (c) => {
    if (demoMode) return c.json({ tools: demoCustomTools });
    const tools = await readCustomTools(paths.toolsConfigFile);
    return c.json({ tools });
  });

  app.put('/api/tools-config', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { tools?: CustomToolConfig[] };
    const list = Array.isArray(body.tools) ? body.tools : [];
    if (demoMode) {
      demoCustomTools = list;
      return c.json({ tools: demoCustomTools });
    }
    const saved = await writeCustomTools(list, paths.toolsConfigFile);
    const snapshot = await triggerScan();
    return c.json({ tools: saved, snapshot });
  });

  // Sparse skill upstream mappings
  app.get('/api/sparse-sources', async (c) => {
    if (demoMode) return c.json({ sparseSources: demoSparseSources });
    const sparseSources = await readSparseSources(paths.sparseSourcesFile);
    return c.json({ sparseSources });
  });

  app.put('/api/sparse-sources', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { sparseSources?: SparseSourcesMap };
    const next = body.sparseSources && typeof body.sparseSources === 'object' ? body.sparseSources : {};
    if (demoMode) {
      demoSparseSources = next;
      return c.json({ sparseSources: demoSparseSources });
    }
    const saved = await writeSparseSources(next, paths.sparseSourcesFile);
    return c.json({ sparseSources: saved });
  });

  // Backups history
  app.get('/api/backups', async (c) => {
    if (demoMode) return c.json({ backups: DEMO_BACKUPS });
    const backups = await listBackups(paths.backupsDir);
    return c.json({ backups });
  });

  app.post('/api/actions/reveal-path', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { kind?: string; id?: string } | null;
    if (typeof body?.id !== 'string' || !['skill', 'agent', 'backup'].includes(body.kind ?? '')) {
      return c.json({ error: 'Invalid directory reference' }, 400);
    }
    let directory: string | undefined;
    if (body.kind === 'backup') {
      const backups = demoMode ? DEMO_BACKUPS : await listBackups(paths.backupsDir);
      directory = backups.find((backup) => backup.id === body.id)?.path;
    } else {
      const { data } = await ensureSnapshot();
      directory = body.kind === 'skill'
        ? data.skills.find((skill) => skill.id === body.id)?.canonicalPath
        : data.agents.find((agent) => agent.id === body.id)?.configDir;
    }
    if (!directory) return c.json({ error: 'Unknown directory' }, 404);
    if (demoMode) return c.json({ ok: true, demoMode: true });
    if (!path.isAbsolute(directory) || !(await fs.stat(directory).catch(() => null))?.isDirectory()) {
      return c.json({ error: 'The directory no longer exists' }, 404);
    }
    const opener = process.platform === 'win32' ? 'explorer.exe'
      : process.platform === 'darwin' ? 'open' : 'xdg-open';
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(opener, [directory], { stdio: 'ignore', detached: true });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Could not open the directory' }, 500);
    }
  });

  // Remote update check (skills via git ls-remote + tool latest stable versions)
  app.post('/api/updates/check', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { forceRefreshTools?: boolean };
    if (demoMode) {
      const result = buildDemoRemoteCheck();
      const { data } = await ensureSnapshot();
      for (const tool of data.envTools) {
        const latest = result.toolLatest[tool.id];
        if (latest) latest.outdated = tool.installed && compareSemver(tool.version, latest.latestVersion) < 0;
      }
      for (const item of Object.values(result.skills)) {
        if (item.sourceKind === 'sparse' && demoSparseSources[item.skillName]?.trackedCommit === item.remoteCommit) {
          item.localCommit = item.remoteCommit;
          item.status = 'up-to-date';
        }
      }
      return c.json(result);
    }
    const { data } = await ensureSnapshot();
    const result = await runRemoteCheck(data, {
      forceRefreshTools: Boolean(body.forceRefreshTools),
      homeDir: paths.homeDir,
    });
    return c.json(result);
  });

  // Live NDJSON stream for `npx skills update -g`
  app.post('/api/actions/skills-update/stream', async (c) => {
    if (updatingSkills) return c.json({ error: 'An update is already running' }, 409);
    updatingSkills = true;
    c.header('Content-Type', 'application/x-ndjson; charset=utf-8');
    c.header('Cache-Control', 'no-store');
    return stream(c, async (output) => {
      const abortController = new AbortController();
      output.onAbort(() => abortController.abort());

      let writeChain = Promise.resolve();
      const send = (payload: object) => {
        writeChain = writeChain.then(async () => {
          if (output.aborted || abortController.signal.aborted) return;
          await output.writeln(JSON.stringify(payload));
        });
        return writeChain;
      };
      const log = (line: string) => {
        void send({ line });
      };

      try {
        if (demoMode) {
          await send({ line: '[demo] Checking global skills via npx skills update -g...' });
          await output.sleep(250);
          if (abortController.signal.aborted) return;
          await send({ line: '[demo] Updated modern-web-guidance (64a6d70 -> 9c881f2)' });
          await output.sleep(250);
          if (abortController.signal.aborted) return;
          demoPostUpdateConflict = true;
          demoResolvedKeepPath = undefined;
          const snapshot = await triggerScan();
          await send({ code: 0, snapshot, syncCandidates: buildDemoSyncCandidates() });
          return;
        }

        const settings = await readSettings(paths.settingsFile);
        const effectiveProxy = await resolveEffectiveProxy(settings);
        const proxyEnv = buildProxyEnv(effectiveProxy, settings.proxyMode);

        await send({
          line: effectiveProxy
            ? `Using proxy: ${effectiveProxy}`
            : 'Direct network mode (no HTTP proxy)',
        });

        const code = await runSkillsCliUpdate(proxyEnv, log, { signal: abortController.signal });
        if (abortController.signal.aborted) return;

        if (scanInFlight) await scanInFlight.catch(() => {});
        const snapshot = await triggerScan().catch((err: unknown) => {
          log('Could not refresh the snapshot: ' + String(err));
          return undefined;
        });
        const syncCandidates = snapshot ? await findManagedExternalSyncCandidates(snapshot, paths.homeDir).catch(() => []) : [];
        await send({ code, snapshot, syncCandidates });
      } catch (err) {
        if (!abortController.signal.aborted) {
          const error = err instanceof Error ? err.message : 'Update failed';
          await send({ code: 1, error, syncCandidates: [] });
        }
      } finally {
        updatingSkills = false;
      }
    });
  });

  app.post('/api/actions/conflicts/inspect', async (c) => {
    const body = await c.req.json().catch(() => null);
    const { skillName, keepPath } = body ?? {};
    if (typeof skillName !== 'string' || !isSkillConflictName(skillName)) {
      return c.json({ error: '技能名称必须是有效的单段目录名。' }, 400);
    }
    if (keepPath !== undefined && (typeof keepPath !== 'string' || !keepPath.trim())) {
      return c.json({ error: '请输入有效的保留路径。' }, 400);
    }
    try {
      if (demoMode) {
        if (!demoPostUpdateConflict) return c.json({ error: '未找到可修复的同名技能冲突。' }, 404);
        return c.json(buildDemoConflictInspect(skillName, keepPath));
      }
      const { data } = await ensureSnapshot();
      return c.json(await inspectSkillConflict(skillName, data, { keepPath, homeDir: paths.homeDir }));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, err instanceof SkillConflictError ? err.status : 500);
    }
  });

  app.post('/api/actions/conflicts/resolve', async (c) => {
    const body = await c.req.json().catch(() => null);
    const { skillName, keepPath } = body ?? {};
    if (typeof skillName !== 'string' || !isSkillConflictName(skillName)) {
      return c.json({ error: '技能名称必须是有效的单段目录名。' }, 400);
    }
    if (typeof keepPath !== 'string' || !keepPath.trim()) {
      return c.json({ error: '请输入有效的保留路径。' }, 400);
    }
    try {
      let result: SkillConflictResolveResult;
      if (demoMode) {
        if (!demoPostUpdateConflict) return c.json({ error: '未找到可修复的同名技能冲突。' }, 404);
        const inspected = buildDemoConflictInspect(skillName, keepPath);
        const keptPath = inspected.managedPath!;
        const removedPaths = inspected.copies.filter(copy => !copy.isManaged).map(copy => copy.canonicalPath);
        const backupSources = inspected.selectedKeepPath === keptPath ? removedPaths : [keptPath, ...removedPaths];
        result = {
          skillName, keptPath, removedPaths, relinkedPaths: inspected.mountConflicts.map(mount => mount.entryPath),
          backupPaths: backupSources.map((_, index) => inspected.backupDirPreview + '/demo-resolve-' + (index + 1)),
        };
        demoResolvedKeepPath = inspected.selectedKeepPath;
        demoPostUpdateConflict = false;
      } else {
        const { data } = await ensureSnapshot();
        result = await resolveSkillConflict(skillName, keepPath, data, paths.homeDir);
        if (scanInFlight) await scanInFlight.catch(() => {});
      }
      const snapshot = await triggerScan();
      return c.json({ ok: true, result, snapshot });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, err instanceof SkillConflictError ? err.status : 500);
    }
  });

  app.post('/api/actions/skills-install/stream', async (c) => {
    if (!c.req.header('content-type')?.startsWith('application/json')) {
      return c.json({ error: 'Expected JSON' }, 415);
    }
    const { data } = await ensureSnapshot();
    let request: ReturnType<typeof parseInstallRequest>;
    try {
      request = parseInstallRequest(await c.req.json(), data);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid skill installation request' }, 400);
    }
    if (installingSkill) return c.json({ error: 'An installation is already running' }, 409);
    installingSkill = true;
    c.header('Content-Type', 'application/x-ndjson; charset=utf-8');
    c.header('Cache-Control', 'no-store');
    return stream(c, async (output) => {
      const send = (payload: object) => output.writeln(JSON.stringify(payload));
      const log = (line: string) => { void send({ line }); };
      try {
        if (demoMode) {
          await send({ line: `[demo] Installing ${request.repository}` });
          await output.sleep(350);
          await send({ line: '[demo] Installation complete' });
          await send({ code: 0, snapshot: data });
          return;
        }
        const settings = await readSettings(paths.settingsFile);
        const proxy = await resolveEffectiveProxy(settings);
        const env = buildProxyEnv(proxy, settings.proxyMode);
        const code = await installSkill(request, data, env, log);
        if (scanInFlight) await scanInFlight.catch(() => {});
        const snapshot = await triggerScan().catch((err: unknown) => {
          log('Could not refresh the snapshot: ' + String(err));
          return undefined;
        });
        await send({ code, snapshot });
      } catch (err) {
        const error = err instanceof Error ? err.message : 'Installation failed';
        await send({ code: 1, error });
      } finally {
        installingSkill = false;
      }
    });
  });

  // Sparse skill diff & apply
  app.post('/api/actions/sparse/diff', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { skillName?: string };
    const skillName = body.skillName?.trim();
    if (!skillName) return c.json({ error: '缺少 skillName' }, 400);

    if (demoMode) {
      return c.json(buildDemoSparseDiff(skillName));
    }

    const [{ data }, sparseMap, settings] = await Promise.all([
      ensureSnapshot(),
      readSparseSources(paths.sparseSourcesFile),
      readSettings(paths.settingsFile),
    ]);
    const skill = data.skills.find((s) => s.name === skillName);
    const mapping = sparseMap[skillName];
    if (!skill) return c.json({ error: `未找到技能: ${skillName}` }, 404);
    if (!mapping?.repoUrl) return c.json({ error: `技能 ${skillName} 尚未绑定上游仓库` }, 400);

    const effectiveProxy = await resolveEffectiveProxy(settings);
    const proxyEnv = buildProxyEnv(effectiveProxy, settings.proxyMode);
    const result = await generateSparseDiff(skillName, skill.canonicalPath, mapping, proxyEnv, paths.homeDir);
    return c.json(result);
  });

  app.post('/api/actions/sparse/apply', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { skillName?: string };
    const skillName = body.skillName?.trim();
    if (!skillName) return c.json({ error: '缺少 skillName' }, 400);

    if (demoMode) {
      return c.json({ ok: true, demoMode: true, commit: 'c4519b77', snapshot: memorySnapshot });
    }

    const [{ data }, sparseMap, settings] = await Promise.all([
      ensureSnapshot(),
      readSparseSources(paths.sparseSourcesFile),
      readSettings(paths.settingsFile),
    ]);
    const skill = data.skills.find((s) => s.name === skillName);
    const mapping = sparseMap[skillName];
    if (!skill) return c.json({ error: `未找到技能: ${skillName}` }, 404);
    if (!mapping?.repoUrl) return c.json({ error: `技能 ${skillName} 尚未绑定上游仓库` }, 400);

    const effectiveProxy = await resolveEffectiveProxy(settings);
    const proxyEnv = buildProxyEnv(effectiveProxy, settings.proxyMode);
    const res = await applySparseUpdate(skillName, skill.canonicalPath, mapping, proxyEnv, paths.homeDir);
    const snapshot = await triggerScan();
    return c.json({ ok: true, ...res, snapshot });
  });

  app.post('/api/actions/sparse/mark-synced', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { skillName?: string; remoteCommit?: string } | null;
    const skillName = typeof body?.skillName === 'string' ? body.skillName.trim() : '';
    const expectedCommit = typeof body?.remoteCommit === 'string' ? body.remoteCommit : '';
    if (!skillName || !/^[a-f\d]{7,40}$/i.test(expectedCommit)) {
      return c.json({ error: 'Expected a skill name and the previewed commit' }, 400);
    }
    if (demoMode) {
      const diff = buildDemoSparseDiff(skillName);
      if (diff.remoteCommit !== expectedCommit || diff.changedFiles.length) {
        return c.json({ error: 'The preview must have matching content' }, 409);
      }
      if (demoSparseSources[skillName]) {
        demoSparseSources[skillName] = { ...demoSparseSources[skillName], trackedCommit: diff.remoteCommit };
      }
      return c.json({ ok: true, commit: diff.remoteCommit });
    }
    const [{ data }, sparseMap, settings] = await Promise.all([
      ensureSnapshot(),
      readSparseSources(paths.sparseSourcesFile),
      readSettings(paths.settingsFile),
    ]);
    const skill = data.skills.find((item) => item.name === skillName && item.scope !== 'system');
    const mapping = sparseMap[skillName];
    if (!skill || !mapping?.repoUrl) return c.json({ error: 'Unknown sparse skill' }, 404);
    try {
      const proxy = await resolveEffectiveProxy(settings);
      const result = await markSparseSynced(
        skillName, skill.canonicalPath, mapping, expectedCommit, buildProxyEnv(proxy, settings.proxyMode), paths.homeDir,
      );
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Could not mark the skill as synced' }, 409);
    }
  });

  // Safe mutations with dryRun preview & backup
  app.post('/api/actions/fix-diagnostic', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      diagnosticId?: string;
      dryRun?: boolean;
    };
    const { data } = await ensureSnapshot();
    const diag = data.diagnostics.find((d) => d.id === body.diagnosticId);
    if (!diag) return c.json({ error: '未找到对应的诊断记录' }, 404);

    if (demoMode) {
      return c.json({
        preview: {
          action: diag.code,
          description: `[Demo] Fix ${diag.skillName}`,
          targetFiles: diag.paths,
          backupDirPreview: '~/.agent-env-hub/backups',
          diffText: diag.paths.join('\n'),
        },
        snapshot: data,
      });
    }

    const dryRun = body.dryRun !== false;
    if (diag.code === 'BROKEN_LINK') {
      const preview = await fixBrokenLink(diag.paths[0], data, dryRun, paths.homeDir);
      const snapshot = dryRun ? data : await triggerScan();
      return c.json({ preview, snapshot });
    }

    return c.json({ error: `该诊断类型 (${diag.code}) 暂不支持自动修复` }, 400);
  });

  app.post('/api/skills/:id/scope', async (c) => {
    if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'Expected JSON' }, 415);
    if (demoMode) return c.json({ error: 'Demo mode is read-only.' }, 400);
    const { data } = await ensureSnapshot();
    const skill = data.skills.find(s => s.id === c.req.param('id'));
    if (!skill) return c.json({ error: 'Unknown skill. Rescan first.' }, 404);
    try {
      const scope = await c.req.json();
      await withSkillLock(() => saveManagedScope(paths, data, skill, scope));
      if (scanInFlight) await scanInFlight;
      const snapshot = await triggerScan();
      return c.json({ snapshot, skillId: snapshot.skills.find(s => s.name === skill.name && s.managedScope)?.id });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 409);
    }
  });

  app.post('/api/actions/toggle-skill-mount', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      skillId?: string;
      agentId?: string;
      enable?: boolean;
      dryRun?: boolean;
    };
    if (!body.skillId || !body.agentId || typeof body.enable !== 'boolean') {
      return c.json({ error: '缺少必要参数 skillId / agentId / enable' }, 400);
    }

    const { data } = await ensureSnapshot();
    const skill = data.skills.find((s) => s.id === body.skillId);
    if (!skill) return c.json({ error: '未找到技能记录' }, 404);

    if (skill.managedScope) return c.json({ error: 'Edit the managed scope for this skill.' }, 409);
    if (demoMode) {
      return c.json({
        preview: {
          action: 'toggle-skill-mount',
          description: `[Demo] ${body.enable ? 'Mount' : 'Unmount'} ${skill.name} on ${body.agentId}`,
          targetFiles: [`~/${body.agentId}/skills/${skill.name}`],
          backupDirPreview: '~/.agent-env-hub/backups',
          diffText: `${body.enable ? 'LINK' : 'UNLINK'} ${skill.name}`,
        },
        snapshot: data,
      });
    }

    const dryRun = body.dryRun !== false;
    const preview = await toggleSkillAttachment(
      skill,
      body.agentId,
      body.enable,
      data,
      dryRun,
      paths.homeDir,
    );
    const snapshot = dryRun ? data : await triggerScan();
    return c.json({ preview, snapshot });
  });

  app.post('/api/actions/toggle-plugin', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      agentId?: string;
      pluginId?: string;
      enabled?: boolean;
      dryRun?: boolean;
    };
    if (!body.agentId || !body.pluginId || typeof body.enabled !== 'boolean') {
      return c.json({ error: '缺少必要参数 agentId / pluginId / enabled' }, 400);
    }

    const { data } = await ensureSnapshot();
    if (demoMode) {
      return c.json({
        preview: {
          action: 'toggle-plugin',
          description: `[Demo] ${body.enabled ? 'Enable' : 'Disable'} ${body.pluginId}`,
          targetFiles: [`~/${body.agentId}/config`],
          backupDirPreview: '~/.agent-env-hub/backups',
          diffText: `- enabled = ${!body.enabled}\n+ enabled = ${body.enabled}`,
        },
        snapshot: data,
      });
    }

    const dryRun = body.dryRun !== false;
    const preview = await togglePlugin(
      body.agentId,
      body.pluginId,
      body.enabled,
      data,
      dryRun,
      paths.homeDir,
    );
    const snapshot = dryRun ? data : await triggerScan();
    return c.json({ preview, snapshot });
  });

  // Redacted environment snapshot export
  app.get('/api/export', async (c) => {
    const format = c.req.query('format') === 'json' ? 'json' : 'markdown';
    const lang: AppLanguage = c.req.query('lang') === 'en' ? 'en' : 'zh';
    const { data } = await ensureSnapshot();
    const content = generateExportReport(data, format, lang);
    const ext = format === 'json' ? 'json' : 'md';
    return new Response(content, {
      status: 200,
      headers: {
        'content-type': format === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
        'content-disposition': `attachment; filename="agent-env-snapshot.${ext}"`,
      },
    });
  });

  // Safe static asset serving independent of process.cwd() (crucial for npx / global CLI!)
  const distClientDir = path.resolve(__dirname, '..', 'client');
  if (fsSync.existsSync(distClientDir)) {
    app.get('*', async (c) => {
      const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
      const safeRel = reqPath.replace(/^\/+/, '');
      const candidate = path.resolve(distClientDir, safeRel);

      if (isPathInside(candidate, distClientDir)) {
        try {
          const stat = await fs.stat(candidate);
          if (stat.isFile()) {
            const ext = path.extname(candidate).toLowerCase();
            const buf = await fs.readFile(candidate);
            return new Response(buf, {
              status: 200,
              headers: { 'content-type': MIME_TYPES[ext] ?? 'application/octet-stream' },
            });
          }
        } catch {
          // Fall through to SPA index.html
        }
      }

      const html = await fs.readFile(path.join(distClientDir, 'index.html'), 'utf8');
      return c.html(html);
    });
  }

  return app;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isDirectRun) {
  const app = createApp();
  serve({ fetch: app.fetch, hostname: HOST, port: DEFAULT_PORT }, (info) => {
    console.log(`[agent-env-hub] Local API listening on http://${HOST}:${info.port}`);
  });
}
