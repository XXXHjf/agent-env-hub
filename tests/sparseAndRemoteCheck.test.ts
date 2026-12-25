import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { SnapshotData } from '../shared/types.js';
import { listBackups } from '../server/core/backup.js';
import { getHomePaths } from '../server/core/paths.js';
import { readSparseSources, writeSettings, writeSparseSources } from '../server/core/settings.js';
import { clearRepoSyncCache } from '../server/updaters/gitRepoCache.js';
import { runRemoteCheck } from '../server/updaters/remoteCheck.js';
import { applySparseUpdate, generateSparseDiff, markSparseSynced } from '../server/updaters/skillActions.js';
import { installSkill, parseInstallRequest } from '../server/updaters/skillInstall.js';

const execFileAsync = promisify(execFile);

async function git(args: string[], cwd?: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    windowsHide: true,
  });
  return stdout.trim();
}

async function setupUpstreamMonorepo(baseDir: string): Promise<{
  bareDir: string;
  workDir: string;
  repoUrl: string;
}> {
  const bareDir = path.join(baseDir, 'upstream-bare.git');
  const workDir = path.join(baseDir, 'upstream-work');

  await fs.mkdir(bareDir, { recursive: true });
  await git(['init', '--bare', '--initial-branch=main', bareDir]);
  await git(['-C', bareDir, 'config', 'uploadpack.allowFilter', 'true']);
  await git(['-C', bareDir, 'config', 'uploadpack.allowAnySHA1InWant', 'true']);

  const repoUrl = pathToFileURL(bareDir).href;
  await git(['clone', repoUrl, workDir]);
  await git(['-C', workDir, 'config', 'user.name', 'Test User']);
  await git(['-C', workDir, 'config', 'user.email', 'test@example.com']);
  await git(['-C', workDir, 'config', 'core.autocrlf', 'false']);

  return { bareDir, workDir, repoUrl };
}

async function writeRepoFile(root: string, rel: string, content: string | Buffer): Promise<void> {
  const full = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
}

async function commitAndPush(workDir: string, message: string): Promise<string> {
  await git(['-C', workDir, 'add', '-A']);
  await git(['-C', workDir, 'commit', '-m', message]);
  await git(['-C', workDir, 'push', 'origin', 'main']);
  return git(['-C', workDir, 'rev-parse', 'HEAD']);
}

function buildTestSnapshot(homeDir: string, skillNames: string[]): SnapshotData {
  const paths = getHomePaths(homeDir);
  return {
    schemaVersion: 1,
    scannedAt: new Date().toISOString(),
    scanDurationMs: 10,
    hostname: 'test-host',
    homeDir: paths.homeDir,
    agents: [],
    agentDetails: {},
    diagnostics: [],
    envTools: [],
    localSourceSkills: skillNames,
    skills: skillNames.map((name) => ({
      id: `id-${name}`,
      name,
      displayName: name,
      description: `Skill ${name}`,
      canonicalPath: path.join(paths.sharedSkillsDir, name),
      inSharedPool: true,
      scope: 'global',
      attachments: [],
      lock: {
        source: '/tmp/sparse-install',
        sourceType: 'local',
      },
      contentHash: 'hash',
      hasSkillMd: true,
      fileCount: 1,
      diagnostics: [],
    })),
  };
}

test('sparse remote check, monorepo tree tracking, CRLF handling, diff, and apply update', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-env-hub-sparse-test-'));
  const tmpHome = path.join(tmpRoot, 'home');
  const paths = getHomePaths(tmpHome);
  clearRepoSyncCache();

  try {
    await writeSettings({ proxyMode: 'direct' }, paths.settingsFile);
    const { workDir, repoUrl } = await setupUpstreamMonorepo(tmpRoot);

    // Seed upstream repo with two skills + a binary asset + root README
    await writeRepoFile(workDir, 'README.md', '# Monorepo\n');
    await writeRepoFile(workDir, 'skills/skill-match/SKILL.md', '# Skill Match\nLine 2\n');
    await writeRepoFile(workDir, 'skills/skill-match/sub/helper.txt', 'alpha\nbeta\n');
    await writeRepoFile(workDir, 'skills/skill-match/icon.bin', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    await writeRepoFile(workDir, 'skills/skill-outdated/SKILL.md', '# Skill Outdated\nv2\n');
    await writeRepoFile(workDir, 'skills/skill-direct/SKILL.md', '# Skill Direct\nSame content\n');
    const initialCommit = await commitAndPush(workDir, 'initial commit');

    // Local skill-match matches upstream (using Windows CRLF line endings for text files)
    const matchDir = path.join(paths.sharedSkillsDir, 'skill-match');
    await writeRepoFile(matchDir, 'SKILL.md', '# Skill Match\r\nLine 2\r\n');
    await writeRepoFile(matchDir, 'sub/helper.txt', 'alpha\r\nbeta\r\n');
    await writeRepoFile(matchDir, 'icon.bin', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

    // Local skill-outdated differs from upstream
    const outdatedDir = path.join(paths.sharedSkillsDir, 'skill-outdated');
    await writeRepoFile(outdatedDir, 'SKILL.md', '# Skill Outdated\nv1\r\n');

    // Local skill-direct matches upstream, tested via direct generateSparseDiff call
    const directDir = path.join(paths.sharedSkillsDir, 'skill-direct');
    await writeRepoFile(directDir, 'SKILL.md', '# Skill Direct\r\nSame content\r\n');

    await writeSparseSources(
      {
        'skill-match': { repoUrl, branch: 'main', subPath: 'skills/skill-match' },
        'skill-outdated': { repoUrl, branch: 'main', subPath: 'skills/skill-outdated' },
        'skill-direct': { repoUrl, branch: 'main', subPath: 'skills/skill-direct' },
      },
      paths.sparseSourcesFile,
    );

    const snapshot = buildTestSnapshot(tmpHome, ['skill-match', 'skill-outdated']);

    // 1. Initial runRemoteCheck with missing trackedCommit
    const check1 = await runRemoteCheck(snapshot, { homeDir: tmpHome });
    assert.equal(check1.skills['id-skill-match']?.status, 'up-to-date');
    assert.equal(check1.skills['id-skill-outdated']?.status, 'update-available');

    const sourcesAfterCheck1 = await readSparseSources(paths.sparseSourcesFile);
    assert.equal(sourcesAfterCheck1['skill-match']?.trackedCommit, initialCommit);
    assert.ok(sourcesAfterCheck1['skill-match']?.trackedTreeSha);
    assert.equal(sourcesAfterCheck1['skill-outdated']?.trackedCommit, undefined);

    // 2. Unrelated commit in monorepo should NOT cause false-positive on skill-match
    await writeRepoFile(workDir, 'README.md', '# Monorepo\nUnrelated update\n');
    const unrelatedCommit = await commitAndPush(workDir, 'update root readme');

    const check2 = await runRemoteCheck(snapshot, { homeDir: tmpHome });
    assert.equal(check2.skills['id-skill-match']?.status, 'up-to-date');
    assert.equal(check2.skills['id-skill-outdated']?.status, 'update-available');

    const sourcesAfterCheck2 = await readSparseSources(paths.sparseSourcesFile);
    assert.equal(sourcesAfterCheck2['skill-match']?.trackedCommit, unrelatedCommit);
    assert.equal(
      sourcesAfterCheck2['skill-match']?.trackedTreeSha,
      sourcesAfterCheck1['skill-match']?.trackedTreeSha,
    );

    // 3. Upstream change touching skill-match (modify text, add new file, remove subdir file, update binary)
    await writeRepoFile(workDir, 'skills/skill-match/SKILL.md', '# Skill Match\nLine 2\nLine 3\n');
    await writeRepoFile(workDir, 'skills/skill-match/added.md', 'new doc\n');
    await fs.rm(path.join(workDir, 'skills/skill-match/sub/helper.txt'));
    await writeRepoFile(workDir, 'skills/skill-match/icon.bin', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x02]));
    const skillChangeCommit = await commitAndPush(workDir, 'update skill-match');

    const check3 = await runRemoteCheck(snapshot, { homeDir: tmpHome });
    assert.equal(check3.skills['id-skill-match']?.status, 'update-available');

    const diffRes = await generateSparseDiff(
      'skill-match',
      matchDir,
      sourcesAfterCheck2['skill-match']!,
      process.env,
      tmpHome,
    );
    assert.equal(diffRes.remoteCommit, skillChangeCommit);
    assert.deepEqual(diffRes.changedFiles, [
      { path: 'SKILL.md', status: 'modified' },
      { path: 'added.md', status: 'added' },
      { path: 'icon.bin', status: 'modified' },
      { path: 'sub/helper.txt', status: 'removed' },
    ]);
    // Clean unified diff without CRLF noise on Line 2
    assert.ok(diffRes.unifiedDiff.includes('+Line 3'));
    assert.ok(!diffRes.unifiedDiff.includes('-Line 2'));
    assert.ok(diffRes.unifiedDiff.includes('Binary files local/icon.bin and upstream/icon.bin differ'));

    const applyRes = await applySparseUpdate(
      'skill-match',
      matchDir,
      sourcesAfterCheck2['skill-match']!,
      process.env,
      tmpHome,
    );
    assert.equal(applyRes.commit, skillChangeCommit);

    // Verify backup created, files updated in place, removed file & empty subdir pruned
    const backups = await listBackups(paths.backupsDir);
    assert.ok(backups.some((b) => b.label === 'sparse-skill-match'));
    assert.equal(await fs.readFile(path.join(matchDir, 'added.md'), 'utf8'), 'new doc\n');
    assert.deepEqual(
      await fs.readFile(path.join(matchDir, 'icon.bin')),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x02]),
    );
    const removedSubExists = await fs
      .stat(path.join(matchDir, 'sub'))
      .then(() => true)
      .catch(() => false);
    assert.equal(removedSubExists, false);

    const sourcesAfterApply = await readSparseSources(paths.sparseSourcesFile);
    assert.equal(sourcesAfterApply['skill-match']?.trackedCommit, skillChangeCommit);
    assert.ok(sourcesAfterApply['skill-match']?.trackedTreeSha);

    const check4 = await runRemoteCheck(snapshot, { homeDir: tmpHome });
    assert.equal(check4.skills['id-skill-match']?.status, 'up-to-date');

    // 4. The preview leaves tracking unchanged until the matching commit is confirmed.
    const sourcesBeforeDirect = await readSparseSources(paths.sparseSourcesFile);
    assert.equal(sourcesBeforeDirect['skill-direct']?.trackedCommit, undefined);

    const directDiff = await generateSparseDiff(
      'skill-direct',
      directDir,
      sourcesBeforeDirect['skill-direct']!,
      process.env,
      tmpHome,
    );
    assert.deepEqual(directDiff.changedFiles, []);
    assert.equal(directDiff.remoteCommit, skillChangeCommit);
    assert.equal((await readSparseSources(paths.sparseSourcesFile))['skill-direct']?.trackedCommit, undefined);

    const mapping = sourcesBeforeDirect['skill-direct']!;
    await assert.rejects(markSparseSynced('skill-direct', directDir, mapping, initialCommit, process.env, tmpHome));
    await writeRepoFile(directDir, 'SKILL.md', '# Skill Direct\nLocal edit\n');
    await assert.rejects(markSparseSynced('skill-direct', directDir, mapping, directDiff.remoteCommit, process.env, tmpHome));
    await writeRepoFile(directDir, 'SKILL.md', '# Skill Direct\r\nSame content\r\n');
    await markSparseSynced('skill-direct', directDir, mapping, directDiff.remoteCommit, process.env, tmpHome);

    const sourcesAfterDirect = await readSparseSources(paths.sparseSourcesFile);
    assert.equal(sourcesAfterDirect['skill-direct']?.trackedCommit, skillChangeCommit);
    assert.ok(sourcesAfterDirect['skill-direct']?.trackedTreeSha);
  } finally {
    clearRepoSyncCache();
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});

test('sparse install copies the selected tree, mounts it, tracks its commit, and leaves collisions intact', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-env-hub-install-test-'));
  const home = path.join(root, 'home');
  const paths = getHomePaths(home);
  try {
    const { workDir, repoUrl } = await setupUpstreamMonorepo(root);
    await writeRepoFile(workDir, 'docs/README.md', 'outside skill\n');
    await writeRepoFile(workDir, 'skills/example/SKILL.md', '---\nname: example\n---\nExample');
    await writeRepoFile(workDir, 'skills/example/bin/icon.bin', Buffer.from([1, 0, 2]));
    await writeRepoFile(workDir, 'skills/blocked/SKILL.md', 'Blocked mount');
    const commit = await commitAndPush(workDir, 'install fixtures');
    const env = {
      ...process.env,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${repoUrl}.insteadOf`,
      GIT_CONFIG_VALUE_0: 'https://github.com/acme/fixture.git',
    };
    const snapshot = buildTestSnapshot(home, []);
    snapshot.agentDetails['claude-code'] = {
      id: 'claude-code', name: 'Claude Code', tier: 'tier1', configDir: paths.claudeDir, skillsDir: paths.claudeSkillsDir,
      supportsSkillMountToggle: true, supportsPluginToggle: false, skills: [], systemSkills: [],
      disabledSharedSkills: [], plugins: [], pluginCacheEntries: [], mcpServers: [], configFilesRead: [],
    };
    const request = { mode: 'sparse', repository: 'acme/fixture', subPath: 'skills/example', agentIds: ['claude-code'] };
    const log: string[] = [];
    const result = await installSkill(parseInstallRequest(request, snapshot), snapshot, env, (line) => log.push(line));
    const installed = path.join(paths.managedSkillsDir, 'example');
    assert.equal(result, 0);
    assert.ok(log.some((line) => line.includes(commit.slice(0, 8))));
    assert.deepEqual((await fs.readdir(installed)).sort(), ['SKILL.md', 'bin']);
    assert.deepEqual(await fs.readFile(path.join(installed, 'bin', 'icon.bin')), Buffer.from([1, 0, 2]));
    assert.equal(await fs.realpath(path.join(paths.claudeSkillsDir, 'example')), await fs.realpath(installed));
    assert.equal((await readSparseSources(paths.sparseSourcesFile)).example.trackedCommit, commit);

    const existing = path.join(paths.claudeSkillsDir, 'blocked');
    await writeRepoFile(existing, 'SKILL.md', 'keep me');
    await assert.rejects(installSkill(
      parseInstallRequest({ ...request, subPath: 'skills/blocked' }, snapshot), snapshot, env, () => {},
    ));
    await assert.rejects(fs.stat(path.join(paths.managedSkillsDir, 'blocked')), { code: 'ENOENT' });
    assert.equal((await readSparseSources(paths.sparseSourcesFile)).blocked, undefined);
    assert.equal(await fs.readFile(path.join(existing, 'SKILL.md'), 'utf8'), 'keep me');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
