import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ProxyAgent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import type { AppSettings } from '../../shared/types.js';

const execFileAsync = promisify(execFile);

function normalizeProxyUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed) || /^socks/i.test(trimmed)) {
    return trimmed;
  }
  return `http://${trimmed}`;
}

function parseWindowsProxyServer(rawServer: string): string | undefined {
  const trimmed = rawServer.trim();
  if (!trimmed) return undefined;
  if (!trimmed.includes('=')) {
    return normalizeProxyUrl(trimmed);
  }
  // Format like "http=127.0.0.1:7890;https=127.0.0.1:7890"
  const pairs = trimmed.split(';').map((s) => s.trim());
  const httpsEntry = pairs.find((p) => p.toLowerCase().startsWith('https='));
  const httpEntry = pairs.find((p) => p.toLowerCase().startsWith('http='));
  const chosen = httpsEntry ?? httpEntry ?? pairs[0];
  if (!chosen) return undefined;
  const idx = chosen.indexOf('=');
  const hostPort = idx >= 0 ? chosen.slice(idx + 1) : chosen;
  return normalizeProxyUrl(hostPort);
}

async function readWindowsRegistryProxy(): Promise<string | undefined> {
  if (process.platform !== 'win32') return undefined;
  const regKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
  try {
    const { stdout: enableOut } = await execFileAsync(
      'reg.exe',
      ['query', regKey, '/v', 'ProxyEnable'],
      { timeout: 1500, windowsHide: true },
    );
    const enableMatch = enableOut.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i);
    if (!enableMatch || parseInt(enableMatch[1], 16) === 0) {
      return undefined;
    }

    const { stdout: serverOut } = await execFileAsync(
      'reg.exe',
      ['query', regKey, '/v', 'ProxyServer'],
      { timeout: 1500, windowsHide: true },
    );
    const serverMatch = serverOut.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
    if (!serverMatch) return undefined;
    return parseWindowsProxyServer(serverMatch[1]);
  } catch {
    return undefined;
  }
}

export async function resolveEffectiveProxy(settings: AppSettings): Promise<string | undefined> {
  if (settings.proxyMode === 'direct') {
    return undefined;
  }
  if (settings.proxyMode === 'custom') {
    return normalizeProxyUrl(settings.customProxyUrl);
  }

  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy;
  if (envProxy) {
    return normalizeProxyUrl(envProxy);
  }

  return readWindowsRegistryProxy();
}

export function buildProxyEnv(proxyUrl: string | undefined, proxyMode: AppSettings['proxyMode']): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (proxyMode === 'direct') {
    delete env.HTTP_PROXY;
    delete env.HTTPS_PROXY;
    delete env.http_proxy;
    delete env.https_proxy;
    delete env.ALL_PROXY;
    delete env.all_proxy;
    return env;
  }
  if (proxyUrl) {
    env.HTTP_PROXY = proxyUrl;
    env.HTTPS_PROXY = proxyUrl;
    env.http_proxy = proxyUrl;
    env.https_proxy = proxyUrl;
  }
  return env;
}

const agentCache = new Map<string, ProxyAgent>();

function getProxyAgent(proxyUrl: string): ProxyAgent {
  let agent = agentCache.get(proxyUrl);
  if (!agent) {
    agent = new ProxyAgent(proxyUrl);
    agentCache.set(proxyUrl, agent);
  }
  return agent;
}

export async function proxiedFetch(
  url: string,
  proxyUrl: string | undefined,
  options: { timeoutMs?: number; headers?: Record<string, string> } = {},
) {
  const init: UndiciRequestInit = {
    signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    headers: {
      'user-agent': 'agent-env-hub/0.3.0',
      ...options.headers,
    },
  };
  if (proxyUrl) {
    init.dispatcher = getProxyAgent(proxyUrl);
  }
  return undiciFetch(url, init);
}
