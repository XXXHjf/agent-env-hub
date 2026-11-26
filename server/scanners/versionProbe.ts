import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function probeVersion(executablePath: string, args: string[]) {
  const options = { timeout: 3000, windowsHide: true };
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(executablePath)) {
    return execFileAsync(executablePath, args, options);
  }

  // Keep the batch path and arguments out of the command text, including paths with spaces.
  const values = [executablePath, ...args];
  if (values.some((value) => /["\r\n\0]/.test(value))) {
    throw new Error('Unsupported characters in Windows batch probe arguments');
  }
  const env = { ...process.env };
  const tokens = values.map((value, index) => {
    const name = `AGENT_ENV_HUB_PROBE_${index}`;
    env[name] = value;
    return `"%${name}%"`;
  });
  return execFileAsync('cmd.exe', ['/d', '/v:off', '/s', '/c', `"${tokens.join(' ')}"`], {
    ...options,
    env,
    windowsVerbatimArguments: true,
  });
}
