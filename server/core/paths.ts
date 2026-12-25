import os from 'node:os';
import path from 'node:path';

export interface HomePaths {
  homeDir: string;
  agentsDir: string;
  sharedSkillsDir: string;
  managedSkillsDir: string;
  managedScopesFile: string;
  skillLockPath: string;
  hubDataDir: string;
  cacheFile: string;
  settingsFile: string;
  toolsConfigFile: string;
  sparseSourcesFile: string;
  toolLatestCacheFile: string;
  repoCacheDir: string;
  backupsDir: string;
  antigravityConfigDir: string;
  antigravitySkillsDir: string;
  antigravitySkillsManifestPath: string;
  claudeDir: string;
  claudeSkillsDir: string;
  claudeJsonPath: string;
  codexDir: string;
  codexSkillsDir: string;
}

export function getHomePaths(homeDir = os.homedir()): HomePaths {
  const resolvedHome = path.resolve(homeDir);
  const hubDataDir = path.join(resolvedHome, '.agent-env-hub');
  const xdgState = resolvedHome === path.resolve(os.homedir()) ? process.env.XDG_STATE_HOME : undefined;
  return {
    homeDir: resolvedHome,
    agentsDir: path.join(resolvedHome, '.agents'),
    sharedSkillsDir: path.join(resolvedHome, '.agents', 'skills'),
    skillLockPath: xdgState ? path.resolve(xdgState, 'skills', '.skill-lock.json')
      : path.join(resolvedHome, '.agents', '.skill-lock.json'),
    hubDataDir,
    managedSkillsDir: path.join(hubDataDir, 'skills'),
    managedScopesFile: path.join(hubDataDir, 'skill-scopes.json'),
    cacheFile: path.join(hubDataDir, 'cache.json'),
    settingsFile: path.join(hubDataDir, 'settings.json'),
    toolsConfigFile: path.join(hubDataDir, 'tools.config.json'),
    sparseSourcesFile: path.join(hubDataDir, 'sparse-sources.json'),
    toolLatestCacheFile: path.join(hubDataDir, 'tool-latest-cache.json'),
    repoCacheDir: path.join(hubDataDir, 'repo-cache'),
    backupsDir: path.join(hubDataDir, 'backups'),
    antigravityConfigDir: path.join(resolvedHome, '.gemini', 'config'),
    antigravitySkillsDir: path.join(resolvedHome, '.gemini', 'config', 'skills'),
    antigravitySkillsManifestPath: path.join(resolvedHome, '.gemini', 'config', 'skills.json'),
    claudeDir: path.join(resolvedHome, '.claude'),
    claudeSkillsDir: path.join(resolvedHome, '.claude', 'skills'),
    claudeJsonPath: path.join(resolvedHome, '.claude.json'),
    codexDir: path.join(resolvedHome, '.codex'),
    codexSkillsDir: path.join(resolvedHome, '.codex', 'skills'),
  };
}

/**
 * Normalize a Windows/POSIX path for case-insensitive canonical comparison on Windows.
 */
export function normalizePathKey(p: string): string {
  const cleaned = path.resolve(p).replace(/\\+$/, '').replace(/\/+$/, '');
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

/**
 * Check if `candidate` is inside or equal to `parentDir`.
 */
export function isPathInside(candidate: string, parentDir: string): boolean {
  const c = normalizePathKey(candidate);
  const p = normalizePathKey(parentDir);
  return c === p || c.startsWith(p + path.sep);
}

/**
 * Replace home directory prefix with `~` for safe export/sharing without leaking usernames.
 */
export function redactHomeDir(text: string, homeDir = os.homedir()): string {
  const resolvedHome = path.resolve(homeDir).replace(/[\\/]+$/, '');
  if (!resolvedHome) return text;
  const normalizedFwd = resolvedHome.replace(/\\/g, '/');
  const normalizedBack = resolvedHome.replace(/\//g, '\\');

  if (process.platform === 'win32') {
    const escapedBack = normalizedBack.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedFwd = normalizedFwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text
      .replace(new RegExp(escapedBack, 'gi'), '~')
      .replace(new RegExp(escapedFwd, 'gi'), '~');
  }
  return text.split(resolvedHome).join('~');
}
