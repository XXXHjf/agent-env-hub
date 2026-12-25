import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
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

/** Strip ANSI/OSC terminal escapes, collapse `\r` overwrites, and trim trailing whitespace. */
export function sanitizeCliLine(raw: string): string {
  const segments = raw.split('\r');
  for (let i = segments.length - 1; i >= 0; i--) {
    const cleaned = segments[i]
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/\x1b[@-Z\\-_]/g, '')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
      .trimEnd();
    if (cleaned.trim()) return cleaned;
  }
  return '';
}

/** Line-buffered UTF-8 splitter that emits sanitized non-empty lines per stream. */
export function createCliLineSplitter(onLine: (line: string) => void) {
  const decoder = new StringDecoder('utf8');
  let pending = '';

  const emitCompleteLines = (text: string) => {
    const parts = text.split('\n');
    pending = parts.pop() ?? '';
    for (const part of parts) {
      const clean = sanitizeCliLine(part);
      if (clean) onLine(clean);
    }
  };

  return {
    push(chunk: Buffer | string) {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      if (!text) return;
      emitCompleteLines(pending + text);
    },
    flush() {
      const tail = pending + decoder.end();
      pending = '';
      if (!tail) return;
      for (const part of tail.split('\n')) {
        const clean = sanitizeCliLine(part);
        if (clean) onLine(clean);
      }
    },
  };
}

export function runSkillsCliUpdate(
  proxyEnv: NodeJS.ProcessEnv,
  onLine: (line: string) => void,
  options?: { signal?: AbortSignal },
): Promise<number> {
  return runSkillsCli(['update', '-g'], proxyEnv, onLine, options);
}

export function runSkillsCli(
  args: string[],
  proxyEnv: NodeJS.ProcessEnv,
  onLine: (line: string) => void,
  options?: { signal?: AbortSignal },
): Promise<number> {
  const npxArgs = ['-y', 'skills', ...args];
  // Windows runs the npm shim via cmd. Only allow fixed CLI flags and validated GitHub identifiers.
  if (npxArgs.some((arg) => !/^[a-z0-9_./*-]+$/i.test(arg))) {
    throw new Error('Invalid Skills CLI argument');
  }

  if (options?.signal?.aborted) {
    return Promise.resolve(1);
  }

  const cliEnv: NodeJS.ProcessEnv = {
    ...proxyEnv,
    NO_COLOR: '1',
    TERM: 'dumb',
  };
  delete cliEnv.FORCE_COLOR;
  delete cliEnv.CLICOLOR_FORCE;

  return new Promise((resolve) => {
    const child =
      process.platform === 'win32'
        ? spawn('cmd.exe', ['/d', '/c', 'npx.cmd', ...npxArgs], {
            env: cliEnv,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        : spawn('npx', npxArgs, {
            env: cliEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
          });

    const stdoutSplitter = createCliLineSplitter(onLine);
    const stderrSplitter = createCliLineSplitter(onLine);
    let settled = false;
    let aborted = false;

    const cleanupSignal = () => {
      options?.signal?.removeEventListener('abort', onAbort);
    };

    const settle = (code: number) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      resolve(code);
    };

    const onAbort = () => {
      if (aborted || settled) return;
      aborted = true;
      if (process.platform === 'win32') {
        if (child.pid) {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
          killer.on('error', () => {});
        }
        try {
          child.kill();
        } catch {}
      } else {
        try {
          child.kill('SIGTERM');
        } catch {}
      }
    };

    options?.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => stdoutSplitter.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrSplitter.push(chunk));
    child.on('error', (err) => {
      if (!aborted) onLine(`[error] ${err.message}`);
      settle(1);
    });
    child.on('close', (code) => {
      if (!aborted) {
        stdoutSplitter.flush();
        stderrSplitter.flush();
      }
      settle(aborted ? 1 : (code ?? 1));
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
