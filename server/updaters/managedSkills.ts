import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DiagnosticIssue, ManagedScope, SkillRecord, SnapshotData } from '../../shared/types.js';
import { backupDirectory } from '../core/backup.js';
import { normalizePathKey as key, type HomePaths } from '../core/paths.js';
import type { DetectedAgentRaw } from '../scanners/agents/detectors.js';
import { inspectSkillEntry } from '../scanners/skills/junctionResolver.js';
import { restoreAntigravityManifest, syncAntigravityManagedManifest } from './antigravityManifest.js';

type Agent = Pick<DetectedAgentRaw, 'id' | 'skillsDir' | 'supportsSkillMountToggle'>;
export type ScopeMap = Map<string, ManagedScope>;

let pending = Promise.resolve();
export function withSkillLock<T>(job: () => Promise<T>): Promise<T> {
  const result = pending.then(job);
  pending = result.then(() => {}, () => {});
  return result;
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export async function readScopes(paths: HomePaths): Promise<ScopeMap> {
  try {
    return new Map(Object.entries(JSON.parse(await fs.readFile(paths.managedScopesFile, 'utf8'))));
  } catch (err) {
    if (missing(err)) return new Map();
    throw err;
  }
}

export async function statEntry(file: string) {
  try { return await fs.lstat(file); }
  catch (err) { if (missing(err)) return null; throw err; }
}

export function wanted(scope: ManagedScope, id: string) {
  return scope.mode === 'global' || scope.agentIds.includes(id);
}

export function makeLink(source: string, entry: string) {
  return fs.symlink(source, entry, process.platform === 'win32' ? 'junction' : 'dir');
}

export function parseScope(value: unknown, agents: Agent[]): ManagedScope {
  const scope = value as Partial<{ mode: string; agentIds: string[] }> | null;
  if (scope?.mode === 'global') return { mode: 'global' };
  if (scope?.mode !== 'selected' || !Array.isArray(scope.agentIds) ||
      scope.agentIds.some(id => !agents.some(a => a.id === id && a.supportsSkillMountToggle))) {
    throw new Error('Select one or more installed agents.');
  }
  return { mode: 'selected', agentIds: [...new Set(scope.agentIds)] };
}

export async function pointsTo(entry: string, source: string) {
  const stat = await statEntry(entry);
  if (!stat?.isSymbolicLink()) return false;
  try {
    const resolvedSource = await fs.realpath(source).catch(() => source);
    return key(await fs.realpath(entry)) === key(resolvedSource);
  }
  catch (err) { if (missing(err)) return false; throw err; }
}

async function collectAntigravityManagedSkills(paths: HomePaths, scopes: ScopeMap): Promise<string[]> {
  const active: string[] = [];
  for (const [name, scope] of scopes) {
    if (!name || path.basename(name) !== name || name.startsWith('.')) continue;
    if (!wanted(scope, 'antigravity')) continue;
    const target = path.join(paths.managedSkillsDir, name);
    if (!(await statEntry(target))?.isDirectory()) continue;
    const entry = path.join(paths.antigravitySkillsDir, name);
    if (await pointsTo(entry, target)) {
      active.push(name);
    }
  }
  return active.sort((a, b) => a.localeCompare(b));
}

export async function syncAntigravityManagedSkills(paths: HomePaths, scopes: ScopeMap): Promise<void> {
  const active = await collectAntigravityManagedSkills(paths, scopes);
  await syncAntigravityManagedManifest(paths, active);
}

export async function saveManagedScope(paths: HomePaths, snapshot: SnapshotData, skill: Pick<SkillRecord, 'id' | 'name' | 'canonicalPath' | 'scope' | 'attachments'>, value: unknown) {
  const agents = Object.values(snapshot.agentDetails).filter(a => a.supportsSkillMountToggle);
  const scope = parseScope(value, agents);
  const name = skill.name;
  const source = skill.canonicalPath;
  const target = path.join(paths.managedSkillsDir, name);
  const alreadyManaged = key(source) === key(target);
  const roots = [paths.sharedSkillsDir, ...agents.map(a => a.skillsDir)];
  if (!name || path.basename(name) !== name || name.startsWith('.') || skill.scope === 'system' ||
      (!alreadyManaged && !roots.some(dir => key(path.join(dir, name)) === key(source)))) {
    throw new Error('Only local skill directories in a detected agent or shared pool can be migrated.');
  }
  if (!(await statEntry(source))?.isDirectory() || key(await fs.realpath(source)) !== key(source) ||
      !(await fs.stat(path.join(source, 'SKILL.md'))).isFile()) throw new Error('Skill directory changed. Rescan first.');
  if (!alreadyManaged && await statEntry(target)) throw new Error('Destination already exists: ' + target);
  if (!alreadyManaged && snapshot.skills.some(s => s.id !== skill.id && s.name.toLowerCase() === name.toLowerCase())) {
    throw new Error('Resolve the separate same-name skills before migration: ' + name);
  }
  const scopes = await readScopes(paths);
  // Aliased entries need their original names preserved. Ask the user to resolve them explicitly.
  if (skill.attachments.some(a => a.mode !== 'native' && a.mode !== 'manifest' && key(a.linkPath) !==
      key(path.join(snapshot.agentDetails[a.agentId].skillsDir, name)))) throw new Error('Resolve renamed skill links first.');
  const remove: string[] = [];
  const legacy = path.join(paths.sharedSkillsDir, name);
  if (key(legacy) !== key(source) && await statEntry(legacy)) {
    if (!await pointsTo(legacy, source)) throw new Error('Shared pool conflict: ' + legacy);
    remove.push(legacy);
  }
  const add: string[] = [];
  for (const agent of agents) {
    const entry = path.join(agent.skillsDir, name);
    const selected = wanted(scope, agent.id);
    const stat = await statEntry(entry);
    if (stat && key(entry) !== key(source)) {
      if (!await pointsTo(entry, source)) {
        if (!selected && alreadyManaged) continue;
        throw new Error('Existing skill entry: ' + entry);
      }
      if (!selected || !alreadyManaged) remove.push(entry);
      else continue;
    }
    if (selected) add.push(entry);
  }

  const undo: Array<() => Promise<unknown>> = [];
  const temporary = paths.managedScopesFile + '.' + randomUUID();
  try {
    await fs.mkdir(paths.managedSkillsDir, { recursive: true });
    if (!alreadyManaged) await backupDirectory(source, 'migrate-' + name, paths.backupsDir);
    for (const entry of remove) {
      const previous = await fs.readlink(entry);
      await fs.unlink(entry);
      undo.push(() => makeLink(previous, entry));
    }
    if (!alreadyManaged) {
      await fs.rename(source, target);
      undo.push(() => fs.rename(target, source));
    }
    for (const entry of add) {
      await fs.mkdir(path.dirname(entry), { recursive: true });
      await makeLink(target, entry);
      undo.push(() => fs.unlink(entry));
    }
    scopes.set(name, scope);
    if (agents.some(a => a.id === 'antigravity')) {
      const active = await collectAntigravityManagedSkills(paths, scopes);
      const manifestSync = await syncAntigravityManagedManifest(paths, active);
      if (manifestSync.changed) {
        undo.push(() => restoreAntigravityManifest(paths, manifestSync.previousRaw));
      }
    }
    await fs.writeFile(temporary, JSON.stringify(Object.fromEntries(scopes), null, 2), 'utf8');
    await fs.rename(temporary, paths.managedScopesFile);
  } catch (error) {
    const failures: unknown[] = [];
    for (const revert of undo.reverse()) {
      try { await revert(); } catch (err) { failures.push(err); }
    }
    if (failures.length) throw new Error(String(error) + '; rollback: ' + failures.join(', '));
    throw error;
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

// Reapply persisted opt-in scopes during a full scan, including newly detected agents.
export async function reconcileManagedSkills(paths: HomePaths, agents: DetectedAgentRaw[], scopes: ScopeMap) {
  const issues: DiagnosticIssue[] = [];
  for (const [name, scope] of scopes) {
    if (!name || path.basename(name) !== name || name.startsWith('.')) continue;
    const target = path.join(paths.managedSkillsDir, name);
    if (!(await statEntry(target))?.isDirectory()) continue;
    for (const agent of agents.filter(a => a.installed && a.supportsSkillMountToggle)) {
      const entry = path.join(agent.skillsDir, name);
      try {
        if (!wanted(scope, agent.id)) {
          if (await pointsTo(entry, target)) {
            await fs.unlink(entry);
          }
          const targetKey = key(await fs.realpath(target).catch(() => target));
          agent.skillEntries = agent.skillEntries.filter(
            e => key(e.entryPath) !== key(entry)
              && !(agent.id === 'antigravity' && e.mode === 'manifest' && e.canonicalKey === targetKey),
          );
          continue;
        }
        const stat = await statEntry(entry);
        if (stat && !(stat.isSymbolicLink() && await pointsTo(entry, target))) {
          const diagnosticParams = { agentId: agent.id, agentName: agent.name, entryPath: entry };
          const issue: Omit<DiagnosticIssue, 'message'> = {
            id: 'managed:' + agent.id + ':' + name, code: 'MANAGED_MOUNT_FAILED',
            severity: 'warning', skillName: name, paths: [entry, target],
          };
          if (stat.isSymbolicLink()) {
            const actualTarget = await fs.realpath(entry).catch(() => fs.readlink(entry).catch(() => ''));
            issues.push({
              ...issue,
              message: `${agent.name} 中的技能链接指向了其他位置（${actualTarget || entry}），未指向 Hub 托管目录`,
              diagnosticParams: { ...diagnosticParams, reason: 'existing-link', actualTarget },
            });
          } else {
            issues.push({
              ...issue,
              message: `${agent.name} 中已存在同名独立目录（${entry}），阻止了 Hub 挂载`,
              diagnosticParams: { ...diagnosticParams, reason: 'existing-directory' },
            });
          }
          continue;
        }
        if (!stat) {
          await fs.mkdir(agent.skillsDir, { recursive: true });
          await makeLink(target, entry);
        }
        const inspected = await inspectSkillEntry(entry, name);
        if (inspected) {
          agent.skillsDirExists = true;
          agent.skillEntries = agent.skillEntries.filter(
            e => key(e.entryPath) !== key(entry) && e.canonicalKey !== inspected.canonicalKey,
          );
          agent.skillEntries.push(inspected);
        }
      } catch (err) {
        issues.push({ id: 'managed:' + agent.id + ':' + name, code: 'MANAGED_MOUNT_FAILED',
          severity: 'warning', skillName: name, message: `无法在 ${agent.name} 中挂载 Hub 托管技能（${entry}）：${String(err)}`,
          diagnosticParams: { reason: 'mount-error', agentId: agent.id, agentName: agent.name, entryPath: entry, detail: String(err) },
          paths: [entry, target] });
      }
    }
  }
  const antigravity = agents.find(a => a.id === 'antigravity' && a.installed && a.supportsSkillMountToggle);
  if (antigravity) {
    try {
      await syncAntigravityManagedSkills(paths, scopes);
      if (await statEntry(paths.antigravitySkillsManifestPath)
          && !antigravity.configFilesRead.some(f => key(f) === key(paths.antigravitySkillsManifestPath))) {
        antigravity.configFilesRead.push(paths.antigravitySkillsManifestPath);
      }
    } catch (err) {
      issues.push({
        id: 'managed:antigravity:skills.json',
        code: 'MANAGED_MOUNT_FAILED',
        severity: 'warning',
        skillName: 'skills.json',
        message: '无法同步 Antigravity 的 skills.json 清单：' + String(err),
        diagnosticParams: { reason: 'antigravity-manifest', detail: String(err) },
        paths: [paths.antigravitySkillsManifestPath, paths.managedSkillsDir],
      });
    }
  }
  return issues;
}
