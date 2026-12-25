import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import type {
  ManagedSyncCandidate,
  SkillConflictCopy,
  SkillConflictDiff,
  SkillConflictInspectResult,
  SkillConflictResolveResult,
  SkillMountConflict,
  SnapshotData,
} from '../../shared/types.js';
import { backupDirectory } from '../core/backup.js';
import { getHomePaths, isPathInside, normalizePathKey as key } from '../core/paths.js';
import { isBinaryBuffer, normalizeLfBuffer, shouldIgnoreRelPath } from './gitRepoCache.js';
import {
  makeLink, pointsTo, readScopes, statEntry, syncAntigravityManagedSkills, wanted, withSkillLock,
} from './managedSkills.js';

const MAX_FILE_DIFF_BYTES = 64 * 1024;
const MAX_DIFF_CHARS = 120_000;
const COPY_OPTIONS = { recursive: true, verbatimSymlinks: true, preserveTimestamps: true };

export class SkillConflictError extends Error {
  constructor(message: string, readonly status: 400 | 404 = 400) {
    super(message);
  }
}

export function isSkillConflictName(name: string): boolean {
  return Boolean(name.trim()) && !name.startsWith('.') && !/[\\/\0]/.test(name)
    && (process.platform !== 'win32' || (
      !/[<>:"|?*\x01-\x1f]|[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)
    ));
}

function nameKey(name: string): string {
  return process.platform === 'win32' ? name.toLowerCase() : name;
}

// Validate parents before touching an entry. An occupied link itself may safely be unlinked.
async function hasLocalParent(entry: string): Promise<boolean> {
  let parent = path.dirname(entry);
  while (!await statEntry(parent)) {
    const ancestor = path.dirname(parent);
    if (ancestor === parent) return false;
    parent = ancestor;
  }
  return key(await fs.realpath(parent)) === key(parent);
}

async function readTree(root: string, dir = root, files = new Map<string, number>()): Promise<Map<string, number>> {
  const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relativePath = path.relative(root, fullPath).split(path.sep).join('/');
    if (shouldIgnoreRelPath(relativePath)) continue;
    if (entry.isDirectory()) await readTree(root, fullPath, files);
    else if (entry.isFile()) files.set(relativePath, (await fs.stat(fullPath)).mtimeMs);
  }
  return files;
}

function latestFileTime(files: Map<string, number>): string | undefined {
  if (!files.size) return undefined;
  let latest = -Infinity;
  for (const time of files.values()) latest = Math.max(latest, time);
  return new Date(latest).toISOString();
}

async function hashTree(root: string, files: Map<string, number>): Promise<string> {
  const hash = createHash('sha256');
  for (const file of files.keys()) {
    hash.update(file).update('\0').update(await fs.readFile(path.join(root, file))).update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

async function discoverConflict(skillName: string, snapshot: SnapshotData, homeDir?: string) {
  if (!isSkillConflictName(skillName)) throw new SkillConflictError('技能名称必须是有效的单段目录名。');
  const paths = getHomePaths(homeDir ?? snapshot.homeDir);
  const agents = Object.values(snapshot.agentDetails);
  const roots = [paths.managedSkillsDir, paths.sharedSkillsDir, ...agents.map(agent => agent.skillsDir)];
  const matchingName = (name: string) => nameKey(name) === nameKey(skillName);
  const canUse = (entry: string) => path.isAbsolute(entry) && matchingName(path.basename(entry))
    && roots.some(root => key(root) !== key(entry) && isPathInside(entry, root));

  const scopes = await readScopes(paths);
  const managedName = [...scopes.keys()].find(matchingName);
  const candidate = managedName ? path.join(paths.managedSkillsDir, managedName) : undefined;
  const managedPath = candidate && await hasLocalParent(candidate) && (await statEntry(candidate))?.isDirectory()
    ? candidate : undefined;

  const records = new Map(snapshot.skills
    .filter(skill => skill.scope !== 'system' && matchingName(skill.name) && canUse(skill.canonicalPath))
    .map(skill => [key(skill.canonicalPath), skill]));
  const copyPaths = new Map([...records].map(([id, skill]) => [id, skill.canonicalPath]));
  if (managedPath) copyPaths.set(key(managedPath), managedPath);

  const mountConflicts: SkillMountConflict[] = [];
  for (const issue of snapshot.diagnostics) {
    if (issue.code !== 'MANAGED_MOUNT_FAILED' || !matchingName(issue.skillName)) continue;
    const params = issue.diagnosticParams;
    if (params?.reason === 'antigravity-manifest' || params?.reason === 'codex-disabled') continue;
    const [entryPath] = issue.paths;
    if (!entryPath || !canUse(entryPath) || !await hasLocalParent(entryPath)) continue;
    const agent = agents.find(item => key(item.skillsDir) === key(path.dirname(entryPath))
      && (!params?.agentId || item.id === params.agentId));
    if (!agent) continue;
    const stat = await statEntry(entryPath);
    if (!stat || (managedPath && stat.isSymbolicLink() && await pointsTo(entryPath, managedPath))) continue;
    const entryKind = stat.isSymbolicLink() ? 'symlink' : 'directory';
    let actualTarget: string | undefined;
    if (entryKind === 'symlink') {
      const target = await fs.realpath(entryPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ELOOP') return undefined;
        throw error;
      });
      actualTarget = target ?? await fs.readlink(entryPath);
      if (target && canUse(target)) copyPaths.set(key(target), target);
    } else if (stat.isDirectory()) {
      copyPaths.set(key(entryPath), entryPath);
    }
    mountConflicts.push({ diagnosticId: issue.id, agentId: agent.id, agentName: agent.name, entryPath, entryKind, actualTarget });
  }

  const trees = new Map<string, Map<string, number>>();
  const copies: SkillConflictCopy[] = [];
  for (const [id, canonicalPath] of copyPaths) {
    if (!await hasLocalParent(canonicalPath) || !(await statEntry(canonicalPath))?.isDirectory()) continue;
    const files = await readTree(canonicalPath);
    trees.set(canonicalPath, files);
    const record = records.get(id);
    const owner = agents.find(agent => isPathInside(canonicalPath, agent.skillsDir));
    const isManaged = managedPath !== undefined && id === key(managedPath);
    let locationKind: SkillConflictCopy['locationKind'] = 'external';
    let locationLabel = '外部目录';
    if (isPathInside(canonicalPath, paths.managedSkillsDir)) {
      locationKind = 'managed';
      locationLabel = 'Hub 托管目录';
    } else if (isPathInside(canonicalPath, paths.sharedSkillsDir)) {
      locationKind = 'shared-pool';
      locationLabel = '~/.agents/skills 共享池';
    } else if (owner) {
      locationKind = 'agent-private';
      locationLabel = owner.name + ' 私有目录';
    }
    const attachments: SkillConflictCopy['attachments'] = record?.attachments
      .map(({ agentId, agentName, mode, linkPath }) => ({ agentId, agentName, mode, linkPath })) ?? [];
    for (const conflict of mountConflicts) {
      const { agentId, agentName, entryPath: linkPath, actualTarget, entryKind } = conflict;
      if (key(actualTarget ?? linkPath) === id && !attachments.some(item => key(item.linkPath) === key(linkPath))) {
        const mode = entryKind === 'symlink' && process.platform === 'win32' ? 'junction' : entryKind;
        attachments.push({ agentId, agentName, mode, linkPath });
      }
    }
    copies.push({
      skillId: record?.id, canonicalPath, locationKind, locationLabel, isManaged,
      fileCount: files.size, contentHash: record?.contentHash ?? await hashTree(canonicalPath, files),
      updatedAt: latestFileTime(files), hasSkillMd: files.has('SKILL.md') || Boolean(record?.hasSkillMd),
      attachments,
    });
  }
  return { paths, agents, scopes, managedName, managedPath, copies, trees, mountConflicts, canUse };
}

function chooseKeep(copies: SkillConflictCopy[], managedPath?: string): SkillConflictCopy {
  const mountedAgents = (copy: SkillConflictCopy) => new Set(copy.attachments.map(item => item.agentId)).size;
  const ordered = [...copies].sort((a, b) =>
    (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
    || Number(b.locationKind === 'shared-pool') - Number(a.locationKind === 'shared-pool')
    || mountedAgents(b) - mountedAgents(a));
  const managed = copies.find(copy => copy.canonicalPath === managedPath);
  return managed
    ? ordered.find(copy => copy.contentHash !== managed.contentHash && (copy.updatedAt ?? '') > (managed.updatedAt ?? '')) ?? managed
    : ordered[0];
}

function selectKeep(copies: SkillConflictCopy[], keepPath: string): SkillConflictCopy {
  const selected = copies.find(copy => key(copy.canonicalPath) === key(keepPath));
  if (!selected) throw new SkillConflictError('保留路径必须是本次检查发现的技能副本。');
  return selected;
}

async function diffCopies(
  from: SkillConflictCopy, to: SkillConflictCopy, trees: Map<string, Map<string, number>>,
): Promise<SkillConflictDiff> {
  const fromFiles = trees.get(from.canonicalPath)!;
  const toFiles = trees.get(to.canonicalPath)!;
  const changedFiles: SkillConflictDiff['changedFiles'] = [];
  let unifiedDiff = '';
  for (const file of [...new Set([...fromFiles.keys(), ...toFiles.keys()])].sort()) {
    const before = fromFiles.has(file) ? await fs.readFile(path.join(from.canonicalPath, file)) : undefined;
    const after = toFiles.has(file) ? await fs.readFile(path.join(to.canonicalPath, file)) : undefined;
    const binary = (before && isBinaryBuffer(before)) || (after && isBinaryBuffer(after));
    const left = before && (binary ? before : normalizeLfBuffer(before));
    const right = after && (binary ? after : normalizeLfBuffer(after));
    if (left && right && left.equals(right)) continue;
    changedFiles.push({ path: file, status: !before ? 'added' : !after ? 'removed' : 'modified' });
    if (unifiedDiff.length === MAX_DIFF_CHARS) continue;
    const fromFile = 'before/' + file;
    const toFile = 'after/' + file;
    const patch = binary ? 'Binary files ' + fromFile + ' and ' + toFile + ' differ\n'
      : createTwoFilesPatch(fromFile, toFile,
        left?.subarray(0, MAX_FILE_DIFF_BYTES).toString('utf8') ?? '',
        right?.subarray(0, MAX_FILE_DIFF_BYTES).toString('utf8') ?? '');
    const truncated = (before?.length ?? 0) > MAX_FILE_DIFF_BYTES || (after?.length ?? 0) > MAX_FILE_DIFF_BYTES;
    unifiedDiff = (unifiedDiff + patch + (truncated && !binary ? '[文件差异预览已截断]\n' : '')).slice(0, MAX_DIFF_CHARS);
  }
  return {
    fromPath: from.canonicalPath, fromLabel: from.locationLabel, toPath: to.canonicalPath, toLabel: to.locationLabel,
    changedFiles, unifiedDiff,
  };
}

export async function inspectSkillConflict(
  skillName: string, snapshot: SnapshotData, options?: { keepPath?: string; homeDir?: string },
): Promise<SkillConflictInspectResult> {
  const { paths, managedPath, copies, trees, mountConflicts } = await discoverConflict(skillName, snapshot, options?.homeDir);
  const selected = options?.keepPath === undefined ? undefined : selectKeep(copies, options.keepPath);
  if (copies.length === 0 || (copies.length === 1 && mountConflicts.length === 0)) {
    throw new SkillConflictError('未找到可修复的同名技能冲突。', 404);
  }
  const recommended = chooseKeep(copies, managedPath);
  const keep = selected ?? recommended;
  const others = copies.filter(copy => copy !== keep).sort((a, b) => Number(b.isManaged) - Number(a.isManaged));
  const diffs: SkillConflictDiff[] = [];
  for (const other of others) diffs.push(await diffCopies(other, keep, trees));
  return {
    skillName, hasManagedCopy: Boolean(managedPath), managedPath, recommendedKeepPath: recommended.canonicalPath,
    selectedKeepPath: keep.canonicalPath, copies, mountConflicts, diffs, backupDirPreview: paths.backupsDir,
  };
}

// Replace children without removing the destination directory that existing mounts point to.
async function syncDirectory(source: string, destination: string): Promise<void> {
  const before = new Map((await fs.readdir(destination, { withFileTypes: true })).map(entry => [nameKey(entry.name), entry]));
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const existing = before.get(nameKey(entry.name));
    before.delete(nameKey(entry.name));
    const from = path.join(source, entry.name);
    const to = path.join(destination, existing?.name ?? entry.name);
    if (entry.isDirectory() && existing?.isDirectory()) {
      await syncDirectory(from, to);
      continue;
    }
    if (entry.isFile() && existing?.isFile() && (await fs.readFile(from)).equals(await fs.readFile(to))) continue;
    if (existing) await fs.rm(to, { recursive: true });
    await fs.cp(from, path.join(destination, entry.name), COPY_OPTIONS);
  }
  for (const entry of before.values()) await fs.rm(path.join(destination, entry.name), { recursive: true });
}

export async function resolveSkillConflict(
  skillName: string, keepPath: string, snapshot: SnapshotData, homeDir?: string,
): Promise<SkillConflictResolveResult> {
  return withSkillLock(async () => {
    const { paths, agents, scopes, managedName, managedPath, copies, mountConflicts, canUse } =
      await discoverConflict(skillName, snapshot, homeDir);
    const selected = selectKeep(copies, keepPath).canonicalPath;
    if (copies.length === 1 && !mountConflicts.length) throw new SkillConflictError('未找到可修复的同名技能冲突。', 404);

    const keptPath = managedPath ?? selected;
    const losers = copies.filter(copy => copy.canonicalPath !== keptPath);
    if (copies.some(copy => copies.some(other =>
      copy !== other && isPathInside(copy.canonicalPath, other.canonicalPath)))) {
      throw new SkillConflictError('同名技能副本的目录互相嵌套，无法合并。');
    }
    const removals = new Map(losers.map(copy => [key(copy.canonicalPath), copy.canonicalPath]));
    const unlinks = new Map<string, string>();
    const relinks = new Map<string, string>();
    const overwrite = managedPath !== undefined && selected !== managedPath;
    const scope = managedName && managedPath ? scopes.get(managedName) : undefined;

    if (managedName && managedPath && scope) {
      for (const agent of agents.filter(item => item.supportsSkillMountToggle)) {
        const entry = path.join(agent.skillsDir, managedName);
        if (!canUse(entry) || !await hasLocalParent(entry)) {
          throw new SkillConflictError('挂载位置不在允许的技能目录内：' + entry);
        }
        const stat = await statEntry(entry);
        if (!wanted(scope, agent.id)) {
          if (stat?.isSymbolicLink()) {
            const target = await fs.realpath(entry).catch(() => '');
            if ((target && removals.has(key(target))) || await pointsTo(entry, managedPath)) {
              unlinks.set(key(entry), entry);
            }
          }
          continue;
        }
        if (stat?.isSymbolicLink()) {
          if (await pointsTo(entry, managedPath)) continue;
          unlinks.set(key(entry), entry);
        } else if (stat) {
          removals.set(key(entry), entry);
        }
        relinks.set(key(entry), entry);
      }
    } else {
      const keptCopy = copies.find(copy => copy.canonicalPath === keptPath);
      const keptAgentIds = new Set(keptCopy?.attachments.map(att => att.agentId) ?? []);
      for (const losing of losers) {
        const entries = new Set([
          ...losing.attachments.filter(attachment => attachment.mode === 'junction' || attachment.mode === 'symlink')
            .map(attachment => attachment.linkPath),
          ...agents.map(agent => path.join(agent.skillsDir, skillName)),
        ]);
        for (const entry of entries) {
          if (!canUse(entry) || !await hasLocalParent(entry)) continue;
          if (await pointsTo(entry, losing.canonicalPath)) {
            unlinks.set(key(entry), entry);
            relinks.set(key(entry), entry);
          }
        }
        if (agents.some(agent => key(agent.skillsDir) === key(path.dirname(losing.canonicalPath)))) {
          relinks.set(key(losing.canonicalPath), losing.canonicalPath);
        }
        for (const att of losing.attachments) {
          if (att.mode !== 'manifest' && att.mode !== 'native') continue;
          if (keptAgentIds.has(att.agentId)) continue;
          const agent = agents.find(item => item.id === att.agentId && item.supportsSkillMountToggle);
          if (!agent || isPathInside(keptPath, agent.skillsDir)) continue;
          const entry = path.join(agent.skillsDir, skillName);
          if (canUse(entry) && await hasLocalParent(entry) && !await statEntry(entry)) {
            relinks.set(key(entry), entry);
            keptAgentIds.add(att.agentId);
          }
        }
      }
      const codex = agents.find(agent => agent.id === 'codex');
      if (codex && losers.some(copy => key(path.dirname(copy.canonicalPath)) === key(paths.sharedSkillsDir))
        && !isPathInside(keptPath, codex.skillsDir)) {
        const entry = path.join(codex.skillsDir, skillName);
        if (canUse(entry) && await hasLocalParent(entry) && !await statEntry(entry)) relinks.set(key(entry), entry);
      }
    }

    const syncManifest = Boolean(scope && agents.some(agent => agent.id === 'antigravity' && agent.supportsSkillMountToggle));
    if ((syncManifest && (!await hasLocalParent(paths.antigravitySkillsManifestPath)
      || (await statEntry(paths.antigravitySkillsManifestPath))?.isSymbolicLink()))
      || !await hasLocalParent(path.join(paths.backupsDir, 'backup'))) {
      throw new SkillConflictError('备份目录或 Antigravity 清单指向了其他位置。');
    }
    const backups = new Map<string, string>();
    for (const original of [...(overwrite ? [keptPath] : []), ...removals.values()]) {
      const backup = await backupDirectory(original, 'resolve-' + (backups.size + 1) + '-' + skillName, paths.backupsDir);
      backups.set(original, backup.path);
    }
    const backedUpCopy = (original: string) => path.join(backups.get(original)!, path.basename(original));
    const undo: Array<() => Promise<unknown>> = [];
    try {
      if (overwrite) {
        undo.push(() => syncDirectory(backedUpCopy(keptPath), keptPath));
        await syncDirectory(selected, keptPath);
      }
      for (const entry of unlinks.values()) {
        const previousTarget = await fs.readlink(entry);
        await fs.unlink(entry);
        undo.push(() => makeLink(previousTarget, entry));
      }
      for (const entry of removals.values()) {
        undo.push(() => fs.cp(backedUpCopy(entry), entry, COPY_OPTIONS));
        await fs.rm(entry, { recursive: true });
      }
      for (const entry of relinks.values()) {
        await fs.mkdir(path.dirname(entry), { recursive: true });
        await makeLink(keptPath, entry);
        undo.push(() => fs.unlink(entry));
      }
      if (syncManifest) await syncAntigravityManagedSkills(paths, scopes);
    } catch (error) {
      const failures: unknown[] = [];
      for (const revert of undo.reverse()) {
        try { await revert(); } catch (err) { failures.push(err); }
      }
      if (failures.length) throw new AggregateError([error, ...failures], '技能冲突修复失败，部分改动未能回滚。');
      throw error;
    }
    return {
      skillName, keptPath, removedPaths: [...removals.values()], relinkedPaths: [...relinks.values()],
      backupPaths: [...backups.values()],
    };
  });
}

export async function findManagedExternalSyncCandidates(
  snapshot: SnapshotData, homeDir?: string,
): Promise<ManagedSyncCandidate[]> {
  const paths = getHomePaths(homeDir ?? snapshot.homeDir);
  const shared = new Map(snapshot.skills.filter(skill => skill.inSharedPool && skill.scope !== 'system'
    && isSkillConflictName(skill.name) && key(skill.canonicalPath) === key(path.join(paths.sharedSkillsDir, skill.name)))
    .map(skill => [nameKey(skill.name), skill]));
  const result: ManagedSyncCandidate[] = [];
  for (const managed of snapshot.skills) {
    if (!managed.managedScope || !isSkillConflictName(managed.name)
      || key(managed.canonicalPath) !== key(path.join(paths.managedSkillsDir, managed.name))) continue;
    const external = shared.get(nameKey(managed.name));
    if (!external || key(managed.canonicalPath) === key(external.canonicalPath)
      || !await hasLocalParent(managed.canonicalPath) || !await hasLocalParent(external.canonicalPath)
      || !(await statEntry(managed.canonicalPath))?.isDirectory()
      || !(await statEntry(external.canonicalPath))?.isDirectory()) continue;
    const [managedFiles, externalFiles] = await Promise.all([
      readTree(managed.canonicalPath), readTree(external.canonicalPath),
    ]);
    result.push({
      skillName: managed.name, managedPath: managed.canonicalPath, externalPath: external.canonicalPath,
      hasContentDiff: managed.contentHash !== external.contentHash,
      managedUpdatedAt: latestFileTime(managedFiles), externalUpdatedAt: latestFileTime(externalFiles),
    });
  }
  return result.sort((a, b) => a.skillName.localeCompare(b.skillName));
}
