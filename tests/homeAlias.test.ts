import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { SnapshotData } from '../shared/types.js';
import { getHomePaths } from '../server/core/paths.js';
import { createApp } from '../server/index.js';
import { claudeCodeDetector, codexDetector } from '../server/scanners/agents/detectors.js';
import { runFullScan } from '../server/scanners/runFullScan.js';
import { saveManagedScope } from '../server/updaters/managedSkills.js';

test('a linked home supports Codex opt-outs and allows only local skill migration', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-alias-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const actual = path.join(tmp, 'actual');
  const alias = path.join(tmp, 'home alias');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.mkdir(actual);
  await fs.symlink(actual, alias, linkType);

  const home = path.join(alias, 'new-home');
  const paths = getHomePaths(home);
  assert.equal(paths.homeAlias, home);
  assert.equal(paths.homeDir, path.join(await fs.realpath(actual), 'new-home'));
  const shared = path.join(home, '.agents', 'skills', 'local');
  await fs.mkdir(shared, { recursive: true });
  await fs.writeFile(path.join(shared, 'SKILL.md'), '# Local');
  await fs.mkdir(paths.claudeSkillsDir, { recursive: true });
  await fs.mkdir(paths.codexSkillsDir, { recursive: true });
  const config = path.join(paths.codexDir, 'config.toml');
  const rule = JSON.stringify(path.join(shared, 'SKILL.md'));
  const outsideRule = JSON.stringify(path.join(home + '-external', '.agents', 'skills', 'local', 'SKILL.md'));
  await fs.writeFile(config, `[[skills.config]]\npath = ${rule}\nenabled = false\n\n[[skills.config]]\npath = ${outsideRule}\nenabled = false\n`);

  const outside = path.join(tmp, 'elsewhere', 'external');
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(outside, 'SKILL.md'), '# External');
  const externalMount = path.join(paths.claudeSkillsDir, 'external');
  await fs.symlink(outside, externalMount, linkType);

  const app = createApp({ homeDir: home });
  const response = await app.request('/api/snapshot');
  assert.equal(response.status, 200);
  const { snapshot } = await response.json() as { snapshot: SnapshotData };
  const local = snapshot.skills.find(s => s.name === 'local');
  const external = snapshot.skills.find(s => s.name === 'external');
  assert.ok(local && external);
  assert.equal(snapshot.homeDir, paths.homeDir);
  assert.deepEqual(snapshot.agentDetails.codex.disabledSharedSkills.map(s => s.name), ['local']);
  assert.ok(!local.attachments.some(a => a.agentId === 'codex'));
  await assert.rejects(saveManagedScope(paths, snapshot, external, { mode: 'global' }), /Only local/);
  assert.equal(await fs.readFile(path.join(outside, 'SKILL.md'), 'utf8'), '# External');
  assert.equal(await fs.realpath(externalMount), await fs.realpath(outside));

  const toggled = await app.request('/api/actions/toggle-skill-mount', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skillId: local.id, agentId: 'codex', enable: true, dryRun: false }),
  });
  assert.equal(toggled.status, 200);
  const { snapshot: enabled } = await toggled.json() as { snapshot: SnapshotData };
  assert.ok(enabled.skills.find(s => s.id === local.id)?.attachments.some(a => a.agentId === 'codex'));
  assert.equal(await fs.readFile(config, 'utf8'), `[[skills.config]]\npath = ${outsideRule}\nenabled = false\n`);

  await saveManagedScope(paths, enabled, local, { mode: 'selected', agentIds: ['claude-code'] });
  const direct = await runFullScan({
    homeDir: paths.homeDir,
    detectors: [claudeCodeDetector, codexDetector],
    skipEnv: true,
    persistCache: false,
  });
  const managed = direct.skills.find(s => s.name === 'local');
  assert.ok(managed);
  assert.deepEqual(managed.managedScope, { mode: 'selected', agentIds: ['claude-code'] });
  assert.equal(await fs.realpath(path.join(paths.claudeSkillsDir, 'local')), managed.canonicalPath);
});
