import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFullScan } from '../server/scanners/runFullScan.js';

async function writeSkill(dir: string, name: string, body: string) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Skill ${name}\n---\n\n${body}\n`,
    'utf8',
  );
}

test('junction resolution, Codex [[skills.config]] disablement, broken links, and duplicate diagnostics', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-env-hub-test-'));

  try {
    const sharedSkills = path.join(tmpHome, '.agents', 'skills');
    const agSkills = path.join(tmpHome, '.gemini', 'config', 'skills');
    const claudeSkills = path.join(tmpHome, '.claude', 'skills');
    const codexSkills = path.join(tmpHome, '.codex', 'skills');

    await fs.mkdir(sharedSkills, { recursive: true });
    await fs.mkdir(agSkills, { recursive: true });
    await fs.mkdir(claudeSkills, { recursive: true });
    await fs.mkdir(path.join(codexSkills, '.system'), { recursive: true });

    // 1. Shared skill "alpha" enabled in all 3 (Antigravity + Claude junction, Codex native)
    const alphaCanonical = path.join(sharedSkills, 'alpha');
    await writeSkill(alphaCanonical, 'alpha', 'Alpha body');
    await fs.symlink(alphaCanonical, path.join(agSkills, 'alpha'), 'junction');
    await fs.symlink(alphaCanonical, path.join(claudeSkills, 'alpha'), 'junction');

    // 2. Shared skill "no-codex" in ~/.agents/skills/, linked to Antigravity + Claude, disabled in Codex config.toml
    const noCodexCanonical = path.join(sharedSkills, 'no-codex');
    await writeSkill(noCodexCanonical, 'no-codex', 'Not for Codex');
    await fs.symlink(noCodexCanonical, path.join(agSkills, 'no-codex'), 'junction');
    await fs.symlink(noCodexCanonical, path.join(claudeSkills, 'no-codex'), 'junction');

    // 3. Cross-agent link: "cross-one" lives in Codex private dir, linked by Claude
    const crossCanonical = path.join(codexSkills, 'cross-one');
    await writeSkill(crossCanonical, 'cross-one', 'Cross body');
    await fs.symlink(crossCanonical, path.join(claudeSkills, 'cross-one'), 'junction');

    // 4. Duplicate divergent copies with same name "dup-skill"
    await writeSkill(path.join(claudeSkills, 'dup-skill'), 'dup-skill', 'Version A');
    await writeSkill(path.join(codexSkills, 'dup-skill'), 'dup-skill', 'Version B');

    // 5. Broken junction in Antigravity
    const ghostTarget = path.join(sharedSkills, 'ghost-deleted');
    await fs.mkdir(ghostTarget, { recursive: true });
    await fs.symlink(ghostTarget, path.join(agSkills, 'ghost-deleted'), 'junction');
    await fs.rm(ghostTarget, { recursive: true, force: true });

    // 6. Codex system skill
    await writeSkill(path.join(codexSkills, '.system', 'sys-tool'), 'sys-tool', 'Built-in');

    // A single-agent Skills CLI installation can be copied into that agent's skills directory.
    await writeSkill(path.join(claudeSkills, 'cli-copy'), 'cli-copy', 'From GitHub');

    // Write .skill-lock.json (with alpha=github, no-codex=local, orphan-lock=missing dir)
    await fs.writeFile(
      path.join(tmpHome, '.agents', '.skill-lock.json'),
      JSON.stringify({
        version: 3,
        skills: {
          alpha: { source: 'org/repo', sourceType: 'github', sourceUrl: 'https://github.com/org/repo.git', commit: 'abc123' },
          'no-codex': { source: 'C:\\Temp\\sparse', sourceType: 'local' },
          'orphan-lock': { source: 'org/orphan', sourceType: 'github' },
          'cli-copy': { source: 'org/repo', sourceType: 'github', sourceUrl: 'https://github.com/org/repo.git', commit: 'abcdef0' },
        },
      }),
      'utf8',
    );

    // Write Codex config.toml disabling "no-codex"
    const escapedPath = path.join(noCodexCanonical, 'SKILL.md').replace(/\\/g, '\\\\');
    await fs.writeFile(
      path.join(tmpHome, '.codex', 'config.toml'),
      `[[skills.config]]\npath = "${escapedPath}"\nenabled = false\n`,
      'utf8',
    );

    const snapshot = await runFullScan({
      homeDir: tmpHome,
      skipEnv: true,
      persistCache: false,
    });

    assert.equal(snapshot.agents.length, 3);

    const alpha = snapshot.skills.find((s) => s.name === 'alpha');
    assert.ok(alpha);
    assert.equal(alpha.scope, 'global');
    assert.equal(alpha.attachments.length, 3);
    assert.ok(alpha.attachments.some((a) => a.agentId === 'codex' && a.mode === 'native'));

    const noCodex = snapshot.skills.find((s) => s.name === 'no-codex');
    assert.ok(noCodex);
    assert.equal(noCodex.scope, 'partial');
    assert.ok(!noCodex.attachments.some((a) => a.agentId === 'codex'));
    assert.deepEqual(snapshot.agentDetails.codex.disabledSharedSkills.map((d) => d.name), ['no-codex']);

    assert.ok(snapshot.diagnostics.some((d) => d.code === 'BROKEN_LINK' && d.skillName === 'ghost-deleted'));
    assert.ok(snapshot.diagnostics.some((d) => d.code === 'DIVERGENT_COPY' && d.skillName === 'dup-skill'));
    assert.ok(snapshot.diagnostics.some((d) => d.code === 'CROSS_AGENT_LINK' && d.skillName === 'cross-one'));
    assert.ok(snapshot.diagnostics.some((d) => d.code === 'LOCK_ORPHAN' && d.skillName === 'orphan-lock'));
    assert.ok(!snapshot.diagnostics.some((d) => d.code === 'LOCK_ORPHAN' && d.skillName === 'cli-copy'));
    assert.equal(snapshot.skills.find((s) => s.name === 'cli-copy')?.lock?.commit, 'abcdef0');
    assert.equal(snapshot.agentDetails.codex.systemSkills.length, 1);
    assert.deepEqual(snapshot.localSourceSkills, ['no-codex']);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});
