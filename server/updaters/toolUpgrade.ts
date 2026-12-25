import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function readWindowsPath() {
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Environment]::GetEnvironmentVariable('Path', 'Machine'); [Environment]::GetEnvironmentVariable('Path', 'User')"],
  { windowsHide: true, timeout: 4000 });
  return stdout.trim().split(/[;\r\n]+/).filter(Boolean);
}

// Only called with guidance generated from a fresh local scan and server-checked versions.
export async function runToolUpgrade(command: string) {
  const options = { windowsHide: true, timeout: 15 * 60_000, maxBuffer: 8 * 1024 * 1024 };
  if (process.platform === 'win32') {
    let script = command.replace(/^npm /, 'npm.cmd ').replace(/^corepack /, 'corepack.cmd ');
    const msi = script.startsWith('Start-Process msiexec.exe');
    const oldPath = msi ? await readWindowsPath().catch(() => undefined) : undefined;
    if (msi) {
      script = '$installer = ' + script.replace('-Wait', '-Wait -PassThru')
        + '; if ($installer.ExitCode -eq 3010) { exit 0 }; exit $installer.ExitCode';
    } else {
      if (script.startsWith('winget ')) script += ' --disable-interactivity';
      script += '; exit $LASTEXITCODE';
    }
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " + script],
    { ...options, timeout: msi ? 0 : options.timeout });
    const newPath = oldPath && await readWindowsPath().catch(() => undefined);
    if (newPath && oldPath.join(';') !== newPath.join(';')) {
      const windowsPaths = new Set(oldPath.map((dir) => dir.toLowerCase()));
      const sessionPaths = (process.env.Path ?? '').split(';').filter((dir) => dir && !windowsPaths.has(dir.toLowerCase()));
      process.env.Path = [...sessionPaths, ...newPath].join(';');
    }
    return;
  }
  const [exe, ...args] = command.split(' ');
  if (exe === 'nvm') {
    await run('bash', ['-c', '. "${NVM_DIR:-$HOME/.nvm}/nvm.sh" && nvm "$@"', 'nvm', ...args], options);
  } else if (exe === 'sudo') {
    const flags: Record<string, string> = { apt: '-y', dnf: '-y', pacman: '--noconfirm', zypper: '--non-interactive' };
    if (flags[args[0]]) args.splice(1, 0, flags[args[0]]);
    await run(exe, ['-n', ...args], options);
  } else {
    await run(exe, args, options);
  }
}
