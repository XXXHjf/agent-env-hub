import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFullScan } from '../server/scanners/runFullScan.js';

async function writeSkill(dir: string, name: string) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Skill ${name}\n---\n\n# ${name}\n`,
    'utf8',
  );
}

test('detects tier-1 and tier-2 agents (Cursor, Windsurf, Hermes, WorkBuddy, CodeBuddy, OpenCode, Cline, Kiro, Trae, Goose) and avoids false-positive gemini-cli', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-env-hub-detectors-'));

  try {
    // Antigravity exists + empty ~/.gemini/settings.json stub -> MUST NOT trigger gemini-cli!
    await fs.mkdir(path.join(tmpHome, '.gemini', 'config', 'skills'), { recursive: true });
    await fs.writeFile(
      path.join(tmpHome, '.gemini', 'settings.json'),
      JSON.stringify({ mcpServers: {} }),
      'utf8',
    );

    // Cursor (Tier 1)
    await writeSkill(path.join(tmpHome, '.cursor', 'skills', 'cursor-skill'), 'cursor-skill');
    await fs.writeFile(
      path.join(tmpHome, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app/sse?token=SECRET' } } }),
      'utf8',
    );

    // Windsurf (Tier 1)
    await writeSkill(path.join(tmpHome, '.codeium', 'windsurf', 'skills', 'ws-skill'), 'ws-skill');

    // OpenCode (Tier 1) - uses `mcp` root map with array command
    await writeSkill(path.join(tmpHome, '.config', 'opencode', 'skills', 'oc-skill'), 'oc-skill');
    await fs.writeFile(
      path.join(tmpHome, '.config', 'opencode', 'opencode.json'),
      JSON.stringify({ mcp: { remoteTool: { type: 'remote', url: 'https://mcp.example.com' } } }),
      'utf8',
    );

    // Hermes Agent (Tier 2) - uses YAML config.yaml
    await writeSkill(path.join(tmpHome, '.hermes', 'skills', 'hermes-skill'), 'hermes-skill');
    await fs.writeFile(
      path.join(tmpHome, '.hermes', 'config.yaml'),
      `mcp_servers:\n  fs:\n    command: npx\n    args: ["-y", "server"]\n    env:\n      HERMES_SECRET: "top-secret"\n    enabled: true\n`,
      'utf8',
    );

    // WorkBuddy & CodeBuddy (Tier 2)
    await writeSkill(path.join(tmpHome, '.workbuddy', 'skills', 'wb-skill'), 'wb-skill');
    await writeSkill(path.join(tmpHome, '.codebuddy', 'skills', 'cb-skill'), 'cb-skill');

    // Kiro, Trae, Cline, Goose (Tier 2)
    await fs.mkdir(path.join(tmpHome, '.kiro', 'settings'), { recursive: true });
    await fs.writeFile(
      path.join(tmpHome, '.kiro', 'settings', 'mcp.json'),
      JSON.stringify({ mcpServers: { pencil: { command: 'pencil-mcp' } } }),
      'utf8',
    );
    await writeSkill(path.join(tmpHome, '.trae', 'skills', 'trae-skill'), 'trae-skill');
    await writeSkill(path.join(tmpHome, '.cline', 'skills', 'cline-skill'), 'cline-skill');
    await fs.mkdir(path.join(tmpHome, '.config', 'goose'), { recursive: true });
    await fs.writeFile(
      path.join(tmpHome, '.config', 'goose', 'config.yaml'),
      `extensions:\n  github:\n    cmd: npx\n    enabled: true\n`,
      'utf8',
    );

    const snapshot = await runFullScan({
      homeDir: tmpHome,
      skipEnv: true,
      persistCache: false,
    });

    const ids = new Set(snapshot.agents.map((a) => a.id));
    assert.ok(ids.has('antigravity'));
    assert.ok(!ids.has('gemini-cli'), 'Antigravity + empty ~/.gemini/settings.json must not trigger gemini-cli');
    assert.ok(ids.has('cursor'));
    assert.ok(ids.has('windsurf'));
    assert.ok(ids.has('opencode'));
    assert.ok(ids.has('hermes'));
    assert.ok(ids.has('workbuddy'));
    assert.ok(ids.has('codebuddy'));
    assert.ok(ids.has('kiro'));
    assert.ok(ids.has('trae'));
    assert.ok(ids.has('cline'));
    assert.ok(ids.has('goose'));

    // Verify Hermes YAML MCP parsed and secret stripped
    assert.equal(snapshot.agentDetails.hermes.mcpServers.length, 1);
    assert.equal(snapshot.agentDetails.hermes.mcpServers[0].name, 'fs');
    assert.ok(!JSON.stringify(snapshot).includes('HERMES_SECRET'));
    assert.ok(!JSON.stringify(snapshot).includes('top-secret'));
    assert.ok(!JSON.stringify(snapshot).includes('token=SECRET'));
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('antigravityDetector discovers skills.json manifest entries and deduplicates against skills/', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-env-hub-ag-manifest-'));

  try {
    const agConfigDir = path.join(tmpHome, '.gemini', 'config');
    const agSkillsDir = path.join(agConfigDir, 'skills');
    const externalDir = path.join(tmpHome, 'external-skills');
    await fs.mkdir(agSkillsDir, { recursive: true });
    await writeSkill(path.join(externalDir, 'linked-skill'), 'linked-skill');
    await writeSkill(path.join(externalDir, 'manifest-only'), 'manifest-only');
    await writeSkill(path.join(externalDir, 'excluded-skill'), 'excluded-skill');
    await writeSkill(path.join(externalDir, 'unlisted-skill'), 'unlisted-skill');

    await fs.symlink(
      path.join(externalDir, 'linked-skill'),
      path.join(agSkillsDir, 'linked-skill'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    await fs.writeFile(
      path.join(agConfigDir, 'skills.json'),
      JSON.stringify({
        exclude: ['excluded-skill'],
        entries: [{ path: externalDir, include_only: ['linked-skill', 'manifest-only', 'excluded-skill'] }],
      }),
      'utf8',
    );

    const snapshot = await runFullScan({
      homeDir: tmpHome,
      skipEnv: true,
      persistCache: false,
    });

    const agDetail = snapshot.agentDetails.antigravity;
    assert.ok(agDetail);
    assert.ok(agDetail.configFilesRead.some((f) => path.basename(f) === 'skills.json'));
    const byName = new Map(agDetail.skills.map((s) => [s.name, s]));
    assert.equal(byName.get('linked-skill')?.mode, process.platform === 'win32' ? 'junction' : 'symlink');
    assert.equal(byName.get('manifest-only')?.mode, 'manifest');
    assert.equal(byName.has('excluded-skill'), false);
    assert.equal(byName.has('unlisted-skill'), false);
    assert.equal(agDetail.skills.filter((s) => s.name === 'linked-skill').length, 1);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});
