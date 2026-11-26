import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runFullScan } from '../server/scanners/runFullScan.js';

test('local scan detects the host runtime with a fresh user home', async (t) => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-scan-'));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const snapshot = await runFullScan({ homeDir, persistCache: false });

  assert.equal(snapshot.schemaVersion, 1);
  assert.ok(Array.isArray(snapshot.agents));
  assert.ok(snapshot.envTools.length >= 10, 'Expected default dev tools probed');

  const nodeTool = snapshot.envTools.find((t) => t.id === 'node');
  assert.ok(nodeTool?.installed, 'Node.js should be detected as installed');
  assert.ok(nodeTool?.version, 'Node.js version should be parsed');

  // Strict security assertion: common secret key patterns must never appear in serialized snapshot
  const json = JSON.stringify(snapshot);
  assert.ok(!json.includes('primaryApiKey'));
  assert.ok(!json.includes('oauthAccount'));
  assert.ok(!json.includes('ANTHROPIC_AUTH_TOKEN'));
  assert.ok(!json.includes('OPENAI_API_KEY'));
});
