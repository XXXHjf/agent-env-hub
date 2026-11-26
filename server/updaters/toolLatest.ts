import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import type { EnvToolItem, ToolLatestInfo } from '../../shared/types.js';
import { usesLtsVersion } from '../../shared/toolCommand.js';
import { getHomePaths } from '../core/paths.js';
import { buildProxyEnv, proxiedFetch } from '../core/proxy.js';

const execFileAsync = promisify(execFile);
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const STABLE_VERSION = /^\d+(?:\.\d+)+(?:\+\d+(?:\.\d+)*)?$/;

interface Release {
  version: string;
  ltsTrack?: string;
}

interface ReleaseIndex {
  source: string;
  releases: Release[];
}

interface ToolLatestCacheFile {
  schemaVersion: 2;
  updatedAt: string;
  versions: Record<string, ReleaseIndex>;
}

function versionParts(value = ''): number[] {
  // Java 8 uses 1.8.0_XXX locally and 8.0.XXX+build upstream.
  return (value.replace(/^v/i, '').replace(/^1\.8\.0_(\d+)/, '8.0.$1').match(/^\d+(?:\.\d+)*/)?.[0] ?? '')
    .split('.')
    .filter(Boolean)
    .map(Number);
}

export function compareSemver(currentRaw?: string, latestRaw?: string): number {
  const current = versionParts(currentRaw);
  const latest = versionParts(latestRaw);
  if (!current.length || !latest.length) return 0;
  for (let i = 0; i < Math.max(current.length, latest.length); i++) {
    const difference = (current[i] ?? 0) - (latest[i] ?? 0);
    if (difference) return Math.sign(difference);
  }
  const currentBuild = currentRaw?.match(/\+(\d+)/)?.[1];
  const latestBuild = latestRaw?.match(/\+(\d+)/)?.[1];
  return currentBuild && latestBuild ? Math.sign(Number(currentBuild) - Number(latestBuild)) : 0;
}

export function selectToolLatest(tool: EnvToolItem, index: ReleaseIndex): ToolLatestInfo {
  const releases = [...index.releases].sort((a, b) => compareSemver(b.version, a.version));
  const usesLts = usesLtsVersion(tool.id);
  const target = usesLts ? releases.find((release) => release.ltsTrack) : releases[0];
  if (!target) return { outdated: false, source: index.source };

  return {
    latestVersion: target.version,
    outdated: tool.installed && compareSemver(tool.version, target.version) < 0,
    source: index.source,
    ltsTrack: usesLts ? target.ltsTrack : undefined,
  };
}

type FetchReleases = (proxyUrl?: string, gitEnv?: NodeJS.ProcessEnv) => Promise<ReleaseIndex | null>;

async function fetchNpmLatest(pkg: string, proxyUrl?: string): Promise<ReleaseIndex | null> {
  const res = await proxiedFetch(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`, proxyUrl);
  if (!res.ok) return null;
  const data = (await res.json()) as { version?: string };
  return data.version ? { releases: [{ version: data.version }], source: 'npm registry' } : null;
}

async function fetchNodeLatest(proxyUrl?: string): Promise<ReleaseIndex | null> {
  const res = await proxiedFetch('https://nodejs.org/dist/index.json', proxyUrl);
  if (!res.ok) return null;
  const list = (await res.json()) as Array<{ version: string; lts?: string | false }>;
  const releases = list.flatMap(({ version, lts }) => {
    const stable = version.replace(/^v/, '');
    return STABLE_VERSION.test(stable)
      ? [{ version: stable, ltsTrack: lts ? stable.split('.')[0] : undefined }]
      : [];
  });
  return { releases, source: 'nodejs.org' };
}

async function fetchEndOfLifeLatest(slug: string, proxyUrl?: string): Promise<ReleaseIndex | null> {
  const res = await proxiedFetch(`https://endoflife.date/api/${slug}.json`, proxyUrl);
  if (!res.ok) return null;
  const list = (await res.json()) as Array<{ cycle: string; latest?: string; releaseDate?: string; lts?: boolean | string }>;
  const today = new Date().toISOString().slice(0, 10);
  const releases = list.flatMap(({ cycle, latest, releaseDate, lts }) => {
    const version = slug === 'eclipse-temurin' ? latest?.replace(/^8u(\d+)-b(\d+)$/, '8.0.$1+$2') : latest;
    return version && STABLE_VERSION.test(version) && (!releaseDate || releaseDate <= today)
      ? [{ version, ltsTrack: lts && (typeof lts !== 'string' || lts <= today) ? cycle : undefined }]
      : [];
  });
  return { releases, source: 'endoflife.date' };
}

async function fetchRustLatest(proxyUrl?: string): Promise<ReleaseIndex | null> {
  const res = await proxiedFetch('https://static.rust-lang.org/dist/channel-rust-stable.toml', proxyUrl, { timeoutMs: 12000 });
  if (!res.ok) return null;
  const manifest = parseToml(await res.text()) as unknown as { pkg?: { rust?: { version?: string } } };
  // Cargo --version reports the Rust toolchain release. The manifest's cargo entry reports its crate version.
  const version = manifest.pkg?.rust?.version?.split(' ')[0];
  return version && STABLE_VERSION.test(version)
    ? { releases: [{ version }], source: 'static.rust-lang.org' }
    : null;
}

async function fetchGhLatest(proxyUrl?: string, gitEnv = buildProxyEnv(proxyUrl, 'auto')): Promise<ReleaseIndex | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['ls-remote', '--tags', '--refs', 'https://github.com/cli/cli.git'],
      { env: gitEnv, timeout: 8000, windowsHide: true },
    );
    const releases = Array.from(stdout.matchAll(/\brefs\/tags\/v(\d+\.\d+\.\d+)\r?$/gm), ([, version]) => ({ version }));
    if (releases.length) return { releases, source: 'git ls-remote' };
  } catch {
    // The public release page also works before Git has been installed.
  }
  const res = await proxiedFetch('https://github.com/cli/cli/releases/latest', proxyUrl);
  const version = new URL(res.url).pathname.match(/\/releases\/tag\/v(\d+\.\d+\.\d+)$/)?.[1];
  await res.body?.cancel();
  return res.ok && version ? { releases: [{ version }], source: 'GitHub CLI releases' } : null;
}

const TOOL_FETCHERS: Record<string, FetchReleases> = {
  node: fetchNodeLatest,
  npm: (p) => fetchNpmLatest('npm', p),
  pnpm: (p) => fetchNpmLatest('pnpm', p),
  python: (p) => fetchEndOfLifeLatest('python', p),
  java: (p) => fetchEndOfLifeLatest('eclipse-temurin', p),
  maven: (p) => fetchEndOfLifeLatest('maven', p),
  git: (p) => fetchEndOfLifeLatest('git', p),
  gh: fetchGhLatest,
  cargo: fetchRustLatest,
  mysql: (p) => fetchEndOfLifeLatest('mysql', p),
  postgresql: (p) => fetchEndOfLifeLatest('postgresql', p),
};

async function readLatestCache(cacheFile: string): Promise<ToolLatestCacheFile | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as ToolLatestCacheFile;
    const age = Date.now() - Date.parse(parsed.updatedAt);
    return parsed.schemaVersion === 2 && parsed.versions && age <= CACHE_TTL_MS ? parsed : null;
  } catch {
    return null;
  }
}

export async function checkToolLatestVersions(
  tools: EnvToolItem[],
  proxyUrl?: string,
  forceRefresh = false,
  cacheFile = getHomePaths().toolLatestCacheFile,
  gitEnv?: NodeJS.ProcessEnv,
): Promise<Record<string, ToolLatestInfo>> {
  const cached = await readLatestCache(cacheFile);
  const versions = { ...cached?.versions };
  const needed = tools.filter(({ id }) => Object.hasOwn(TOOL_FETCHERS, id) && (forceRefresh || !versions[id]));
  const settled = await Promise.allSettled(needed.map(async ({ id }) => {
    const index = await TOOL_FETCHERS[id](proxyUrl, gitEnv);
    return { id, index };
  }));

  let updated = false;
  for (const result of settled) {
    if (result.status !== 'fulfilled' || !result.value.index?.releases.length) continue;
    versions[result.value.id] = result.value.index;
    updated = true;
  }
  if (updated) {
    const data: ToolLatestCacheFile = { schemaVersion: 2, updatedAt: new Date().toISOString(), versions };
    await fs.mkdir(path.dirname(cacheFile), { recursive: true })
      .then(() => fs.writeFile(cacheFile, JSON.stringify(data, null, 2), 'utf8'))
      .catch(() => {});
  }
  return Object.fromEntries(tools.flatMap((tool) =>
    Object.hasOwn(versions, tool.id) ? [[tool.id, selectToolLatest(tool, versions[tool.id])]] : [],
  ));
}
