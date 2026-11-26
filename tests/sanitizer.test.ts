import assert from 'node:assert/strict';
import test from 'node:test';
import { parse as parseToml } from 'smol-toml';
import {
  extractSafeAntigravityPlugins,
  extractSafeCodexToml,
  extractSafeEnabledPlugins,
  extractSafeMcpServers,
  extractSafeYamlMcpServers,
  sanitizeUrl,
} from '../server/core/sanitizer.js';

test('sanitizeUrl strips credentials, query tokens, and fragments', () => {
  assert.equal(
    sanitizeUrl('https://user:supersecret@mcp.example.com/sse?api_key=sk-12345#frag'),
    'https://mcp.example.com/sse',
  );
  assert.equal(sanitizeUrl('not-a-url'), '[invalid-url]');
  assert.equal(sanitizeUrl(undefined), undefined);
});

test('extractSafeMcpServers drops env, headers, args, and tokens', () => {
  const raw = {
    pencil: {
      command: 'pencil-mcp.exe',
      args: ['--token', 'SECRET_ARG_TOKEN'],
      env: { API_KEY: 'sk-should-never-appear' },
      headers: { Authorization: 'Bearer SECRET_HEADER' },
    },
    remoteSrv: {
      url: 'https://mcp.dev/api?token=LEAK',
      disabled: true,
      apiKey: 'sk-also-secret',
    },
  };

  const out = extractSafeMcpServers(raw, '~/.gemini/config/mcp_config.json');
  const serialized = JSON.stringify(out);
  assert.ok(!serialized.includes('SECRET_ARG_TOKEN'));
  assert.ok(!serialized.includes('sk-should-never-appear'));
  assert.ok(!serialized.includes('SECRET_HEADER'));
  assert.ok(!serialized.includes('LEAK'));
  assert.ok(!serialized.includes('sk-also-secret'));

  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    name: 'pencil',
    transport: 'stdio',
    command: 'pencil-mcp.exe',
    enabled: true,
    sourceFile: '~/.gemini/config/mcp_config.json',
  });
  assert.deepEqual(out[1], {
    name: 'remoteSrv',
    transport: 'http',
    url: 'https://mcp.dev/api',
    enabled: false,
    sourceFile: '~/.gemini/config/mcp_config.json',
  });
});

test('extractSafeEnabledPlugins and extractSafeAntigravityPlugins ignore env/secrets', () => {
  const claudeSettings = {
    env: { ANTHROPIC_AUTH_TOKEN: 'sk-ant-top-secret' },
    enabledPlugins: { 'superpowers@claude-plugins-official': true, 'bad-value': 'ignored' },
  };
  const enabled = extractSafeEnabledPlugins(claudeSettings);
  assert.deepEqual(enabled, { 'superpowers@claude-plugins-official': true });
  assert.ok(!JSON.stringify(enabled).includes('sk-ant-top-secret'));

  const geminiCfg = {
    plugins: {
      'account-switcher': { enabled: true, token: 'secret-token' },
      swarm: { enabled: false },
    },
    userSettings: { apiKey: 'secret-key' },
  };
  const agPlugins = extractSafeAntigravityPlugins(geminiCfg);
  assert.deepEqual(agPlugins, {
    'account-switcher': { enabled: true },
    swarm: { enabled: false },
  });
  assert.ok(!JSON.stringify(agPlugins).includes('secret'));
});

test('extractSafeCodexToml parses dotted plugin names, strips mcp env, and reads [[skills.config]]', () => {
  const sampleToml = `
[mcp_servers.node_repl]
command = "node_repl.exe"

[mcp_servers.node_repl.env]
OPENAI_API_KEY = "sk-codex-secret"

[plugins."chrome@openai-bundled"]
enabled = false

[plugins."browser@openai-bundled"]
enabled = true

[[skills.config]]
path = 'C:\\Users\\Test\\.agents\\skills\\find-docs\\SKILL.md'
enabled = false

[[skills.config]]
name = "docx"
enabled = true
`;
  const parsed = parseToml(sampleToml);
  const safe = extractSafeCodexToml(parsed);
  assert.ok(!JSON.stringify(safe).includes('sk-codex-secret'));
  assert.deepEqual(safe.plugins, [
    { id: 'browser@openai-bundled', enabled: true },
    { id: 'chrome@openai-bundled', enabled: false },
  ]);
  assert.equal(safe.mcpServers.length, 1);
  assert.equal(safe.mcpServers[0].name, 'node_repl');
  assert.deepEqual(safe.disabledSkills, [
    { name: undefined, path: 'C:\\Users\\Test\\.agents\\skills\\find-docs\\SKILL.md' },
  ]);
});

test('extractSafeYamlMcpServers parses Hermes config.yaml and strips env/args/secrets', () => {
  const sampleYaml = `
mcp_servers:
  filesystem:
    command: npx
    args:
      - "-y"
      - "--token=SECRET_YAML_ARG"
    env:
      MY_API_KEY: "sk-yaml-secret"
    enabled: true
`;
  const servers = extractSafeYamlMcpServers(sampleYaml, '~/.hermes/config.yaml');
  assert.equal(servers.length, 1);
  assert.equal(servers[0].name, 'filesystem');
  assert.equal(servers[0].command, 'npx');
  const serialized = JSON.stringify(servers);
  assert.ok(!serialized.includes('SECRET_YAML_ARG'));
  assert.ok(!serialized.includes('sk-yaml-secret'));
});
