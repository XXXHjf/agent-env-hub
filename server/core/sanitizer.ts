import { load as parseYaml } from 'js-yaml';
import type { McpServerItem } from '../../shared/types.js';

/**
 * Strip query parameters, fragments, and embedded credentials (user:pass@) from URLs
 * so tokens in MCP endpoint URLs are never exposed or cached.
 */
export function sanitizeUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed = new URL(raw.trim());
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return '[invalid-url]';
  }
}

/**
 * Extract only safe command executable names or paths, never CLI arguments
 * (which can sometimes embed --api-key or bearer tokens).
 */
export function sanitizeCommand(raw: unknown): string | undefined {
  if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === 'string') {
    const first = raw[0].trim();
    return first ? first : undefined;
  }
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Allowlist extractor for MCP server maps from JSON or TOML configs.
 * Deliberately ignores `env`, `headers`, `args`, `token`, `apiKey`, `auth`, etc.
 */
export function extractSafeMcpServers(
  rawServers: unknown,
  sourceFile: string,
): McpServerItem[] {
  if (!rawServers || typeof rawServers !== 'object' || Array.isArray(rawServers)) {
    return [];
  }

  const results: McpServerItem[] = [];
  for (const [name, value] of Object.entries(rawServers as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      results.push({
        name,
        transport: 'unknown',
        enabled: true,
        sourceFile,
      });
      continue;
    }

    const entry = value as Record<string, unknown>;
    const command = sanitizeCommand(entry.command ?? entry.cmd);
    const url = sanitizeUrl(entry.url ?? entry.serverUrl ?? entry.endpoint ?? entry.uri);
    const transport: McpServerItem['transport'] = url
      ? 'http'
      : command
        ? 'stdio'
        : 'unknown';

    let enabled = true;
    if (typeof entry.disabled === 'boolean') {
      enabled = !entry.disabled;
    } else if (typeof entry.enabled === 'boolean') {
      enabled = entry.enabled;
    }

    results.push({
      name,
      transport,
      ...(command ? { command } : {}),
      ...(url ? { url } : {}),
      enabled,
      sourceFile,
    });
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Extract only boolean enabled map from Claude settings.json.
 * Ignores `env`, `permissions`, `apiKeyHelper`, etc.
 */
export function extractSafeEnabledPlugins(rawSettings: unknown): Record<string, boolean> {
  if (!rawSettings || typeof rawSettings !== 'object') return {};
  const enabled = (rawSettings as Record<string, unknown>).enabledPlugins;
  if (!enabled || typeof enabled !== 'object' || Array.isArray(enabled)) return {};

  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(enabled as Record<string, unknown>)) {
    if (typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Extract only safe Antigravity plugin enabled statuses from config.json.
 */
export function extractSafeAntigravityPlugins(
  rawConfig: unknown,
): Record<string, { enabled: boolean }> {
  if (!rawConfig || typeof rawConfig !== 'object') return {};
  const plugins = (rawConfig as Record<string, unknown>).plugins;
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return {};

  const out: Record<string, { enabled: boolean }> = {};
  for (const [name, val] of Object.entries(plugins as Record<string, unknown>)) {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const enabled = (val as Record<string, unknown>).enabled;
      out[name] = { enabled: typeof enabled === 'boolean' ? enabled : true };
    } else if (typeof val === 'boolean') {
      out[name] = { enabled: val };
    }
  }
  return out;
}

/**
 * Extract only safe Codex plugin enabled statuses and [[skills.config]] entries from parsed TOML.
 */
export function extractSafeCodexToml(rawToml: unknown): {
  plugins: Array<{ id: string; enabled: boolean }>;
  mcpServers: McpServerItem[];
  disabledSkills: Array<{ name?: string; path?: string }>;
} {
  if (!rawToml || typeof rawToml !== 'object') {
    return { plugins: [], mcpServers: [], disabledSkills: [] };
  }
  const doc = rawToml as Record<string, unknown>;

  const plugins: Array<{ id: string; enabled: boolean }> = [];
  if (doc.plugins && typeof doc.plugins === 'object' && !Array.isArray(doc.plugins)) {
    for (const [id, val] of Object.entries(doc.plugins as Record<string, unknown>)) {
      const enabled =
        val && typeof val === 'object' && typeof (val as Record<string, unknown>).enabled === 'boolean'
          ? ((val as Record<string, unknown>).enabled as boolean)
          : true;
      plugins.push({ id, enabled });
    }
  }
  plugins.sort((a, b) => a.id.localeCompare(b.id));

  const mcpServers = extractSafeMcpServers(doc.mcp_servers, '~/.codex/config.toml');

  const disabledSkills: Array<{ name?: string; path?: string }> = [];
  if (doc.skills && typeof doc.skills === 'object' && !Array.isArray(doc.skills)) {
    const configList = (doc.skills as Record<string, unknown>).config;
    if (Array.isArray(configList)) {
      for (const item of configList) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as Record<string, unknown>;
        if (entry.enabled === false) {
          const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : undefined;
          const skillPath = typeof entry.path === 'string' && entry.path.trim() ? entry.path.trim() : undefined;
          if (name || skillPath) {
            disabledSkills.push({ name, path: skillPath });
          }
        }
      }
    }
  }

  return { plugins, mcpServers, disabledSkills };
}

/**
 * Extract safe MCP server definitions from YAML config files (e.g. Hermes config.yaml, Goose config.yaml).
 */
export function extractSafeYamlMcpServers(
  rawYamlText: string,
  sourceFile: string,
): McpServerItem[] {
  try {
    const parsed = parseYaml(rawYamlText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const doc = parsed as Record<string, unknown>;
    const rawMap = doc.mcp_servers ?? doc.mcpServers ?? doc.mcp ?? doc.extensions;
    return extractSafeMcpServers(rawMap, sourceFile);
  } catch {
    return [];
  }
}
