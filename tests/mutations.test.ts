import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { saveManagedScope } from '../server/updaters/managedSkills.js';
import { listBackups } from '../server/core/backup.js';
import { getHomePaths } from '../server/core/paths.js';
import { runFullScan } from '../server/scanners/runFullScan.js';
import {
  fixBrokenLink,

  generateExportReport,
  togglePlugin,
  toggleSkillAttachment,
} from '../server/updaters/mutations.js';

async function writeSkill(dir: string, name: string) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Skill ${name}\n---\n\n# ${name}\n`,
    'utf8',
  );
}

test('mutations: migrate cross-agent skill, fixBrokenLink, toggleSkillAttachment, togglePlugin, and redacted export', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-env-hub-mut-'));
  const paths = getHomePaths(tmpHome);

  try {
    await fs.mkdir(paths.sharedSkillsDir, { recursive: true });
    await fs.mkdir(paths.antigravitySkillsDir, { recursive: true });
    await fs.mkdir(paths.claudeSkillsDir, { recursive: true });
    await fs.mkdir(paths.codexSkillsDir, { recursive: true });

    // 1. Shared skill "demo-skill" in ~/.agents/skills/
    const demoDir = path.join(paths.sharedSkillsDir, 'demo-skill');
    await writeSkill(demoDir, 'demo-skill');

    // 2. Cross-agent skill in Codex linked by Claude
    const crossDir = path.join(paths.codexSkillsDir, 'cross-skill');
    await writeSkill(crossDir, 'cross-skill');
    await fs.symlink(
      crossDir,
      path.join(paths.claudeSkillsDir, 'cross-skill'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    // 3. Broken symlink in Antigravity
    const ghostDir = path.join(paths.sharedSkillsDir, 'ghost');
    await fs.mkdir(ghostDir, { recursive: true });
    const brokenPath = path.join(paths.antigravitySkillsDir, 'ghost');
    await fs.symlink(ghostDir, brokenPath, process.platform === 'win32' ? 'junction' : 'dir');
    await fs.rm(ghostDir, { recursive: true, force: true });

    // 4. Config files with comments (Codex TOML) and plugins
    const codexTomlPath = path.join(paths.codexDir, 'config.toml');
    await fs.writeFile(
      codexTomlPath,
      `# Top comment preserved\n[plugins."browser@openai-bundled"]\nenabled = true\n`,
      'utf8',
    );
    await fs.writeFile(
      path.join(paths.claudeDir, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'superpowers@official': true } }, null, 2),
      'utf8',
    );
    await fs.writeFile(
      path.join(paths.antigravityConfigDir, 'config.json'),
      JSON.stringify({ plugins: { swarm: { enabled: true } } }, null, 2),
      'utf8',
    );

    let snapshot = await runFullScan({ homeDir: tmpHome, skipEnv: true, persistCache: false });

    // A) Fix cross-agent link -> migrates to ~/.agent-env-hub/skills/cross-skill & re-links Claude
    const crossSkill = snapshot.skills.find((s) => s.name === 'cross-skill');
    assert.ok(crossSkill);
    await saveManagedScope(paths, snapshot, crossSkill, { mode: 'selected', agentIds: ['codex', 'claude-code'] });
    const migratedExists = await fs
      .stat(path.join(paths.managedSkillsDir, 'cross-skill', 'SKILL.md'))
      .then(() => true)
      .catch(() => false);
    assert.ok(migratedExists);
    const claudeTarget = await fs.realpath(path.join(paths.claudeSkillsDir, 'cross-skill'));
    assert.equal(
      claudeTarget.toLowerCase(),
      (await fs.realpath(path.join(paths.managedSkillsDir, 'cross-skill'))).toLowerCase(),
    );

    // B) Fix broken link
    await fixBrokenLink(brokenPath, snapshot, false, tmpHome);
    const brokenStillThere = await fs.lstat(brokenPath).then(() => true).catch(() => false);
    assert.equal(brokenStillThere, false);

    // C) Toggle skill mount on Claude (junction) and Codex ([[skills.config]] preserving comment!)
    snapshot = await runFullScan({ homeDir: tmpHome, skipEnv: true, persistCache: false });
    const demoSkill = snapshot.skills.find((s) => s.name === 'demo-skill');
    assert.ok(demoSkill);
    await toggleSkillAttachment(demoSkill, 'claude-code', true, snapshot, false, tmpHome);
    const claudeDemoStat = await fs.lstat(path.join(paths.claudeSkillsDir, 'demo-skill'));
    assert.ok(claudeDemoStat.isSymbolicLink());

    await toggleSkillAttachment(demoSkill, 'codex', false, snapshot, false, tmpHome);
    const tomlAfterDisable = await fs.readFile(codexTomlPath, 'utf8');
    assert.ok(tomlAfterDisable.includes('# Top comment preserved'));
    assert.ok(tomlAfterDisable.includes('[[skills.config]]'));
    assert.ok(tomlAfterDisable.includes('enabled = false'));

    // Re-enable in Codex
    await toggleSkillAttachment(demoSkill, 'codex', true, snapshot, false, tmpHome);
    const tomlAfterReenable = await fs.readFile(codexTomlPath, 'utf8');
    assert.ok(!tomlAfterReenable.includes('[[skills.config]]'));

    // D) Toggle plugin across Codex TOML, Claude JSON, Antigravity JSON
    await togglePlugin('codex', 'browser@openai-bundled', false, snapshot, false, tmpHome);
    const tomlAfterPlugin = await fs.readFile(codexTomlPath, 'utf8');
    assert.ok(tomlAfterPlugin.includes('# Top comment preserved'));
    assert.ok(tomlAfterPlugin.includes('enabled = false'));

    await togglePlugin('claude-code', 'superpowers@official', false, snapshot, false, tmpHome);
    const claudeAfter = JSON.parse(await fs.readFile(path.join(paths.claudeDir, 'settings.json'), 'utf8'));
    assert.equal(claudeAfter.enabledPlugins['superpowers@official'], false);

    await togglePlugin('antigravity', 'swarm', false, snapshot, false, tmpHome);
    const agAfter = JSON.parse(await fs.readFile(path.join(paths.antigravityConfigDir, 'config.json'), 'utf8'));
    assert.equal(agAfter.plugins.swarm.enabled, false);

    // Verify backups were created
    const backups = await listBackups(paths.backupsDir);
    assert.ok(backups.length >= 4);

    // E) Export redacts tmpHome to ~
    const mdReport = generateExportReport(snapshot, 'markdown', 'en');
    assert.ok(!mdReport.includes(tmpHome));
    assert.ok(mdReport.includes('~'));
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});
