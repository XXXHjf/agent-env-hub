import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { EnvToolItem, WindowsServiceStatus } from '../../../shared/types.js';
import { getHomePaths } from '../../core/paths.js';
import { readCustomTools } from '../../core/settings.js';
import { probeVersion } from '../versionProbe.js';
import { getToolGuidance, type ToolHost } from './toolGuidance.js';

const execFileAsync = promisify(execFile);

export interface ToolSpec {
  id: string;
  name: string;
  category: EnvToolItem['category'];
  command: string;
  versionArgs: string[];
  servicePattern?: RegExp;
  parseVersion?: (output: string) => string | undefined;
}

const semverRegex = /v?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)/;

function defaultParseVersion(output: string): string | undefined {
  const firstLine = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!firstLine) return undefined;
  const match = firstLine.match(semverRegex);
  return match ? match[1] : firstLine.slice(0, 48);
}

export const DEFAULT_TOOL_SPECS: ToolSpec[] = [
  {
    id: 'node',
    name: 'Node.js',
    category: 'runtime',
    command: 'node',
    versionArgs: ['-v'],
  },
  {
    id: 'npm',
    name: 'npm',
    category: 'toolchain',
    command: 'npm',
    versionArgs: ['-v'],
  },
  {
    id: 'pnpm',
    name: 'pnpm',
    category: 'toolchain',
    command: 'pnpm',
    versionArgs: ['-v'],
  },
  {
    id: 'python',
    name: 'Python',
    category: 'runtime',
    command: 'python',
    versionArgs: ['--version'],
  },
  {
    id: 'java',
    name: 'Java (JDK)',
    category: 'runtime',
    command: 'java',
    versionArgs: ['-version'],
    parseVersion(output) {
      const build = output.match(/\bRuntime Environment[^\r\n]*\(build (\d+(?:\.\d+)+\+\d+)/i)?.[1];
      const m = output.match(/version\s+"([^"]+)"/i) ?? output.match(semverRegex);
      return build ?? m?.[1];
    },
  },
  {
    id: 'maven',
    name: 'Maven',
    category: 'toolchain',
    command: 'mvn',
    versionArgs: ['-v'],
    parseVersion(output) {
      const m = output.match(/Apache Maven\s+([0-9.]+)/i) ?? output.match(semverRegex);
      return m ? m[1] : undefined;
    },
  },
  {
    id: 'git',
    name: 'Git',
    category: 'toolchain',
    command: 'git',
    versionArgs: ['--version'],
  },
  {
    id: 'gh',
    name: 'GitHub CLI (gh)',
    category: 'toolchain',
    command: 'gh',
    versionArgs: ['--version'],
  },
  {
    id: 'cargo',
    name: 'Rust (cargo)',
    category: 'toolchain',
    command: 'cargo',
    versionArgs: ['--version'],
  },
  {
    id: 'mysql',
    name: 'MySQL',
    category: 'database',
    command: 'mysql',
    versionArgs: ['--version'],
    servicePattern: /mysql/i,
    parseVersion(output) {
      const m = output.match(/\bVer\s+(\d+(?:\.\d+)+)/i) ?? output.match(semverRegex);
      return m ? m[1] : undefined;
    },
  },
  {
    id: 'postgresql',
    name: 'PostgreSQL',
    category: 'database',
    command: 'psql',
    versionArgs: ['--version'],
    servicePattern: /postgres/i,
  },
];

async function loadCustomToolSpecs(configFile: string): Promise<ToolSpec[]> {
  const customList = await readCustomTools(configFile);
  return customList.map((t) => ({
    id: t.id,
    name: t.name,
    category: t.category,
    command: t.command,
    versionArgs: t.versionArgs,
    servicePattern: t.servicePattern ? new RegExp(t.servicePattern, 'i') : undefined,
  }));
}

async function resolveExecutable(command: string): Promise<string | undefined> {
  try {
    const bin = process.platform === 'win32' ? 'where.exe' : 'which';
    const { stdout } = await execFileAsync(bin, [command], {
      timeout: 2000,
      windowsHide: true,
    });
    const candidates = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (candidates.length === 0) return undefined;
    if (process.platform === 'win32') {
      const preferred = candidates.find((c) => /\.(exe|cmd|bat|ps1)$/i.test(c));
      return preferred ?? candidates[0];
    }
    return candidates[0];
  } catch {
    return undefined;
  }
}

async function probeSingleTool(
  spec: ToolSpec,
  services: RawOsService[],
): Promise<EnvToolItem> {
  const start = Date.now();
  let serviceExecutable: string | undefined;
  let service: WindowsServiceStatus | undefined;
  if (spec.servicePattern) {
    const matches = services.filter(
      (s) => spec.servicePattern!.test(s.Name) || spec.servicePattern!.test(s.DisplayName),
    );
    const matched = matches[0];
    if (matches.length > 1) {
      service = { name: matches.map(s => s.Name).join(', '), displayName: '', status: 'Other', rawStatus: 'Multiple matching services' };
    } else if (matched) {
      if (spec.id === 'mysql' && process.platform === 'win32') {
        const serverPath = matched.PathName?.match(/^\s*"?([A-Za-z]:\\[^"]*?\\mysqld\.exe)(?:"|\s|$)/i)?.[1];
        if (serverPath) {
          const clientPath = path.win32.join(path.win32.dirname(serverPath), 'mysql.exe');
          serviceExecutable = await fs.access(clientPath).then(() => clientPath, () => undefined);
        }
      }
      const normalized =
        matched.Status === 'Running'
          ? 'Running'
          : matched.Status === 'Stopped'
            ? 'Stopped'
            : 'Other';
      service = {
        name: matched.Name,
        displayName: matched.DisplayName,
        status: normalized,
        rawStatus: matched.Status,
        ...(serviceExecutable ? { clientExecutablePath: serviceExecutable } : {}),
      };
    } else {
      service = {
        name: spec.name,
        displayName: '',
        status: 'NotFound',
      };
    }
  }

  const executablePath = serviceExecutable ?? await resolveExecutable(spec.command)
    ?? (spec.id === 'python' && process.platform !== 'win32' ? await resolveExecutable('python3') : undefined);
  if (!executablePath) {
    return {
      id: spec.id,
      name: spec.name,
      category: spec.category,
      command: spec.command,
      installed: false,
      service,
      probeMs: Date.now() - start,
    };
  }

  let version: string | undefined;
  try {
    const { stdout, stderr } = await probeVersion(executablePath, spec.versionArgs);
    const combined = `${stdout}\n${stderr}`.trim();
    version = (spec.parseVersion ?? defaultParseVersion)(combined);
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    const combined = `${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim();
    if (combined) {
      version = (spec.parseVersion ?? defaultParseVersion)(combined);
    }
  }

  return {
    id: spec.id,
    name: spec.name,
    category: spec.category,
    command: spec.command,
    installed: true,
    version,
    executablePath,
    service,
    probeMs: Date.now() - start,
  };
}

interface RawOsService {
  Name: string;
  DisplayName: string;
  Status: string;
  PathName?: string;
}

async function queryWindowsDbServices(): Promise<RawOsService[]> {
  try {
    const script =
      "Get-CimInstance Win32_Service | Where-Object { $_.Name -match 'mysql|mariadb|postgres|redis|mongo' -or $_.DisplayName -match 'MySQL|MariaDB|PostgreSQL' } | Select-Object Name, DisplayName, PathName, @{Name='Status';Expression={$_.State}} | ConvertTo-Json -Compress";
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 4000, windowsHide: true },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed) as RawOsService | RawOsService[];
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

async function queryMacDbServices(): Promise<RawOsService[]> {
  try {
    const { stdout } = await execFileAsync('brew', ['services', 'list'], { timeout: 3000 });
    const services: RawOsService[] = [];
    for (const line of stdout.split(/\r?\n/).slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 2) continue;
      const [name, statusRaw] = parts;
      if (!/mysql|mariadb|postgres|redis|mongo/i.test(name)) continue;
      services.push({
        Name: name,
        DisplayName: `Homebrew (${name})`,
        Status: statusRaw === 'started' ? 'Running' : ['none', 'stopped'].includes(statusRaw) ? 'Stopped' : statusRaw,
      });
    }
    return services;
  } catch {
    return [];
  }
}

async function queryLinuxDbServices(): Promise<RawOsService[]> {
  const candidates = ['mysql', 'mariadb', 'mysqld', 'postgresql', 'redis-server', 'mongod'];
  const checks = await Promise.all(
    candidates.map(async (unit): Promise<RawOsService | null> => {
      try {
        const { stdout } = await execFileAsync(
          'systemctl', ['show', '--property=LoadState,ActiveState', unit], { timeout: 1500 },
        );
        if (!/^LoadState=loaded\r?$/m.test(stdout)) return null;
        return {
          Name: unit,
          DisplayName: `systemd (${unit})`,
          Status: /^ActiveState=active\r?$/m.test(stdout) ? 'Running' : 'Stopped',
        };
      } catch {
        return null;
      }
    }),
  );
  return checks.filter((s): s is RawOsService => s !== null);
}

async function queryOsDbServices(): Promise<RawOsService[]> {
  if (process.platform === 'win32') return queryWindowsDbServices();
  if (process.platform === 'darwin') return queryMacDbServices();
  return queryLinuxDbServices();
}

export async function controlDatabaseService(id: string, name: string, action: 'start' | 'stop' | 'restart') {
  const pattern = DEFAULT_TOOL_SPECS.find(spec => spec.id === id && spec.category === 'database')?.servicePattern;
  const service = (await queryOsDbServices()).find(s => s.Name === name && (pattern?.test(s.Name) || pattern?.test(s.DisplayName)));
  if (!service) throw new Error('未找到对应的数据库服务，请刷新本地扫描。');
  const target = action === 'stop' ? 'Stopped' : 'Running';
  if (action !== 'restart' && service.Status === target) return;
  if (service.Status !== 'Running' && service.Status !== 'Stopped') throw new Error('服务状态正在变化，请稍后刷新。');

  const options = { timeout: action === 'restart' ? 65000 : 35000, windowsHide: true };
  if (process.platform === 'win32') {
    const method = action === 'stop' ? 'Stop' : 'Start';
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
      '$svc = [System.ServiceProcess.ServiceController]::new($env:HUB_DB_SERVICE)',
      ...(action === 'restart' && service.Status === 'Running'
        ? ["$svc.Stop()", "$svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))"] : []),
      `$svc.${method}()`,
      `$svc.WaitForStatus('${target}', [TimeSpan]::FromSeconds(30))`,
    ].join('; ');
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Add-Type -AssemblyName System.ServiceProcess; ' + script],
      { ...options, env: { ...process.env, HUB_DB_SERVICE: name } });
  } else if (process.platform === 'darwin') {
    await execFileAsync('brew', ['services', action, name], options);
  } else {
    await execFileAsync('systemctl', ['--no-ask-password', action, name], options);
  }
}

export async function scanDevEnvironment(
  toolsConfigFile = getHomePaths().toolsConfigFile,
): Promise<EnvToolItem[]> {
  const [customSpecs, services, host] = await Promise.all([
    loadCustomToolSpecs(toolsConfigFile),
    queryOsDbServices(),
    detectToolHost(),
  ]);

  const mergedSpecs = [...DEFAULT_TOOL_SPECS];
  const seen = new Set(mergedSpecs.map((s) => s.id));
  for (const custom of customSpecs) {
    if (!seen.has(custom.id)) {
      mergedSpecs.push(custom);
      seen.add(custom.id);
    }
  }

  const managers = new Map<string, Promise<string | undefined>>();
  return Promise.all(mergedSpecs.map(async (spec) => {
    const tool = await probeSingleTool(spec, services);
    const realExecutable = tool.executablePath
      ? await fs.realpath(tool.executablePath).catch(() => tool.executablePath)
      : undefined;
    const guidance = getToolGuidance({ ...tool, executablePath: realExecutable }, host);
    if (tool.installed && guidance?.command) {
      const runner = guidance.command.split(' ')[0];
      const needsLookup = /^[a-z][a-z0-9-]*$/i.test(runner) && runner !== 'Start-Process'
        && !(runner === 'nvm' && host.platform !== 'win32');
      if (needsLookup) {
        if (!managers.has(runner)) managers.set(runner, resolveExecutable(runner));
        if (!await managers.get(runner)) guidance.command = undefined;
      }
    }
    return guidance ? { ...tool, guidance } : tool;
  }));
}

async function detectToolHost(): Promise<ToolHost> {
  const host: ToolHost = { platform: process.platform, arch: process.arch };
  if (host.platform === 'darwin') {
    const brew = await execFileAsync('brew', ['--cellar'], { timeout: 5000 }).catch(() => undefined);
    if (brew?.stdout.trim()) host.brewCellar = await fs.realpath(brew.stdout.trim()).catch(() => brew.stdout.trim());
  }
  if (host.platform === 'linux') {
    const candidates = ['apt', 'dnf', 'pacman', 'apk', 'zypper'] as const;
    const paths = await Promise.all(candidates.map(resolveExecutable));
    host.linuxManager = candidates[paths.findIndex(Boolean)];
  }
  return host;
}
