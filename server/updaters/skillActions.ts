import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import type { SparseDiffResult, SparseSourceConfig } from '../../shared/types.js';
import { backupDirectory } from '../core/backup.js';
import { getHomePaths, isPathInside, normalizePathKey } from '../core/paths.js';
import { updateSparseSources } from '../core/settings.js';
import {
  compareLocalDirWithRemoteTree,
  getRemoteSubdirTree,
  isBinaryBuffer,
  normalizeLfBuffer,
  normalizeSubPath,
  readRemoteBlobs,
  syncBareRepoCache,
} from './gitRepoCache.js';

const MAX_DIFF_TEXT_BYTES = 64 * 1024;
const SPARSE_CACHE_TTL_MS = 60_000;

export function runSkillsCliUpdate(
  proxyEnv: NodeJS.ProcessEnv,
  onLine: (line: string) => void,
): Promise<number> {
  return runSkillsCli(['update', '-g'], proxyEnv, onLine);
}

export function runSkillsCli(
  args: string[],
  proxyEnv: NodeJS.ProcessEnv,
  onLine: (line: string) => void,
): Promise<number> {
  return new Promise((resolve) => {
    const npxArgs = ['-y', 'skills', ...args];
    // Windows runs the npm shim via cmd. Only allow fixed CLI flags and validated GitHub identifiers.
    if (npxArgs.some((arg) => !/^[a-z0-9_./*-]+$/i.test(arg))) {
      throw new Error('Invalid Skills CLI argument');
    }
    const child =
      process.platform === 'win32'
        ? spawn('cmd.exe', ['/d', '/c', 'npx.cmd', ...npxArgs], {
            env: proxyEnv,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        : spawn('npx', npxArgs, {
            env: proxyEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
          });

    const handleChunk = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) onLine(line);
      }
    };

    child.stdout.on('data', handleChunk);
    child.stderr.on('data', handleChunk);
    child.on('error', (err) => {
      onLine(`[error] ${err.message}`);
      resolve(1);
    });
    child.on('close', (code) => {
      resolve(code ?? 1);
    });
  });
}

function bufferToNormalizedText(buf: Buffer): string {
  const sliced = buf.length > MAX_DIFF_TEXT_BYTES ? buf.subarray(0, MAX_DIFF_TEXT_BYTES) : buf;
  return normalizeLfBuffer(sliced).toString('utf8');
}

async function pruneEmptyParents(dir: string, stopAtDir: string): Promise<void> {
  const stopKey = normalizePathKey(stopAtDir);
  let cur = path.resolve(dir);
  while (normalizePathKey(cur) !== stopKey && isPathInside(cur, stopAtDir)) {
    const entries = await fs.readdir(cur).catch(() => null);
    if (!entries || entries.length > 0) break;
    await fs.rmdir(cur).catch(() => {});
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
}

export async function generateSparseDiff(
  skillName: string,
  canonicalPath: string,
  mapping: SparseSourceConfig,
  proxyEnv: NodeJS.ProcessEnv,
  homeDir?: string,
): Promise<SparseDiffResult> {
  const paths = getHomePaths(homeDir);
  const { cacheDir, commit } = await syncBareRepoCache(
    mapping.repoUrl,
    mapping.branch,
    proxyEnv,
    paths.repoCacheDir,
    { maxCacheAgeMs: SPARSE_CACHE_TTL_MS },
  );
  const { entries } = await getRemoteSubdirTree(cacheDir, commit, mapping.subPath, proxyEnv);
  const diffs = await compareLocalDirWithRemoteTree(canonicalPath, entries);

  const neededShas = diffs
    .filter((d) => (d.status === 'added' || d.status === 'modified') && d.remoteBlobSha)
    .map((d) => d.remoteBlobSha!);
  const blobs = await readRemoteBlobs(cacheDir, neededShas, mapping.branch, proxyEnv);

  const changedFiles: SparseDiffResult['changedFiles'] = [];
  const patches: string[] = [];

  for (const diff of diffs) {
    const rel = diff.relPath;
    if (diff.status === 'added') {
      changedFiles.push({ path: rel, status: 'added' });
      const remoteBuf = diff.remoteBlobSha ? blobs.get(diff.remoteBlobSha) : undefined;
      if (!remoteBuf) {
        throw new Error(`无法读取远程文件对象: ${rel}`);
      }
      if (isBinaryBuffer(remoteBuf)) {
        patches.push(`Binary files local/${rel} and upstream/${rel} differ`);
      } else {
        patches.push(
          createTwoFilesPatch(`local/${rel}`, `upstream/${rel}`, '', bufferToNormalizedText(remoteBuf)),
        );
      }
    } else if (diff.status === 'removed') {
      changedFiles.push({ path: rel, status: 'removed' });
      const localBuf = await fs.readFile(path.join(canonicalPath, ...rel.split('/')));
      if (isBinaryBuffer(localBuf)) {
        patches.push(`Binary files local/${rel} and upstream/${rel} differ`);
      } else {
        patches.push(
          createTwoFilesPatch(`local/${rel}`, `upstream/${rel}`, bufferToNormalizedText(localBuf), ''),
        );
      }
    } else {
      changedFiles.push({ path: rel, status: 'modified' });
      const localBuf = await fs.readFile(path.join(canonicalPath, ...rel.split('/')));
      const remoteBuf = diff.remoteBlobSha ? blobs.get(diff.remoteBlobSha) : undefined;
      if (!remoteBuf) {
        throw new Error(`无法读取远程文件对象: ${rel}`);
      }
      if (isBinaryBuffer(localBuf) || isBinaryBuffer(remoteBuf)) {
        patches.push(`Binary files local/${rel} and upstream/${rel} differ`);
      } else {
        patches.push(
          createTwoFilesPatch(
            `local/${rel}`,
            `upstream/${rel}`,
            bufferToNormalizedText(localBuf),
            bufferToNormalizedText(remoteBuf),
          ),
        );
      }
    }
  }

  return {
    skillName,
    repoUrl: mapping.repoUrl,
    branch: mapping.branch,
    subPath: mapping.subPath,
    remoteCommit: commit,
    changedFiles,
    unifiedDiff: patches.join('\n').slice(0, 120_000),
  };
}

async function recordSparseSync(
  sparseFile: string,
  skillName: string,
  mapping: SparseSourceConfig,
  commit: string,
  treeSha: string,
): Promise<void> {
  await updateSparseSources(sparseFile, (map) => {
    const current = map[skillName];
    if (!current || current.repoUrl !== mapping.repoUrl || current.branch !== mapping.branch
      || normalizeSubPath(current.subPath) !== normalizeSubPath(mapping.subPath)) {
      throw new Error('上游映射已变更，请重新查看 Diff');
    }
    if (current.trackedCommit !== mapping.trackedCommit && current.trackedCommit !== commit) {
      throw new Error('已同步版本发生变化，请重新查看 Diff');
    }
    map[skillName] = {
      ...current,
      trackedCommit: commit,
      trackedTreeSha: treeSha,
      updatedAt: new Date().toISOString(),
    };
    return map;
  });
}

export async function markSparseSynced(
  skillName: string,
  canonicalPath: string,
  mapping: SparseSourceConfig,
  expectedCommit: string,
  proxyEnv: NodeJS.ProcessEnv,
  homeDir?: string,
): Promise<{ commit: string }> {
  const paths = getHomePaths(homeDir);
  const { cacheDir, commit } = await syncBareRepoCache(
    mapping.repoUrl, mapping.branch, proxyEnv, paths.repoCacheDir,
    { maxCacheAgeMs: SPARSE_CACHE_TTL_MS },
  );
  if (commit !== expectedCommit) throw new Error('远端提交已变更，请重新查看 Diff');
  const { treeSha, entries } = await getRemoteSubdirTree(cacheDir, commit, mapping.subPath, proxyEnv);
  const diffs = await compareLocalDirWithRemoteTree(canonicalPath, entries);
  if (diffs.length) throw new Error('本地内容有差异，请重新查看 Diff');
  await recordSparseSync(paths.sparseSourcesFile, skillName, mapping, commit, treeSha);
  return { commit };
}

export async function applySparseUpdate(
  skillName: string,
  canonicalPath: string,
  mapping: SparseSourceConfig,
  proxyEnv: NodeJS.ProcessEnv,
  homeDir?: string,
): Promise<{ commit: string; backupPath: string }> {
  const paths = getHomePaths(homeDir);
  const { cacheDir, commit } = await syncBareRepoCache(
    mapping.repoUrl,
    mapping.branch,
    proxyEnv,
    paths.repoCacheDir,
    { maxCacheAgeMs: SPARSE_CACHE_TTL_MS },
  );
  const { treeSha, entries } = await getRemoteSubdirTree(cacheDir, commit, mapping.subPath, proxyEnv);
  const diffs = await compareLocalDirWithRemoteTree(canonicalPath, entries);

  const backup = await backupDirectory(canonicalPath, `sparse-${skillName}`, paths.backupsDir);

  const neededShas = diffs
    .filter((d) => (d.status === 'added' || d.status === 'modified') && d.remoteBlobSha)
    .map((d) => d.remoteBlobSha!);
  const blobs = await readRemoteBlobs(cacheDir, neededShas, mapping.branch, proxyEnv);

  // Update files in place without deleting canonicalPath inode (preserves Windows Junctions!)
  for (const diff of diffs) {
    const destPath = path.join(canonicalPath, ...diff.relPath.split('/'));
    if (diff.status === 'removed') {
      await fs.rm(destPath, { force: true });
      await pruneEmptyParents(path.dirname(destPath), canonicalPath);
    } else {
      const buf = diff.remoteBlobSha ? blobs.get(diff.remoteBlobSha) : undefined;
      if (!buf) {
        throw new Error(`无法读取远程文件对象: ${diff.relPath}`);
      }
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.writeFile(destPath, buf);
      if (process.platform !== 'win32' && diff.remoteMode === '100755') {
        await fs.chmod(destPath, 0o755);
      }
    }
  }

  await recordSparseSync(paths.sparseSourcesFile, skillName, mapping, commit, treeSha);

  return { commit, backupPath: backup.path };
}
