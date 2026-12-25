import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type {
  ManagedSyncCandidate, ManagedScope, SkillConflictInspectResult, SkillConflictResolveResult, SnapshotData,
} from '../shared/types.js';
import { getHomePaths } from '../server/core/paths.js';
import { createApp } from '../server/index.js';
import { antigravityDetector, claudeCodeDetector, codexDetector } from '../server/scanners/agents/detectors.js';
import { runFullScan } from '../server/scanners/runFullScan.js';
import { formatManifestPath } from '../server/updaters/antigravityManifest.js';
import { findManagedExternalSyncCandidates, inspectSkillConflict, resolveSkillConflict } from '../server/updaters/skillConflicts.js';
import { makeLink } from '../server/updaters/managedSkills.js';

const NAME = 'conflict-sample';
const OLD_DATE = new Date('2026-11-20T11:00:00.000Z');
const NEW_DATE = new Date('2026-11-21T11:00:00.000Z');
const CONFLICT_CODES = ['DIVERGENT_COPY', 'DUPLICATE_NAME', 'MANAGED_MOUNT_FAILED'];
const conflicts = (snapshot: SnapshotData, name = NAME) => snapshot.diagnostics
  .filter(issue => issue.skillName === name && CONFLICT_CODES.includes(issue.code));

async function fixture(t: TestContext) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-conflicts-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const paths = getHomePaths(await fs.realpath(temp));
  await Promise.all([paths.antigravitySkillsDir, paths.claudeSkillsDir, paths.codexSkillsDir].map(dir =>
    fs.mkdir(dir, { recursive: true })));
  await fs.writeFile(path.join(paths.codexDir, 'config.toml'), '# Codex');
  const scan = () => runFullScan({
    homeDir: paths.homeDir, detectors: [antigravityDetector, claudeCodeDetector, codexDetector],
    skipEnv: true, persistCache: false,
  });
  return {
    paths, scan,
    managed: path.join(paths.managedSkillsDir, NAME),
    shared: path.join(paths.sharedSkillsDir, NAME),
    antigravity: path.join(paths.antigravitySkillsDir, NAME),
    claude: path.join(paths.claudeSkillsDir, NAME),
    codex: path.join(paths.codexSkillsDir, NAME),
  };
}

async function writeCopy(dir: string, content: string, time = OLD_DATE) {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  await fs.writeFile(file, content);
  await fs.utimes(file, time, time);
}

async function writeScope(paths: ReturnType<typeof getHomePaths>, scopes: Record<string, ManagedScope>) {
  await fs.mkdir(paths.hubDataDir, { recursive: true });
  await fs.writeFile(paths.managedScopesFile, JSON.stringify(scopes));
}

async function backupCopies(result: SkillConflictResolveResult, backupDir: string) {
  const files = new Map<string, string>();
  for (const backup of result.backupPaths) {
    assert.equal(path.dirname(backup), backupDir);
    const meta = JSON.parse(await fs.readFile(path.join(backup, 'meta.json'), 'utf8')) as { sources: string[] };
    files.set(meta.sources[0], path.join(backup, path.basename(meta.sources[0])));
  }
  return files;
}

const readSkill = (dir: string) => fs.readFile(path.join(dir, 'SKILL.md'), 'utf8');

test('keeping the external update mirrors into the Hub directory, backs up both copies, and restores mounts', async t => {
  const { paths, scan, managed, shared, antigravity, claude, codex } = await fixture(t);
  await writeCopy(managed, '# Hub version\n');
  await writeCopy(shared, '# CLI update\n', NEW_DATE);
  await fs.mkdir(path.join(managed, 'obsolete'));
  await fs.writeFile(path.join(managed, 'obsolete', 'old.txt'), 'old');
  await fs.utimes(path.join(managed, 'obsolete', 'old.txt'), OLD_DATE, OLD_DATE);
  await fs.mkdir(path.join(shared, 'references'));
  await fs.writeFile(path.join(shared, 'references', 'new.md'), 'new');
  await fs.utimes(path.join(shared, 'references', 'new.md'), NEW_DATE, NEW_DATE);
  await writeScope(paths, { [NAME]: { mode: 'global' } });
  await makeLink(managed, codex);
  await makeLink(shared, antigravity);
  await makeLink(shared, claude);
  await fs.writeFile(paths.antigravitySkillsManifestPath, JSON.stringify({ exclude: ['draft'] }));
  const directoryBefore = await fs.lstat(managed, { bigint: true });
  const codexBefore = await fs.lstat(codex, { bigint: true });
  const snapshot = await scan();
  assert.deepEqual(conflicts(snapshot).map(issue => issue.code).sort(), [
    'DIVERGENT_COPY', 'MANAGED_MOUNT_FAILED', 'MANAGED_MOUNT_FAILED',
  ]);
  for (const [agentId, agentName, entryPath] of [
    ['antigravity', 'Antigravity', antigravity], ['claude-code', 'Claude Code', claude],
  ]) {
    const issue = snapshot.diagnostics.find(item => item.id === 'managed:' + agentId + ':' + NAME)!;
    assert.deepEqual(issue.paths, [entryPath, managed]);
    assert.deepEqual(issue.diagnosticParams, { reason: 'existing-link', agentId, agentName, entryPath, actualTarget: shared });
    assert.match(issue.message, /指向了其他位置/);
  }
  const inspection = await inspectSkillConflict(NAME, snapshot);
  assert.equal(inspection.managedPath, managed);
  assert.equal(inspection.recommendedKeepPath, shared);
  assert.equal(inspection.selectedKeepPath, shared);
  assert.equal(inspection.backupDirPreview, paths.backupsDir);
  assert.equal(inspection.copies.find(copy => copy.isManaged)?.updatedAt, OLD_DATE.toISOString());
  assert.deepEqual(inspection.mountConflicts.map(mount => mount.actualTarget), [shared, shared]);
  const [diff] = inspection.diffs;
  assert.equal(diff.fromPath, managed);
  assert.equal(diff.toPath, shared);
  assert.match(diff.unifiedDiff, /^\+# CLI update$/m);
  assert.deepEqual(diff.changedFiles, [
    { path: 'SKILL.md', status: 'modified' }, { path: 'obsolete/old.txt', status: 'removed' },
    { path: 'references/new.md', status: 'added' },
  ]);

  const result = await resolveSkillConflict(NAME, shared, snapshot);
  assert.equal(result.keptPath, managed);
  assert.deepEqual(result.removedPaths, [shared]);
  assert.deepEqual(result.relinkedPaths.sort(), [antigravity, claude].sort());
  assert.equal((await fs.lstat(managed, { bigint: true })).ino, directoryBefore.ino);
  assert.equal((await fs.lstat(codex, { bigint: true })).ino, codexBefore.ino);
  for (const entry of [codex, antigravity, claude]) {
    assert.equal(await fs.realpath(entry), managed);
    assert.equal(await readSkill(entry), '# CLI update\n');
  }
  await assert.rejects(fs.lstat(shared), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(path.join(managed, 'obsolete')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(managed, 'references', 'new.md'), 'utf8'), 'new');
  const backups = await backupCopies(result, paths.backupsDir);
  assert.equal(await readSkill(backups.get(managed)!), '# Hub version\n');
  assert.equal(await readSkill(backups.get(shared)!), '# CLI update\n');
  assert.deepEqual(JSON.parse(await fs.readFile(paths.antigravitySkillsManifestPath, 'utf8')), {
    exclude: ['draft'], entries: [{ path: formatManifestPath(paths.managedSkillsDir), include_only: [NAME] }],
  });
  assert.deepEqual(conflicts(await scan()), []);
});

test('explicitly keeping the Hub version leaves its files intact and backs up the discarded external update', async t => {
  const { paths, scan, managed, shared, antigravity, claude, codex } = await fixture(t);
  await writeCopy(managed, '# Hub version\n');
  await writeCopy(shared, '# External version\n', NEW_DATE);
  await writeScope(paths, { [NAME]: { mode: 'global' } });
  await makeLink(shared, claude);
  await makeLink(shared, antigravity);
  const snapshot = await scan();
  const inspection = await inspectSkillConflict(NAME, snapshot, { keepPath: managed });
  assert.equal(inspection.recommendedKeepPath, shared);
  assert.equal(inspection.selectedKeepPath, managed);
  assert.match(inspection.diffs[0].unifiedDiff, /^\+# Hub version$/m);
  const result = await resolveSkillConflict(NAME, managed, snapshot);
  assert.deepEqual(result.removedPaths, [shared]);
  assert.equal(result.backupPaths.length, 1);
  const backups = await backupCopies(result, paths.backupsDir);
  assert.equal(await readSkill(backups.get(shared)!), '# External version\n');
  await assert.rejects(fs.lstat(shared), { code: 'ENOENT' });
  for (const entry of [codex, claude, antigravity]) {
    assert.equal(await fs.realpath(entry), managed);
    assert.equal(await readSkill(entry), '# Hub version\n');
  }
  assert.deepEqual(conflicts(await scan()), []);
});

test('repairs a mount-only collision over an occupied path and backs up the original entry', async t => {
  const { paths, scan, managed, claude } = await fixture(t);
  await writeCopy(managed, '# Hub version\n');
  await writeScope(paths, { [NAME]: { mode: 'selected', agentIds: ['claude-code'] } });
  await fs.writeFile(claude, 'occupying file');
  const snapshot = await scan();
  const [issue] = conflicts(snapshot);
  assert.equal(conflicts(snapshot).length, 1);
  assert.deepEqual(issue.diagnosticParams, {
    reason: 'existing-directory', agentId: 'claude-code', agentName: 'Claude Code', entryPath: claude,
  });
  assert.match(issue.message, /已存在同名独立目录/);
  assert.deepEqual(issue.paths, [claude, managed]);
  const inspection = await inspectSkillConflict(NAME, snapshot);
  assert.equal(inspection.copies.length, 1);
  assert.deepEqual(inspection.diffs, []);
  assert.equal(inspection.mountConflicts[0].entryKind, 'directory');
  const result = await resolveSkillConflict(NAME, managed, snapshot);
  assert.deepEqual(result.removedPaths, [claude]);
  assert.deepEqual(result.relinkedPaths, [claude]);
  const backups = await backupCopies(result, paths.backupsDir);
  assert.equal(await fs.readFile(backups.get(claude)!, 'utf8'), 'occupying file');
  assert.equal(await fs.realpath(claude), managed);
  assert.deepEqual(conflicts(await scan()), []);
});

test('discovers unlisted private mount copies, respects selected scope, and leaves out-of-root link targets intact', async t => {
  const { paths, scan, managed, antigravity, claude, codex } = await fixture(t);
  const outside = path.join(paths.homeDir, 'outside', NAME);
  await writeCopy(managed, '# Hub version');
  await writeCopy(claude, '# Private version', NEW_DATE);
  await writeCopy(outside, '# Outside version', NEW_DATE);
  await makeLink(outside, antigravity);
  await makeLink(claude, codex);
  await writeScope(paths, { [NAME]: { mode: 'selected', agentIds: ['antigravity', 'claude-code'] } });
  const snapshot = await scan();
  // An older or incomplete snapshot may only have the mount diagnostics.
  snapshot.skills = snapshot.skills.filter(skill => skill.managedScope);
  snapshot.diagnostics = snapshot.diagnostics.filter(issue => issue.code === 'MANAGED_MOUNT_FAILED');
  const inspection = await inspectSkillConflict(NAME, snapshot);
  assert.deepEqual(inspection.copies.map(copy => copy.canonicalPath).sort(), [managed, claude].sort());
  assert.equal(inspection.copies.find(copy => copy.canonicalPath === claude)?.locationKind, 'agent-private');
  assert.equal(inspection.recommendedKeepPath, claude);
  await assert.rejects(resolveSkillConflict(NAME, outside, snapshot), /保留路径必须/);
  const result = await resolveSkillConflict(NAME, managed, snapshot);
  assert.deepEqual(result.removedPaths, [claude]);
  assert.deepEqual(result.relinkedPaths.sort(), [antigravity, claude].sort());
  const backups = await backupCopies(result, paths.backupsDir);
  assert.equal(await readSkill(backups.get(claude)!), '# Private version');
  assert.equal(await readSkill(outside), '# Outside version');
  await assert.rejects(fs.lstat(codex), { code: 'ENOENT' });
  assert.deepEqual(conflicts(await scan()), []);
});

test('merges unowned duplicate copies and keeps native Codex and explicit mounts working', async t => {
  const { paths, scan, shared, claude, antigravity, codex } = await fixture(t);
  await writeCopy(shared, '# Same version');
  await writeCopy(claude, '# Same version');
  await makeLink(shared, antigravity);
  const snapshot = await scan();
  assert.deepEqual(conflicts(snapshot).map(issue => issue.code), ['DUPLICATE_NAME']);
  const inspection = await inspectSkillConflict(NAME, snapshot);
  assert.equal(inspection.hasManagedCopy, false);
  assert.equal(inspection.recommendedKeepPath, shared);
  assert.deepEqual(inspection.diffs[0].changedFiles, []);
  const result = await resolveSkillConflict(NAME, claude, snapshot);
  assert.equal(result.keptPath, claude);
  assert.deepEqual(result.removedPaths, [shared]);
  assert.deepEqual(result.relinkedPaths.sort(), [antigravity, codex].sort());
  assert.equal(await fs.realpath(antigravity), claude);
  assert.equal(await fs.realpath(codex), claude);
  await assert.rejects(fs.lstat(shared), { code: 'ENOENT' });
  const backups = await backupCopies(result, paths.backupsDir);
  assert.equal(await readSkill(backups.get(shared)!), '# Same version');
  assert.deepEqual(conflicts(await scan()), []);
});

test('replaces a discarded private copy with a link so its owner still sees the skill', async t => {
  const { scan, claude, antigravity } = await fixture(t);
  await writeCopy(claude, '# Keep me', NEW_DATE);
  await writeCopy(antigravity, '# Old private copy');
  const snapshot = await scan();
  const result = await resolveSkillConflict(NAME, claude, snapshot);
  assert.deepEqual(result.removedPaths, [antigravity]);
  assert.deepEqual(result.relinkedPaths, [antigravity]);
  assert.equal(await fs.realpath(antigravity), claude);
  assert.equal(await readSkill(antigravity), '# Keep me');
  assert.deepEqual(conflicts(await scan()), []);
});

test('rolls back the content and mount changes when the Antigravity manifest cannot be updated', async t => {
  const { paths, scan, managed, shared, antigravity, claude, codex } = await fixture(t);
  await writeCopy(managed, '# Hub version');
  await writeCopy(shared, '# CLI update', NEW_DATE);
  await writeScope(paths, { [NAME]: { mode: 'global' } });
  await makeLink(shared, antigravity);
  await makeLink(shared, claude);
  await fs.writeFile(paths.antigravitySkillsManifestPath, '{ invalid json');
  const snapshot = await scan();
  await assert.rejects(resolveSkillConflict(NAME, shared, snapshot), /Invalid JSON/);
  assert.equal(await readSkill(managed), '# Hub version');
  assert.equal(await readSkill(shared), '# CLI update');
  assert.equal(await fs.realpath(antigravity), shared);
  assert.equal(await fs.realpath(claude), shared);
  assert.equal(await fs.realpath(codex), managed);
  assert.equal(await fs.readFile(paths.antigravitySkillsManifestPath, 'utf8'), '{ invalid json');
});

test('finds managed/shared pairs in name order, including identical content, with recursive file times', async t => {
  const { paths, scan, managed, shared, claude } = await fixture(t);
  const sameName = 'aaa-identical';
  const managedSame = path.join(paths.managedSkillsDir, sameName);
  const sharedSame = path.join(paths.sharedSkillsDir, sameName);
  await writeCopy(managed, '# Hub version');
  await writeCopy(shared, '# CLI update');
  await writeCopy(claude, '# Agent private version');
  await writeCopy(managedSame, '# Same content');
  await writeCopy(sharedSame, '# Same content', NEW_DATE);
  await writeCopy(path.join(paths.managedSkillsDir, 'only-managed'), '# No shared copy');
  await writeCopy(path.join(paths.sharedSkillsDir, 'only-shared'), '# No Hub copy');
  await writeScope(paths, Object.fromEntries([NAME, sameName, 'only-managed'].map(name => [name, { mode: 'selected', agentIds: [] }])));
  for (const [root, folder, time] of [
    [shared, 'references', NEW_DATE], [managed, 'node_modules', NEW_DATE], [managed, '.git', NEW_DATE],
    [managed, '__pycache__', NEW_DATE],
  ] as const) {
    const dir = path.join(root, folder);
    await fs.mkdir(dir);
    const file = path.join(dir, 'data.txt');
    await fs.writeFile(file, 'metadata');
    await fs.utimes(file, time, time);
  }
  const candidates = await findManagedExternalSyncCandidates(await scan(), paths.homeDir);
  assert.deepEqual(candidates, [
    { skillName: sameName, managedPath: managedSame, externalPath: sharedSame, hasContentDiff: false,
      managedUpdatedAt: OLD_DATE.toISOString(), externalUpdatedAt: NEW_DATE.toISOString() },
    { skillName: NAME, managedPath: managed, externalPath: shared, hasContentDiff: true,
      managedUpdatedAt: OLD_DATE.toISOString(), externalUpdatedAt: NEW_DATE.toISOString() },
  ]);
});

test('diff lists binary and large changes within preview limits and ignores generated folders', async t => {
  const { scan, managed, shared, paths } = await fixture(t);
  await writeCopy(managed, '# Same instructions');
  await writeCopy(shared, '# Same instructions', NEW_DATE);
  await writeScope(paths, { [NAME]: { mode: 'global' } });
  await fs.writeFile(path.join(managed, 'a-binary'), Buffer.from([0, 50]));
  await fs.writeFile(path.join(shared, 'a-binary'), Buffer.from([0, 60]));
  await fs.writeFile(path.join(shared, 'b-large'), 'x'.repeat(70_000));
  await fs.writeFile(path.join(shared, 'c-large'), 'y'.repeat(70_000));
  await fs.mkdir(path.join(shared, '.git'));
  await fs.writeFile(path.join(shared, '.git', 'config'), 'internal');
  const inspection = await inspectSkillConflict(NAME, await scan(), { keepPath: shared });
  const { changedFiles, unifiedDiff } = inspection.diffs[0];
  assert.deepEqual(changedFiles, [
    { path: 'a-binary', status: 'modified' }, { path: 'b-large', status: 'added' },
    { path: 'c-large', status: 'added' },
  ]);
  assert.match(unifiedDiff, /Binary files before\/a-binary and after\/a-binary differ/);
  assert.equal(unifiedDiff.match(/x+/g)?.at(-1)?.length, 64 * 1024);
  assert.equal(unifiedDiff.length, 120_000);
});

test('demo HTTP update, rescan, inspect and resolve share the same conflict state', async t => {
  const { paths } = await fixture(t);
  const app = createApp({ demoMode: true, homeDir: paths.homeDir });
  const post = (action: string, body?: object) => app.request('/api/' + action, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  });
  const name = 'modern-web-guidance';
  assert.equal((await post('actions/conflicts/inspect', { skillName: name })).status, 404);
  const update = await post('actions/skills-update/stream');
  assert.equal(update.status, 200);
  const events = (await update.text()).trim().split('\n').map(line => JSON.parse(line));
  const { code, snapshot, syncCandidates } = events.at(-1) as {
    code: number; snapshot: SnapshotData; syncCandidates: ManagedSyncCandidate[];
  };
  assert.equal(code, 0);
  assert.equal(syncCandidates.length, 1);
  const [candidate] = syncCandidates;
  assert.equal(candidate.skillName, name);
  assert.equal(candidate.hasContentDiff, true);
  assert.equal(conflicts(snapshot, name).length, 3);
  const refreshed = await (await post('scan')).json() as { snapshot: SnapshotData };
  assert.equal(conflicts(refreshed.snapshot, name).length, 3);

  const response = await post('actions/conflicts/inspect', { skillName: name });
  assert.equal(response.status, 200);
  const inspected = await response.json() as SkillConflictInspectResult;
  assert.equal(inspected.copies.length, 2);
  assert.equal(inspected.mountConflicts.length, 2);
  assert.equal(inspected.managedPath, candidate.managedPath);
  assert.equal(inspected.selectedKeepPath, candidate.externalPath);
  assert.match(inspected.diffs[0].unifiedDiff, /^\+Restore focus/m);

  for (const action of ['inspect', 'resolve']) {
    for (const skillName of ['', '..', '../escape', 'escape\\child', '.hidden', 42]) {
      assert.equal((await post('actions/conflicts/' + action, { skillName, keepPath: candidate.externalPath })).status, 400);
    }
    assert.equal((await post('actions/conflicts/' + action, { skillName: name, keepPath: path.join(paths.homeDir, name) })).status, 400);
    assert.equal((await post('actions/conflicts/' + action, { skillName: 'unknown', keepPath: candidate.managedPath })).status, 404);
  }
  const resolved = await (await post('actions/conflicts/resolve', {
    skillName: name, keepPath: candidate.externalPath,
  })).json() as { ok: boolean; result: SkillConflictResolveResult; snapshot: SnapshotData };
  assert.ok(resolved.ok);
  assert.equal(resolved.result.keptPath, candidate.managedPath);
  assert.deepEqual(resolved.result.removedPaths, [candidate.externalPath]);
  assert.equal(resolved.snapshot.skills.find(skill => skill.name === name)?.canonicalPath, candidate.managedPath);
  assert.deepEqual(conflicts(resolved.snapshot, name), []);
  assert.deepEqual(resolved.snapshot.skills.find(skill => skill.name === name)?.diagnostics, []);
  assert.equal((await post('actions/conflicts/inspect', { skillName: name })).status, 404);
});

test('preserves unselected agent unrelated link when resolving managed conflict and keeps Antigravity manifest visibility on unmanaged merge', async t => {
  // 1. Managed scope only for codex; claude points to an unrelated outside skill -> must stay intact
  const f1 = await fixture(t);
  const unrelated = path.join(f1.paths.homeDir, 'custom-other', NAME);
  await writeCopy(f1.managed, '# Hub version', NEW_DATE);
  await writeCopy(f1.shared, '# Old shared copy', OLD_DATE);
  await writeCopy(unrelated, '# Claude unrelated skill', OLD_DATE);
  await writeScope(f1.paths, { [NAME]: { mode: 'selected', agentIds: ['codex'] } });
  await makeLink(f1.managed, f1.codex);
  await makeLink(unrelated, f1.claude);
  const snap1 = await f1.scan();
  await resolveSkillConflict(NAME, f1.managed, snap1);
  assert.equal(await fs.realpath(f1.claude), unrelated);
  assert.equal(await readSkill(f1.claude), '# Claude unrelated skill');
  assert.equal(await fs.realpath(f1.codex), f1.managed);
  await assert.rejects(fs.lstat(f1.shared), { code: 'ENOENT' });

  // 2. Unmanaged shared pool accessed via Antigravity skills.json manifest -> merging to Claude keeps Antigravity attached
  const f2 = await fixture(t);
  await writeCopy(f2.shared, '# Shared copy', OLD_DATE);
  await writeCopy(f2.claude, '# Claude private', NEW_DATE);
  await fs.writeFile(
    f2.paths.antigravitySkillsManifestPath,
    JSON.stringify({ entries: [{ path: formatManifestPath(f2.paths.sharedSkillsDir) }] }),
  );
  const snap2 = await f2.scan();
  const res2 = await resolveSkillConflict(NAME, f2.claude, snap2);
  assert.ok(res2.relinkedPaths.includes(f2.antigravity));
  assert.equal(await fs.realpath(f2.antigravity), f2.claude);
  assert.equal(await fs.realpath(f2.codex), f2.claude);
  assert.deepEqual(conflicts(await f2.scan()), []);
});
