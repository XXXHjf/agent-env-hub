import assert from 'node:assert/strict';
import test from 'node:test';
import type { EnvToolItem } from '../shared/types.js';
import { resolveToolCommand } from '../shared/toolCommand.js';
import { DEFAULT_TOOL_SPECS } from '../server/scanners/env/envScanner.js';
import { getToolGuidance } from '../server/scanners/env/toolGuidance.js';
import { selectToolLatest } from '../server/updaters/toolLatest.js';

const tool = (id: string, version?: string): EnvToolItem => ({
  id, version, name: id, command: id, category: 'runtime', installed: Boolean(version), probeMs: 0,
});

test('macOS upgrades follow the active Homebrew cellar on either architecture', () => {
  for (const [arch, prefix] of [['x64', '/usr/local'], ['arm64', '/opt/homebrew']]) {
    const host = { platform: 'darwin', arch, brewCellar: prefix + '/Cellar' };
    const item = { ...tool('postgresql', '17.4'), executablePath: host.brewCellar + '/postgresql@17/17.4/bin/psql' };
    assert.equal(getToolGuidance(item, host)?.command, 'brew upgrade postgresql@17');
    assert.equal(getToolGuidance({ ...item, executablePath: '/Applications/Postgres.app/Contents/Versions/17/bin/psql' }, host)?.command, undefined);
    assert.equal(getToolGuidance({ ...tool('git', '2.50'), executablePath: '/usr/bin/git' }, host)?.command, undefined);
  }
});

test('LTS tools report the newest LTS release across installed release lines', () => {
  for (const [id, local, track, patch, latestTrack, latestLts, mainline] of [
    ['node', '22.10.0', '22', '22.21.0', '26', '26.13.1', '27.0.0'],
    ['java', '1.8.0_422', '8', '8.0.452+9', '25', '25.0.5.1+2', '27.0.1.1+4'],
    ['mysql', '8.4.8', '8.4', '8.4.13', '9.7', '9.7.4', '26.10.0'],
  ]) {
    const index = { source: 'test', releases: [
      { version: patch, ltsTrack: track }, { version: mainline }, { version: latestLts, ltsTrack: latestTrack },
    ] };
    const result = selectToolLatest(tool(id, local), index);
    assert.equal(result.latestVersion, latestLts);
    assert.equal(result.ltsTrack, latestTrack);
    assert.equal(result.outdated, true);
    assert.equal(selectToolLatest(tool(id), index).latestVersion, latestLts);
    assert.equal(selectToolLatest(tool(id, mainline), index).latestVersion, latestLts);
    assert.equal(selectToolLatest(tool(id, mainline), index).outdated, false);
  }
});

test('Windows upgrades target the exact Node.js, Java and MySQL LTS packages', () => {
  for (const [id, local, executablePath, version, ltsTrack, installer] of [
    ['node', '24.11.0', 'C:/Program Files/nodejs/node.exe', '26.13.1', '26', '/v26.13.1/node-v26.13.1-x64.msi'],
    ['java', '21.0.11', 'C:/Program Files/Eclipse Adoptium/jdk-21/bin/java.exe', '25.0.5.1+2', '25',
      '/jdk-25.0.5.1+2/OpenJDK25U-jdk_x64_windows_hotspot_25.0.5.1_2.msi'],
    ['mysql', '8.4.8', 'C:/Program Files/MySQL/MySQL Server 8.4/bin/mysql.exe', '9.7.4', '9.7',
      '/MySQL-9.7/mysql-9.7.4-winx64.msi'],
  ]) {
    const item = { ...tool(id, local), executablePath };
    item.guidance = getToolGuidance(item, { platform: 'win32', arch: 'x64' });
    assert.ok(resolveToolCommand(item, { latestVersion: version, ltsTrack, outdated: true })?.includes(installer));
    assert.equal(resolveToolCommand(item, { latestVersion: version, outdated: true }), undefined);
  }
  const { parseVersion } = DEFAULT_TOOL_SPECS.find(({ id }) => id === 'java')!;
  assert.equal(parseVersion?.('openjdk version "25.0.5.1"\nOpenJDK Runtime Environment Temurin (build 25.0.5.1+2-LTS)'), '25.0.5.1+2');
});

test('LTS comparison requires an LTS release while other tools can use the latest stable release', () => {
  const index = { source: 'test', releases: [{ version: '27.0.0' }] };
  assert.equal(selectToolLatest(tool('node', '26.13.0'), index).latestVersion, undefined);
  assert.equal(selectToolLatest(tool('postgresql', '18.0'), index).latestVersion, '27.0.0');
});

test('the MySQL CLI probe reads the reported patch and service guidance uses the detected name', () => {
  const { parseVersion } = DEFAULT_TOOL_SPECS.find(({ id }) => id === 'mysql')!;
  const version = parseVersion?.('C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysql.exe  Ver 8.4.8 for Win64');
  assert.equal(version, '8.4.8');
  const guidance = getToolGuidance({
    ...tool('mysql', version), category: 'database',
    service: { name: 'MySQL84', displayName: '', status: 'Running' },
  }, { platform: 'win32', arch: 'x64' });
  assert.equal(guidance?.restartCommand, "Restart-Service -Name 'MySQL84'");
  assert.match(guidance?.downloadUrl ?? '', /\/8\.4\.html$/);
});
