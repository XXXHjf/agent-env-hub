#!/usr/bin/env node
import { serve } from '@hono/node-server';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, DEFAULT_PORT } from './index.js';
import { runFullScan } from './scanners/runFullScan.js';

const HOST = '127.0.0.1';

interface CliArgs {
  port: number;
  open: boolean;
  demo: boolean;
  sync: boolean;
  help: boolean;
  version: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    port: DEFAULT_PORT,
    open: true,
    demo: false,
    sync: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--demo') {
      args.demo = true;
    } else if (token === '--sync' || token === 'sync') {
      args.sync = true;
    } else if (token === '--no-open') {
      args.open = false;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--version' || token === '-v') {
      args.version = true;
    } else if (token === '--port' || token === '-p') {
      const next = Number(argv[i + 1]);
      if (!Number.isNaN(next) && next > 0 && next < 65536) {
        args.port = next;
        i++;
      }
    } else if (token.startsWith('--port=')) {
      const next = Number(token.slice('--port='.length));
      if (!Number.isNaN(next) && next > 0 && next < 65536) {
        args.port = next;
      }
    }
  }
  return args;
}

function readPackageVersion(): string {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(dir, '..', '..', 'package.json'),
      path.resolve(dir, '..', 'package.json'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: string };
        if (pkg.version) return pkg.version;
      }
    }
  } catch {
    // ignore
  }
  return '0.3.1';
}

function openBrowser(url: string): void {
  try {
    if (process.platform === 'win32') {
      execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true }, () => {});
    } else if (process.platform === 'darwin') {
      execFile('open', [url], () => {});
    } else {
      execFile('xdg-open', [url], () => {});
    }
  } catch {
    // Ignore browser launch error; URL is printed to stdout
  }
}

function listenWithFallback(
  fetchHandler: ReturnType<typeof createApp>['fetch'],
  startPort: number,
  attemptsLeft = 10,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = serve(
      { fetch: fetchHandler, hostname: HOST, port: startPort },
      (info) => {
        resolve(info.port);
      },
    );
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
        resolve(listenWithFallback(fetchHandler, startPort + 1, attemptsLeft - 1));
      } else {
        reject(err);
      }
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = readPackageVersion();

  if (args.version) {
    console.log(version);
    return;
  }

  if (args.help) {
    console.log(`AgentEnv Hub v${version}

Usage:
  agent-env-hub [options]

Options:
  -p, --port <port>   Port to bind on 127.0.0.1 (default: ${DEFAULT_PORT})
  --demo              Run with built-in demo dataset (no local scanning)
  --sync              Reconcile managed skill links & manifests once and exit
  --no-open           Do not open the browser automatically
  -v, --version       Print version
  -h, --help          Show help`);
    return;
  }

  if (args.demo && args.sync) {
    console.error('[agent-env-hub] --demo and --sync cannot be used together.');
    process.exitCode = 1;
    return;
  }

  if (args.sync) {
    const snapshot = await runFullScan({ skipEnv: true });
    const managedCount = snapshot.skills.filter((s) => s.managedScope).length;
    console.log(
      `[agent-env-hub] Synced ${managedCount} managed skill(s) across ${snapshot.agents.length} agent(s) (${snapshot.diagnostics.length} diagnostic(s)).`,
    );
    for (const diag of snapshot.diagnostics) {
      console.log(`  [${diag.severity}] ${diag.code} (${diag.skillName}): ${diag.message}`);
    }
    return;
  }

  const app = createApp({ demoMode: args.demo });
  const boundPort = await listenWithFallback(app.fetch, args.port);
  const url = `http://${HOST}:${boundPort}`;
  console.log(
    `[agent-env-hub] v${version} listening on ${url}${args.demo ? ' (demo mode)' : ''}`,
  );
  console.log('[agent-env-hub] Press Ctrl+C to stop.');

  if (args.open) {
    openBrowser(url);
  }
}

main().catch((err) => {
  console.error('[agent-env-hub] Failed to start:', err);
  process.exit(1);
});
