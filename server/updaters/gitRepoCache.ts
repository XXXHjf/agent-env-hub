import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface RemoteBlobEntry {
  relPath: string;
  blobSha: string;
  mode: string;
}

export interface LocalRemoteDiffEntry {
  relPath: string;
  status: 'added' | 'modified' | 'removed';
  remoteBlobSha?: string;
  remoteMode?: string;
}

const repoLocks = new Map<string, Promise<void>>();
const recentSyncs = new Map<string, { commit: string; syncedAt: number }>();

export function clearRepoSyncCache(): void {
  recentSyncs.clear();
}

export function normalizeSubPath(subPath?: string): string {
  const cleaned = (subPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  return cleaned === '.' ? '' : cleaned;
}

export function isBinaryBuffer(buf: Buffer): boolean {
  return buf.includes(0);
}

export function normalizeLfBuffer(buf: Buffer): Buffer {
  if (!buf.includes(0x0d)) return buf;
  const out = Buffer.allocUnsafe(buf.length);
  let w = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d && i + 1 < buf.length && buf[i + 1] === 0x0a) {
      continue;
    }
    out[w++] = buf[i];
  }
  return w === buf.length ? buf : out.subarray(0, w);
}

export function computeGitBlobSha(buf: Buffer): string {
  const header = Buffer.from(`blob ${buf.length}\0`, 'utf8');
  return crypto.createHash('sha1').update(header).update(buf).digest('hex');
}

export function shouldIgnoreRelPath(relPath: string): boolean {
  return relPath
    .split('/')
    .some((seg) => seg === '.git' || seg === 'node_modules' || seg === '__pycache__');
}

async function execGit(
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  maxBuffer = 16 * 1024 * 1024,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', ['-c', 'core.quotepath=false', ...args], {
    timeout: timeoutMs,
    maxBuffer,
    env,
    windowsHide: true,
  });
}

function runGitWithStdin(
  args: string[],
  stdinText: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ stdout: Buffer; stderr: Buffer }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.quotepath=false', ...args], {
      env,
      windowsHide: true,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`git ${args[0] ?? ''} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks);
      const stderr = Buffer.concat(stderrChunks);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const msg = stderr.toString('utf8').trim() || `git exited with code ${code ?? 1}`;
        reject(new Error(msg));
      }
    });

    child.stdin.on('error', () => {
      // Ignore EPIPE if git terminates early
    });
    child.stdin.end(stdinText, 'utf8');
  });
}

async function withRepoLock<T>(cacheDir: string, fn: () => Promise<T>): Promise<T> {
  const previous = repoLocks.get(cacheDir) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => gate, () => gate);
  repoLocks.set(cacheDir, chained);

  await previous.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (repoLocks.get(cacheDir) === chained) {
      repoLocks.delete(cacheDir);
    }
  }
}

function getRepoCacheDir(repoUrl: string, repoCacheDir: string): string {
  const normalizedUrl = repoUrl.trim().replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
  const key = crypto.createHash('sha1').update(normalizedUrl).digest('hex').slice(0, 16);
  return path.join(repoCacheDir, key);
}

async function isBareRepoValid(cacheDir: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const { stdout } = await execGit(['-C', cacheDir, 'rev-parse', '--is-bare-repository'], env, 5000);
    return stdout.trim() === 'true';
  } catch {
    return false;
  }
}

async function initBarePartialRepo(
  cacheDir: string,
  repoUrl: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await fs.rm(cacheDir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(cacheDir, { recursive: true });
  await execGit(['init', '--bare', cacheDir], env, 10000);
  await execGit(['-C', cacheDir, 'remote', 'add', 'origin', repoUrl], env, 5000);
  await execGit(['-C', cacheDir, 'config', 'core.repositoryformatversion', '1'], env, 5000);
  await execGit(['-C', cacheDir, 'config', 'extensions.partialclone', 'origin'], env, 5000);
  await execGit(['-C', cacheDir, 'config', 'remote.origin.promisor', 'true'], env, 5000);
  await execGit(['-C', cacheDir, 'config', 'remote.origin.partialclonefilter', 'blob:none'], env, 5000);
}

async function ensureOriginUrl(cacheDir: string, repoUrl: string, env: NodeJS.ProcessEnv): Promise<void> {
  try {
    const { stdout } = await execGit(['-C', cacheDir, 'remote', 'get-url', 'origin'], env, 5000);
    if (stdout.trim() === repoUrl) return;
    await execGit(['-C', cacheDir, 'remote', 'set-url', 'origin', repoUrl], env, 5000);
  } catch {
    await execGit(['-C', cacheDir, 'remote', 'add', 'origin', repoUrl], env, 5000);
  }
}

function isFilterUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes('filter') && (msg.includes('not support') || msg.includes('unsupported') || msg.includes('not recognized'));
}

export async function syncBareRepoCache(
  repoUrl: string,
  branch: string | undefined,
  proxyEnv: NodeJS.ProcessEnv,
  repoCacheDir: string,
  options: { maxCacheAgeMs?: number } = {},
): Promise<{ cacheDir: string; commit: string }> {
  const cacheDir = getRepoCacheDir(repoUrl, repoCacheDir);
  const cleanBranch = branch?.trim() || undefined;
  const syncKey = `${cacheDir}@@${cleanBranch ?? 'HEAD'}`;
  const maxCacheAgeMs = options.maxCacheAgeMs ?? 0;

  return withRepoLock(cacheDir, async () => {
    if (maxCacheAgeMs > 0) {
      const cached = recentSyncs.get(syncKey);
      if (cached && Date.now() - cached.syncedAt <= maxCacheAgeMs) {
        try {
          await execGit(['-C', cacheDir, 'cat-file', '-e', `${cached.commit}^{commit}`], proxyEnv, 5000);
          return { cacheDir, commit: cached.commit };
        } catch {
          recentSyncs.delete(syncKey);
        }
      }
    }

    const valid = await isBareRepoValid(cacheDir, proxyEnv);
    if (!valid) {
      await initBarePartialRepo(cacheDir, repoUrl, proxyEnv);
    } else {
      await ensureOriginUrl(cacheDir, repoUrl, proxyEnv);
    }

    const refspec = cleanBranch ? `+refs/heads/${cleanBranch}:refs/remotes/origin/${cleanBranch}` : 'HEAD';
    const baseFetchArgs = [
      '-C',
      cacheDir,
      'fetch',
      '--no-tags',
      '--depth',
      '1',
      '--no-auto-maintenance',
    ];

    try {
      await execGit([...baseFetchArgs, '--filter=blob:none', 'origin', refspec], proxyEnv, 30000);
    } catch (err) {
      if (!isFilterUnsupportedError(err)) {
        throw err;
      }
      await execGit(['-C', cacheDir, 'config', '--unset-all', 'extensions.partialclone'], proxyEnv, 5000).catch(() => {});
      await execGit(['-C', cacheDir, 'config', '--unset-all', 'remote.origin.promisor'], proxyEnv, 5000).catch(() => {});
      await execGit(['-C', cacheDir, 'config', '--unset-all', 'remote.origin.partialclonefilter'], proxyEnv, 5000).catch(() => {});
      await execGit([...baseFetchArgs, 'origin', refspec], proxyEnv, 30000);
    }

    const targetRef = cleanBranch ? `refs/remotes/origin/${cleanBranch}` : 'FETCH_HEAD';
    const { stdout: revOut } = await execGit(['-C', cacheDir, 'rev-parse', targetRef], proxyEnv, 5000);
    const commit = revOut.trim();
    if (!/^[0-9a-f]{7,40}$/i.test(commit)) {
      throw new Error(`无法解析远程 Commit SHA: ${commit}`);
    }

    recentSyncs.set(syncKey, { commit, syncedAt: Date.now() });
    return { cacheDir, commit };
  });
}

export async function getRemoteSubdirTree(
  cacheDir: string,
  commit: string,
  subPath: string | undefined,
  proxyEnv: NodeJS.ProcessEnv,
): Promise<{ treeSha: string; entries: RemoteBlobEntry[] }> {
  const cleanSub = normalizeSubPath(subPath);

  let treeSha = '';
  if (!cleanSub) {
    try {
      const { stdout } = await execGit(['-C', cacheDir, 'rev-parse', `${commit}^{tree}`], proxyEnv, 10000);
      treeSha = stdout.trim();
    } catch {
      throw new Error('远程仓库中未找到子目录: /');
    }
  } else {
    const { stdout } = await execGit(
      ['-C', cacheDir, 'ls-tree', '-d', '-z', commit, '--', cleanSub],
      proxyEnv,
      10000,
    );
    for (const record of stdout.split('\0')) {
      if (!record) continue;
      const tabIdx = record.indexOf('\t');
      if (tabIdx < 0) continue;
      const meta = record.slice(0, tabIdx).trim().split(/\s+/);
      const entryPath = record.slice(tabIdx + 1);
      if (meta[1] === 'tree' && entryPath === cleanSub && meta[2]) {
        treeSha = meta[2];
        break;
      }
    }
    if (!treeSha) {
      throw new Error(`远程仓库中未找到子目录: ${cleanSub}`);
    }
  }

  const lsArgs = ['-C', cacheDir, 'ls-tree', '-r', '-z', commit];
  if (cleanSub) {
    lsArgs.push('--', cleanSub);
  }
  const { stdout } = await execGit(lsArgs, proxyEnv, 15000);

  const entries: RemoteBlobEntry[] = [];
  const records = stdout.split('\0');
  const prefix = cleanSub ? `${cleanSub}/` : '';

  for (const record of records) {
    if (!record) continue;
    const tabIdx = record.indexOf('\t');
    if (tabIdx < 0) continue;
    const meta = record.slice(0, tabIdx).trim().split(/\s+/);
    const fullPath = record.slice(tabIdx + 1);
    if (meta.length < 3) continue;
    const [mode, type, blobSha] = meta;
    if (type !== 'blob') continue;
    if (mode !== '100644' && mode !== '100755') continue;

    let relPath = fullPath;
    if (cleanSub) {
      if (!fullPath.startsWith(prefix)) continue;
      relPath = fullPath.slice(prefix.length);
    }
    if (!relPath || shouldIgnoreRelPath(relPath)) continue;
    entries.push({ relPath, blobSha, mode });
  }

  entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return { treeSha, entries };
}

async function walkLocalFiles(rootDir: string, current = rootDir, acc: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(current, { withFileTypes: true });
  } catch {
    return acc;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '__pycache__') {
      continue;
    }
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) {
      await walkLocalFiles(rootDir, full, acc);
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (!shouldIgnoreRelPath(rel)) {
        acc.push(rel);
      }
    }
  }
  return acc;
}

export async function compareLocalDirWithRemoteTree(
  localDir: string,
  remoteEntries: RemoteBlobEntry[],
): Promise<LocalRemoteDiffEntry[]> {
  const localFiles = await walkLocalFiles(localDir);
  const localSet = new Set(localFiles);
  const remoteMap = new Map<string, RemoteBlobEntry>();
  for (const entry of remoteEntries) {
    remoteMap.set(entry.relPath, entry);
  }

  const allRel = Array.from(new Set([...localFiles, ...remoteMap.keys()])).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const diffs: LocalRemoteDiffEntry[] = [];

  for (const relPath of allRel) {
    const inLocal = localSet.has(relPath);
    const remote = remoteMap.get(relPath);

    if (!inLocal && remote) {
      diffs.push({
        relPath,
        status: 'added',
        remoteBlobSha: remote.blobSha,
        remoteMode: remote.mode,
      });
    } else if (inLocal && !remote) {
      diffs.push({ relPath, status: 'removed' });
    } else if (inLocal && remote) {
      const buf = await fs.readFile(path.join(localDir, ...relPath.split('/')));
      const rawSha = computeGitBlobSha(buf);
      if (rawSha === remote.blobSha) continue;

      if (!isBinaryBuffer(buf) && buf.includes(0x0d)) {
        const lfSha = computeGitBlobSha(normalizeLfBuffer(buf));
        if (lfSha === remote.blobSha) continue;
      }

      diffs.push({
        relPath,
        status: 'modified',
        remoteBlobSha: remote.blobSha,
        remoteMode: remote.mode,
      });
    }
  }

  return diffs;
}

function parseCatFileBatch(buf: Buffer): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  let offset = 0;

  while (offset < buf.length) {
    const nlIdx = buf.indexOf(0x0a, offset);
    if (nlIdx < 0) break;
    const headerLine = buf.subarray(offset, nlIdx).toString('utf8').trim();
    offset = nlIdx + 1;
    if (!headerLine) continue;

    const parts = headerLine.split(/\s+/);
    const sha = parts[0];
    if (!sha || parts[1] === 'missing') {
      continue;
    }

    const size = Number.parseInt(parts[2] ?? '', 10);
    if (Number.isNaN(size) || size < 0 || offset + size > buf.length) {
      break;
    }

    const data = buf.subarray(offset, offset + size);
    result.set(sha, Buffer.from(data));
    offset += size;
    if (offset < buf.length && buf[offset] === 0x0a) {
      offset += 1;
    }
  }

  return result;
}

export async function readRemoteBlobs(
  cacheDir: string,
  blobShas: string[],
  branch: string | undefined,
  proxyEnv: NodeJS.ProcessEnv,
): Promise<Map<string, Buffer>> {
  const uniqueShas = Array.from(new Set(blobShas.filter(Boolean)));
  if (uniqueShas.length === 0) return new Map();

  const cleanBranch = branch?.trim() || undefined;

  return withRepoLock(cacheDir, async () => {
    const stdinPayload = `${uniqueShas.join('\n')}\n`;
    const missingCheck = await runGitWithStdin(
      ['-C', cacheDir, 'rev-list', '--objects', '--missing=print', '--no-walk', '--stdin'],
      stdinPayload,
      proxyEnv,
      15000,
    );

    const missing: string[] = [];
    for (const line of missingCheck.stdout.toString('utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith('?')) {
        const oid = trimmed.slice(1).trim();
        if (oid) missing.push(oid);
      }
    }

    if (missing.length > 0) {
      try {
        await runGitWithStdin(
          [
            '-C',
            cacheDir,
            '-c',
            'fetch.negotiationAlgorithm=noop',
            'fetch',
            '--no-tags',
            '--no-write-fetch-head',
            '--no-auto-maintenance',
            'origin',
            '--stdin',
          ],
          `${missing.join('\n')}\n`,
          proxyEnv,
          30000,
        );
      } catch {
        const refspec = cleanBranch
          ? `+refs/heads/${cleanBranch}:refs/remotes/origin/${cleanBranch}`
          : 'HEAD';
        await execGit(
          ['-C', cacheDir, 'fetch', '--no-tags', '--depth', '1', '--refetch', '--no-auto-maintenance', 'origin', refspec],
          proxyEnv,
          30000,
        );
      }
    }

    const batchRes = await runGitWithStdin(
      ['-C', cacheDir, 'cat-file', '--batch'],
      stdinPayload,
      proxyEnv,
      15000,
    );
    return parseCatFileBatch(batchRes.stdout);
  });
}
