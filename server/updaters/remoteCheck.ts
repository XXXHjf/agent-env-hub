import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { githubSkillSubdirectory } from '../../shared/github.js';
import type { RemoteCheckResult, SkillUpdateStatus, SnapshotData } from '../../shared/types.js';
import { getHomePaths } from '../core/paths.js';
import { buildProxyEnv, resolveEffectiveProxy } from '../core/proxy.js';
import { readSettings, readSparseSources, updateSparseSources } from '../core/settings.js';
import {
  compareLocalDirWithRemoteTree,
  getRemoteSubdirTree,
  normalizeSubPath,
  syncBareRepoCache,
} from './gitRepoCache.js';
import { checkToolLatestVersions } from './toolLatest.js';

const execFileAsync = promisify(execFile);

export async function gitLsRemoteHead(
  repoUrl: string,
  branch: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const ref = branch ? `refs/heads/${branch}` : 'HEAD';
  const { stdout } = await execFileAsync('git', ['ls-remote', repoUrl, ref], {
    timeout: 12000,
    env,
    windowsHide: true,
  });
  const firstLine = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!firstLine) {
    throw new Error(`未在远程仓库找到分支引用 (${ref})`);
  }
  const sha = firstLine.split(/\s+/)[0];
  if (!sha || !/^[0-9a-f]{7,40}$/i.test(sha)) {
    throw new Error(`无法解析远程 Commit SHA: ${firstLine}`);
  }
  return sha;
}

export async function runRemoteCheck(
  snapshot: SnapshotData,
  options: { forceRefreshTools?: boolean; homeDir?: string } = {},
): Promise<RemoteCheckResult> {
  const paths = getHomePaths(options.homeDir);
  const [settings, sparseMap] = await Promise.all([
    readSettings(paths.settingsFile),
    readSparseSources(paths.sparseSourcesFile),
  ]);

  const effectiveProxy = await resolveEffectiveProxy(settings);
  const proxyEnv = buildProxyEnv(effectiveProxy, settings.proxyMode);
  const checkedAt = new Date().toISOString();

  const githubRepoUrls = new Set<string>();
  const sparseTargets = new Map<string, { repoUrl: string; branch: string }>();

  for (const skill of snapshot.skills) {
    if (skill.scope === 'system') continue;
    if (skill.lock?.sourceType === 'github' && skill.lock.sourceUrl) {
      githubRepoUrls.add(skill.lock.sourceUrl);
    } else if (skill.lock?.sourceType === 'local' || (!skill.lock && sparseMap[skill.name]?.repoUrl)) {
      const sparse = sparseMap[skill.name];
      if (sparse?.repoUrl) {
        const key = `${sparse.repoUrl}@@${sparse.branch}`;
        if (!sparseTargets.has(key)) {
          sparseTargets.set(key, { repoUrl: sparse.repoUrl, branch: sparse.branch });
        }
      }
    }
  }

  const githubResults = new Map<string, { sha?: string; error?: string }>();
  const sparseRepoResults = new Map<string, { cacheDir?: string; commit?: string; error?: string }>();

  const toolLatestPromise = checkToolLatestVersions(
    snapshot.envTools,
    effectiveProxy,
    Boolean(options.forceRefreshTools),
    paths.toolLatestCacheFile,
    proxyEnv,
  );

  await Promise.all([
    ...Array.from(githubRepoUrls).map(async (repoUrl) => {
      try {
        const sha = await gitLsRemoteHead(repoUrl, undefined, proxyEnv);
        githubResults.set(repoUrl, { sha });
      } catch (err) {
        githubResults.set(repoUrl, {
          error: err instanceof Error ? err.message : 'git ls-remote failed',
        });
      }
    }),
    ...Array.from(sparseTargets.entries()).map(async ([key, target]) => {
      try {
        const synced = await syncBareRepoCache(
          target.repoUrl,
          target.branch,
          proxyEnv,
          paths.repoCacheDir,
          { maxCacheAgeMs: 0 },
        );
        sparseRepoResults.set(key, synced);
      } catch (err) {
        sparseRepoResults.set(key, {
          error: err instanceof Error ? err.message : 'git fetch failed',
        });
      }
    }),
  ]);

  // Lazily sync changed GitHub repos (only when HEAD commit differs and skillPath is known)
  const changedGithubRepoSync = new Map<string, Promise<{ cacheDir: string; commit: string }>>();
  function getGithubSyncedRepo(repoUrl: string): Promise<{ cacheDir: string; commit: string }> {
    let promise = changedGithubRepoSync.get(repoUrl);
    if (!promise) {
      promise = syncBareRepoCache(repoUrl, undefined, proxyEnv, paths.repoCacheDir, {
        maxCacheAgeMs: 0,
      });
      changedGithubRepoSync.set(repoUrl, promise);
    }
    return promise;
  }

  const skillsStatus: Record<string, SkillUpdateStatus> = {};
  const sparseUpdates = new Map<
    string,
    {
      repoUrl: string;
      branch: string;
      subPath: string;
      trackedCommit: string;
      trackedTreeSha?: string;
    }
  >();

  for (const skill of snapshot.skills) {
    if (skill.scope === 'system') continue;

    if (skill.lock?.sourceType === 'github' && skill.lock.sourceUrl) {
      const res = githubResults.get(skill.lock.sourceUrl);
      const localCommit = skill.lock.commit;
      if (res?.error) {
        skillsStatus[skill.id] = {
          skillId: skill.id,
          skillName: skill.name,
          sourceKind: 'github',
          status: 'error',
          localCommit,
          checkedAt,
          error: res.error,
        };
      } else if (res?.sha) {
        let isOutdated = Boolean(localCommit && res.sha.toLowerCase() !== localCommit.toLowerCase());
        if (isOutdated && skill.lock.skillPath) {
          try {
            const subDir = normalizeSubPath(githubSkillSubdirectory(skill.lock.skillPath));
            const synced = await getGithubSyncedRepo(skill.lock.sourceUrl);
            const { entries } = await getRemoteSubdirTree(synced.cacheDir, synced.commit, subDir, proxyEnv);
            const diffs = await compareLocalDirWithRemoteTree(skill.canonicalPath, entries);
            if (diffs.length === 0) {
              isOutdated = false;
            }
          } catch {
            // Fall back to HEAD commit comparison when subdir inspection fails
          }
        }
        skillsStatus[skill.id] = {
          skillId: skill.id,
          skillName: skill.name,
          sourceKind: 'github',
          status: isOutdated ? 'update-available' : 'up-to-date',
          localCommit,
          remoteCommit: res.sha,
          checkedAt,
        };
      }
      continue;
    }

    if (skill.lock?.sourceType === 'local' || (!skill.lock && sparseMap[skill.name]?.repoUrl)) {
      const sparse = sparseMap[skill.name];
      if (!sparse?.repoUrl) {
        skillsStatus[skill.id] = {
          skillId: skill.id,
          skillName: skill.name,
          sourceKind: 'unmapped',
          status: 'unmapped',
          checkedAt,
        };
        continue;
      }

      const repoRes = sparseRepoResults.get(`${sparse.repoUrl}@@${sparse.branch}`);
      if (repoRes?.error || !repoRes?.cacheDir || !repoRes?.commit) {
        skillsStatus[skill.id] = {
          skillId: skill.id,
          skillName: skill.name,
          sourceKind: 'sparse',
          status: 'error',
          localCommit: sparse.trackedCommit,
          checkedAt,
          error: repoRes?.error ?? 'git fetch failed',
        };
        continue;
      }

      const { cacheDir, commit } = repoRes;

      if (sparse.trackedCommit && sparse.trackedCommit.toLowerCase() === commit.toLowerCase()) {
        let trackedTreeSha = sparse.trackedTreeSha;
        if (!trackedTreeSha) {
          try {
            const { treeSha } = await getRemoteSubdirTree(cacheDir, commit, sparse.subPath, proxyEnv);
            trackedTreeSha = treeSha;
            sparseUpdates.set(skill.name, {
              repoUrl: sparse.repoUrl,
              branch: sparse.branch,
              subPath: sparse.subPath,
              trackedCommit: commit,
              trackedTreeSha,
            });
          } catch {
            // Ignore missing tree backfill on already-matched commit
          }
        }
        skillsStatus[skill.id] = {
          skillId: skill.id,
          skillName: skill.name,
          sourceKind: 'sparse',
          status: 'up-to-date',
          localCommit: sparse.trackedCommit,
          remoteCommit: commit,
          checkedAt,
        };
        continue;
      }

      let treeInfo: Awaited<ReturnType<typeof getRemoteSubdirTree>>;
      try {
        treeInfo = await getRemoteSubdirTree(cacheDir, commit, sparse.subPath, proxyEnv);
      } catch (err) {
        skillsStatus[skill.id] = {
          skillId: skill.id,
          skillName: skill.name,
          sourceKind: 'sparse',
          status: 'error',
          localCommit: sparse.trackedCommit,
          remoteCommit: commit,
          checkedAt,
          error: err instanceof Error ? err.message : 'Failed to read remote subdir tree',
        };
        continue;
      }

      if (
        sparse.trackedTreeSha &&
        sparse.trackedTreeSha.toLowerCase() === treeInfo.treeSha.toLowerCase()
      ) {
        sparseUpdates.set(skill.name, {
          repoUrl: sparse.repoUrl,
          branch: sparse.branch,
          subPath: sparse.subPath,
          trackedCommit: commit,
          trackedTreeSha: treeInfo.treeSha,
        });
        skillsStatus[skill.id] = {
          skillId: skill.id,
          skillName: skill.name,
          sourceKind: 'sparse',
          status: 'up-to-date',
          localCommit: commit,
          remoteCommit: commit,
          checkedAt,
        };
        continue;
      }

      const diffs = await compareLocalDirWithRemoteTree(skill.canonicalPath, treeInfo.entries);
      if (diffs.length === 0) {
        sparseUpdates.set(skill.name, {
          repoUrl: sparse.repoUrl,
          branch: sparse.branch,
          subPath: sparse.subPath,
          trackedCommit: commit,
          trackedTreeSha: treeInfo.treeSha,
        });
        skillsStatus[skill.id] = {
          skillId: skill.id,
          skillName: skill.name,
          sourceKind: 'sparse',
          status: 'up-to-date',
          localCommit: commit,
          remoteCommit: commit,
          checkedAt,
        };
      } else {
        skillsStatus[skill.id] = {
          skillId: skill.id,
          skillName: skill.name,
          sourceKind: 'sparse',
          status: 'update-available',
          localCommit: sparse.trackedCommit,
          remoteCommit: commit,
          checkedAt,
        };
      }
    }
  }

  if (sparseUpdates.size > 0) {
    await updateSparseSources(paths.sparseSourcesFile, (latestMap) => {
      let dirty = false;
      for (const [skillName, update] of sparseUpdates.entries()) {
        const current = latestMap[skillName];
        if (
          current &&
          current.repoUrl === update.repoUrl &&
          current.branch === update.branch &&
          current.trackedCommit === sparseMap[skillName]?.trackedCommit &&
          current.trackedTreeSha === sparseMap[skillName]?.trackedTreeSha &&
          normalizeSubPath(current.subPath) === normalizeSubPath(update.subPath)
        ) {
          latestMap[skillName] = {
            ...current,
            trackedCommit: update.trackedCommit,
            ...(update.trackedTreeSha ? { trackedTreeSha: update.trackedTreeSha } : {}),
          };
          dirty = true;
        }
      }
      return dirty ? latestMap : undefined;
    });
  }

  const toolLatest = await toolLatestPromise;

  return {
    checkedAt,
    effectiveProxy,
    skills: skillsStatus,
    toolLatest,
  };
}
