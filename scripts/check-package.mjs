// Exercise the actual tarball from outside the checkout, with an empty user profile.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const { name, version } = JSON.parse(await readFile('package.json', 'utf8'));
const root = await mkdtemp(join(tmpdir(), 'hub-package-'));
const home = join(root, 'home');
const npm = (args, cwd = root) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
  cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
});

async function checkDemo(cli) {
  const server = spawn(process.execPath, [cli, '--demo', '--no-open'], {
    cwd: root,
    env: { ...process.env, HOME: home, USERPROFILE: home, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const closed = once(server, 'close');
  const timer = setTimeout(() => server.kill(), 30000);
  try {
    const lines = createInterface({ input: server.stdout });
    let base;
    for await (const line of lines) {
      base = line.match(/listening on (http:\/\/127\.0\.0\.1:\d+) \(demo mode\)/)?.[1];
      if (base) break;
    }
    assert.ok(base, 'Packaged demo failed to start on loopback');
    async function get(path, type) {
      const url = new URL(path, base);
      assert.equal(url.origin, base);
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      assert.equal(res.status, 200, path);
      assert.ok(res.headers.get('content-type')?.startsWith(type), path);
      return res;
    }
    const health = await (await get('/api/health', 'application/json')).json();
    assert.ok(health.ok && health.demoMode && health.hasSnapshot);
    const { snapshot } = await (await get('/api/snapshot', 'application/json')).json();
    assert.ok(snapshot.demoMode && snapshot.skills.length && snapshot.agents.length);
    const html = await (await get('/', 'text/html')).text();
    for (const [ext, type] of [['js', 'application/javascript'], ['css', 'text/css']]) {
      const url = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
        .map(match => match[1]).find(path => path.endsWith('.' + ext));
      assert.ok(url, 'Missing ' + ext + ' entry');
      assert.ok((await (await get(url, type)).text()).length > 0);
    }
  } finally {
    clearTimeout(timer);
    server.kill();
    await closed;
  }
}

try {
  // CI already built dist. For release verification, accept the exact archive to be published.
  const archive = process.argv[2] ? resolve(process.argv[2]) : join(root, JSON.parse(
    npm(['pack', '--json', '--ignore-scripts', '--pack-destination', root], process.cwd())
  )[0].filename);
  await mkdir(home);
  await writeFile(join(root, 'package.json'), '{"private":true}');
  npm(['install', '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', '--prefer-offline', archive]);
  const installed = join(root, 'node_modules', name);
  const pkg = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  assert.equal(pkg.version, version);
  assert.equal(npm(['exec', '--offline', '--', name, '--version']).trim(), version);
  await checkDemo(join(installed, pkg.bin[name]));
  console.log(name + '@' + version + ' passed installed CLI, demo API and web asset checks.');
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
