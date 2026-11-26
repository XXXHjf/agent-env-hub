import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';
import type { SnapshotData } from '../shared/types.js';
import { getHomePaths } from '../server/core/paths.js';
import { antigravityDetector, claudeCodeDetector, codexDetector } from '../server/scanners/agents/detectors.js';
import { runFullScan } from '../server/scanners/runFullScan.js';
import { saveManagedScope } from '../server/updaters/managedSkills.js';

test('migrate from native discovery, expand globally on rescan, shrink, and preserve conflicting files', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-scope-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const p = getHomePaths(home);
  const dirs = [p.sharedSkillsDir, p.claudeSkillsDir, p.codexSkillsDir, p.antigravitySkillsDir];
  await Promise.all(dirs.map(dir => fs.mkdir(dir, { recursive: true })));
  const name = 'sample';
  const original = path.join(p.sharedSkillsDir, name);
  const canonical = path.join(p.managedSkillsDir, name);
  const config = path.join(p.codexDir, 'config.toml');
  await fs.writeFile(config, '# user configuration');
  await fs.mkdir(original);
  await fs.writeFile(path.join(original, 'SKILL.md'), '# Sample');
  const detectors = [codexDetector, claudeCodeDetector];
  const scan = () => runFullScan({ homeDir: home, detectors, skipEnv: true, persistCache: false });
  let snap = await scan();
  const skill = () => snap.skills.find(s => s.name === name && (s.managedScope || s.inSharedPool))!;
  const save = (scope: unknown) => saveManagedScope(p, snap, skill(), scope);
  const links = () => skill().attachments.map(a => a.agentId).sort();
  assert.deepEqual(links(), ['codex']);
  await save({ mode: 'selected', agentIds: ['claude-code'] });
  snap = await scan();
  assert.deepEqual(links(), ['claude-code']);
  assert.equal(skill().canonicalPath, await fs.realpath(canonical));
  assert.equal(skill().inSharedPool, false);
  await assert.rejects(fs.lstat(original), { code: 'ENOENT' });
  await save({ mode: 'global' });
  detectors.push(antigravityDetector);
  const collision = path.join(p.antigravitySkillsDir, name);
  await fs.mkdir(collision);
  await fs.writeFile(path.join(collision, 'SKILL.md'), 'mine');
  snap = await scan();
  assert.equal(skill().scope, 'global');
  assert.deepEqual(links(), ['claude-code', 'codex']);
  assert.ok(skill().diagnostics.some(d => d.code === 'MANAGED_MOUNT_FAILED'));
  assert.equal(await fs.readFile(path.join(collision, 'SKILL.md'), 'utf8'), 'mine');
  await fs.rename(collision, path.join(home, 'preserved'));
  snap = await scan();
  assert.deepEqual(links(), ['antigravity', 'claude-code', 'codex']);
  await save({ mode: 'selected', agentIds: ['codex'] });
  snap = await scan();
  assert.deepEqual(links(), ['codex']);
  assert.equal(skill().scope, 'exclusive');
  assert.equal(await fs.readFile(config, 'utf8'), '# user configuration');
  assert.equal(await fs.readFile(path.join(canonical, 'SKILL.md'), 'utf8'), '# Sample');
});

test('scope API returns the migrated skill ID and supports subsequent edits', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-api-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const paths = getHomePaths(home);
  const source = path.join(paths.claudeSkillsDir, 'api-test');
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, 'SKILL.md'), '# API test');
  const app = createApp({ homeDir: home });
  const initial = await (await app.request('/api/snapshot')).json() as { snapshot: SnapshotData };
  const oldId = initial.snapshot.skills.find(s => s.name === 'api-test')!.id;
  const apply = (id: string, agentIds: string[]) => app.request('/api/skills/' + id + '/scope', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'selected', agentIds }),
  });
  const response = await apply(oldId, ['claude-code']);
  assert.equal(response.status, 200);
  const { skillId, snapshot } = await response.json() as { skillId: string; snapshot: SnapshotData };
  assert.notEqual(skillId, oldId);
  assert.deepEqual(snapshot.skills.find(s => s.id === skillId)?.managedScope, { mode: 'selected', agentIds: ['claude-code'] });
  assert.equal((await apply(skillId, [])).status, 200);
  assert.equal((await app.request('/api/skills/' + skillId + '/doc')).status, 200);
  await assert.rejects(fs.lstat(source), { code: 'ENOENT' });
});

test('failed migration restores the source and leaves no partial scope', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-rollback-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const p = getHomePaths(home);
  const src = path.join(p.claudeSkillsDir, 'review');
  await fs.mkdir(src, { recursive: true });
  await fs.mkdir(p.codexSkillsDir, { recursive: true });
  await fs.writeFile(path.join(src, 'SKILL.md'), 'original');
  const snap = await runFullScan({ homeDir: home, detectors: [claudeCodeDetector, codexDetector], skipEnv: true, persistCache: false });
  const skill = snap.skills.find(s => s.name === 'review')!;
  // Both mount operations resolve to the same destination. The second fails after the move.
  snap.agentDetails.codex.skillsDir = p.claudeSkillsDir;
  await assert.rejects(saveManagedScope(p, snap, skill, { mode: 'global' }));
  assert.ok((await fs.lstat(src)).isDirectory());
  assert.equal(await fs.readFile(path.join(src, 'SKILL.md'), 'utf8'), 'original');
  await assert.rejects(fs.lstat(path.join(p.managedSkillsDir, 'review')), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(p.managedScopesFile), { code: 'ENOENT' });
});
