import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { AppSettings, CustomToolConfig, SparseSourcesMap } from '../../shared/types.js';
import { getHomePaths } from './paths.js';

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'zh',
  theme: 'system',
  proxyMode: 'auto',
  customProxyUrl: '',
  dismissedDiagnostics: [],
};

function sanitizeDismissed(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      seen.add(item.trim());
    }
  }
  return Array.from(seen);
}

function sanitizeDismissedVersions(
  raw: unknown,
  allowedIds: string[],
): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const allowed = new Set(allowedIds);
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (allowed.has(key) && typeof val === 'string' && val.trim()) {
      out[key] = val.trim();
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpFile = `${filePath}.${randomUUID()}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpFile, filePath);
}

export async function readSettings(settingsFile = getHomePaths().settingsFile): Promise<AppSettings> {
  try {
    const raw = await fs.readFile(settingsFile, 'utf8');
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const dismissedDiagnostics = sanitizeDismissed(parsed.dismissedDiagnostics);
    const dismissedDiagnosticVersions = sanitizeDismissedVersions(
      parsed.dismissedDiagnosticVersions,
      dismissedDiagnostics,
    );
    return {
      language: parsed.language === 'en' ? 'en' : 'zh',
      theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : 'system',
      proxyMode:
        parsed.proxyMode === 'direct' || parsed.proxyMode === 'custom' ? parsed.proxyMode : 'auto',
      customProxyUrl: typeof parsed.customProxyUrl === 'string' ? parsed.customProxyUrl.trim() : '',
      dismissedDiagnostics,
      ...(dismissedDiagnosticVersions ? { dismissedDiagnosticVersions } : {}),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function writeSettings(
  next: Partial<AppSettings>,
  settingsFile = getHomePaths().settingsFile,
): Promise<AppSettings> {
  const current = await readSettings(settingsFile);
  const dismissedDiagnostics = Array.isArray(next.dismissedDiagnostics)
    ? sanitizeDismissed(next.dismissedDiagnostics)
    : current.dismissedDiagnostics;
  const rawVersions =
    next.dismissedDiagnosticVersions !== undefined
      ? next.dismissedDiagnosticVersions
      : current.dismissedDiagnosticVersions;
  const dismissedDiagnosticVersions = sanitizeDismissedVersions(rawVersions, dismissedDiagnostics);
  const merged: AppSettings = {
    language: next.language === 'en' ? 'en' : next.language === 'zh' ? 'zh' : current.language,
    theme:
      next.theme === 'light' || next.theme === 'dark' || next.theme === 'system'
        ? next.theme
        : current.theme,
    proxyMode:
      next.proxyMode === 'auto' || next.proxyMode === 'direct' || next.proxyMode === 'custom'
        ? next.proxyMode
        : current.proxyMode,
    customProxyUrl:
      typeof next.customProxyUrl === 'string' ? next.customProxyUrl.trim() : current.customProxyUrl,
    dismissedDiagnostics,
    ...(dismissedDiagnosticVersions ? { dismissedDiagnosticVersions } : {}),
  };
  await atomicWriteJson(settingsFile, merged);
  return merged;
}

export async function readCustomTools(
  toolsFile = getHomePaths().toolsConfigFile,
): Promise<CustomToolConfig[]> {
  try {
    const raw = await fs.readFile(toolsFile, 'utf8');
    const parsed = JSON.parse(raw) as { tools?: unknown[] };
    if (!Array.isArray(parsed.tools)) return [];
    const out: CustomToolConfig[] = [];
    for (const item of parsed.tools) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      const command = typeof rec.command === 'string' ? rec.command.trim() : '';
      if (!name || !command) continue;
      const id =
        typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : command.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
      const versionArgs = Array.isArray(rec.versionArgs)
        ? rec.versionArgs.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : ['--version'];
      const category =
        rec.category === 'runtime' ||
        rec.category === 'toolchain' ||
        rec.category === 'database' ||
        rec.category === 'custom'
          ? rec.category
          : 'custom';
      const servicePattern =
        typeof rec.servicePattern === 'string' && rec.servicePattern.trim()
          ? rec.servicePattern.trim()
          : undefined;
      out.push({
        id,
        name,
        command,
        versionArgs: versionArgs.length > 0 ? versionArgs : ['--version'],
        category,
        ...(servicePattern ? { servicePattern } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function writeCustomTools(
  tools: CustomToolConfig[],
  toolsFile = getHomePaths().toolsConfigFile,
): Promise<CustomToolConfig[]> {
  const cleaned = tools
    .filter((t) => t && t.name.trim() && t.command.trim())
    .map((t) => ({
      id: (t.id || t.command).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
      name: t.name.trim(),
      command: t.command.trim(),
      versionArgs: t.versionArgs?.length ? t.versionArgs : ['--version'],
      category: t.category ?? 'custom',
      ...(t.servicePattern?.trim() ? { servicePattern: t.servicePattern.trim() } : {}),
    }));
  await atomicWriteJson(toolsFile, { tools: cleaned });
  return cleaned;
}

export async function readSparseSources(
  sparseFile = getHomePaths().sparseSourcesFile,
): Promise<SparseSourcesMap> {
  try {
    const raw = await fs.readFile(sparseFile, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: SparseSourcesMap = Object.create(null);
    for (const [skillName, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const rec = val as Record<string, unknown>;
      const repoUrl = typeof rec.repoUrl === 'string' ? rec.repoUrl.trim() : '';
      if (!repoUrl) continue;
      out[skillName] = {
        repoUrl,
        branch: typeof rec.branch === 'string' && rec.branch.trim() ? rec.branch.trim() : 'main',
        subPath: typeof rec.subPath === 'string' ? rec.subPath.trim().replace(/^\/+|\/+$/g, '') : '',
        ...(typeof rec.trackedCommit === 'string' && rec.trackedCommit.trim()
          ? { trackedCommit: rec.trackedCommit.trim() }
          : {}),
        ...(typeof rec.trackedTreeSha === 'string' && rec.trackedTreeSha.trim()
          ? { trackedTreeSha: rec.trackedTreeSha.trim() }
          : {}),
        ...(typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
          ? { updatedAt: rec.updatedAt.trim() }
          : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

const sparseWrites = new Map<string, Promise<unknown>>();

export function updateSparseSources(
  sparseFile: string,
  update: (current: SparseSourcesMap) => SparseSourcesMap | undefined,
): Promise<SparseSourcesMap> {
  const previous = sparseWrites.get(sparseFile);
  const task = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
    const current = await readSparseSources(sparseFile);
    const next = update(current);
    return next ? persistSparseSources(next, sparseFile) : current;
  });
  sparseWrites.set(sparseFile, task);
  return task.finally(() => {
    if (sparseWrites.get(sparseFile) === task) sparseWrites.delete(sparseFile);
  });
}

export function writeSparseSources(map: SparseSourcesMap, sparseFile = getHomePaths().sparseSourcesFile) {
  return updateSparseSources(sparseFile, () => map);
}

async function persistSparseSources(
  map: SparseSourcesMap,
  sparseFile = getHomePaths().sparseSourcesFile,
): Promise<SparseSourcesMap> {
  const cleaned: SparseSourcesMap = Object.create(null);
  for (const [skillName, entry] of Object.entries(map)) {
    const name = skillName.trim();
    const repoUrl = entry?.repoUrl?.trim();
    if (!name || !repoUrl) continue;
    cleaned[name] = {
      repoUrl,
      branch: entry.branch?.trim() || 'main',
      subPath: (entry.subPath ?? '').trim().replace(/^\/+|\/+$/g, ''),
      ...(entry.trackedCommit?.trim() ? { trackedCommit: entry.trackedCommit.trim() } : {}),
      ...(entry.trackedTreeSha?.trim() ? { trackedTreeSha: entry.trackedTreeSha.trim() } : {}),
      ...(entry.updatedAt?.trim() ? { updatedAt: entry.updatedAt.trim() } : {}),
    };
  }
  await atomicWriteJson(sparseFile, cleaned);
  return cleaned;
}
