import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { getHomePaths } from '../server/core/paths.js';
import { createApp } from '../server/index.js';

const execFileAsync = promisify(execFile);

test('demoMode serves synthetic snapshot, remote check, export, and settings cleanly', async () => {
  const originalCwd = process.cwd();
  try {
    // Simulate invoking CLI from an unrelated directory (e.g. via npx from os.tmpdir())
    process.chdir(os.tmpdir());
    const app = createApp({ demoMode: true });

    const snapRes = await app.request('/api/snapshot');
    assert.equal(snapRes.status, 200);
    const snapJson = (await snapRes.json()) as {
      fromCache: boolean;
      snapshot: { demoMode: boolean; agents: Array<{ id: string }>; skills: unknown[] };
    };
    assert.equal(snapJson.snapshot.demoMode, true);
    assert.ok(snapJson.snapshot.agents.length >= 4);
    assert.ok(snapJson.snapshot.skills.length >= 6);

    const updateRes = await app.request('/api/updates/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(updateRes.status, 200);
    const updateJson = (await updateRes.json()) as {
      skills: Record<string, { status: string }>;
      toolLatest: Record<string, { latestVersion: string }>;
    };
    assert.ok(Object.keys(updateJson.skills).length > 0);
    assert.ok(Object.keys(updateJson.toolLatest).length > 0);

    const exportRes = await app.request('/api/export?format=markdown&lang=en');
    assert.equal(exportRes.status, 200);
    const exportText = await exportRes.text();
    assert.ok(exportText.includes('# AgentEnv Hub'));

    // Cross-origin mutating requests must be blocked
    const csrfRes = await app.request('/api/scan', {
      method: 'POST',
      headers: { origin: 'https://evil.example.com' },
    });
    assert.equal(csrfRes.status, 403);

    // Built SPA index.html serves cleanly even when process.cwd() != project root
    const htmlRes = await app.request('/');
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('<div id="root"></div>'));
  } finally {
    process.chdir(originalCwd);
  }
});

test('tool upgrade uses the LTS version shown by the remote check', async () => {
  const app = createApp({ demoMode: true });
  const post = (url: string, body: object) => app.request(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const remote = await (await post('/api/updates/check', {})).json();
  for (const id of ['mysql', 'java', 'node']) {
    const targetVersion = remote.toolLatest[id].latestVersion;
    const stale = await post('/api/actions/tool-upgrade', { id, targetVersion: '1.0.0' });
    assert.equal(stale.status, 409);
    const res = await post('/api/actions/tool-upgrade', { id, targetVersion });
    assert.equal(res.status, 200);
    const result = await res.json();
    assert.equal(result.targetVersion, targetVersion);
    assert.equal(result.targetReached, true);
    assert.equal(result.snapshot.envTools.find((tool: { id: string }) => tool.id === id)?.version, targetVersion);
  }
  const refreshed = await (await post('/api/updates/check', {})).json();
  assert.equal(refreshed.toolLatest.mysql.outdated, false);
});

test('install streaming and reveal routes accept known references in demo mode', async () => {
  const app = createApp({ demoMode: true });
  const post = (url: string, body: object) => app.request(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const install = await post('/api/actions/skills-install/stream', {
    mode: 'github', repository: 'upstash/context7', agentIds: ['claude-code'],
  });
  assert.match(install.headers.get('content-type') ?? '', /application\/x-ndjson/);
  const log = (await install.text()).trim().split('\n').map((line) => JSON.parse(line));
  assert.match(log[0].line, /upstash\/context7/);
  assert.equal(log.at(-1).code, 0);
  const invalidInstall = await post('/api/actions/skills-install/stream', {
    mode: 'sparse', repository: 'https://example.com/acme/fixture', subPath: 'skills/example', agentIds: [],
  });
  assert.equal(invalidInstall.status, 400);

  const reveal = '/api/actions/reveal-path';
  assert.equal((await post(reveal, { kind: 'skill', id: 'demo-find-docs' })).status, 200);
  assert.equal((await post(reveal, { kind: 'agent', id: 'codex' })).status, 200);
  assert.equal((await post(reveal, { kind: 'backup', id: '../../other' })).status, 404);
  assert.equal((await post(reveal, { path: 'C:/Windows' })).status, 400);
});

test('demo mode cannot trigger a real sync', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-demo-sync-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await assert.rejects(
    execFileAsync(process.execPath, ['--import', 'tsx', 'server/cli.ts', '--demo', '--sync'], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      windowsHide: true,
      timeout: 20000,
    }),
    /--demo and --sync cannot be used together/,
  );
  await assert.rejects(fs.stat(getHomePaths(home).hubDataDir), { code: 'ENOENT' });
});

test('CLI --sync reconciles managed skill links and Antigravity skills.json in one shot', async (t) => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-cli-sync-'));
  t.after(() => fs.rm(tmpHome, { recursive: true, force: true }));
  const paths = getHomePaths(tmpHome);
  const managedSkillDir = path.join(paths.managedSkillsDir, 'sync-demo');
  await fs.mkdir(managedSkillDir, { recursive: true });
  await fs.writeFile(path.join(managedSkillDir, 'SKILL.md'), '---\nname: sync-demo\ndescription: demo\n---\n', 'utf8');
  await fs.writeFile(paths.managedScopesFile, JSON.stringify({ 'sync-demo': { mode: 'global' } }), 'utf8');
  await fs.mkdir(paths.antigravitySkillsDir, { recursive: true });
  await fs.mkdir(paths.claudeSkillsDir, { recursive: true });

  const { stdout } = await execFileAsync(
    process.execPath,
    ['--import', 'tsx', 'server/cli.ts', '--sync'],
    {
      cwd: process.cwd(),
      env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome },
      windowsHide: true,
    },
  );

  // The executable probe may discover an agent already installed on the host.
  // The test only creates two filesystem-backed agents, so verify the stable
  // minimum and keep the assertion independent of the caller's PATH.
  const syncMatch = stdout.match(/Synced 1 managed skill\(s\) across (\d+) agent\(s\) \(0 diagnostic\(s\)\)/);
  assert.ok(syncMatch);
  assert.ok(Number(syncMatch[1]) >= 2);
  const canonicalReal = await fs.realpath(managedSkillDir);
  assert.equal(await fs.realpath(path.join(paths.claudeSkillsDir, 'sync-demo')), canonicalReal);
  assert.equal(await fs.realpath(path.join(paths.antigravitySkillsDir, 'sync-demo')), canonicalReal);
  const manifest = JSON.parse(await fs.readFile(paths.antigravitySkillsManifestPath, 'utf8')) as {
    entries?: Array<{ include_only?: string[] }>;
  };
  assert.deepEqual(manifest.entries?.[0]?.include_only, ['sync-demo']);
});
