import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import type {
  AgentId,
  AgentTier,
  McpServerItem,
  PluginCacheEntry,
  PluginItem,
} from '../../../shared/types.js';
import { resolveHomeAlias, type HomePaths } from '../../core/paths.js';
import {
  extractSafeAntigravityPlugins,
  extractSafeCodexToml,
  extractSafeEnabledPlugins,
  extractSafeMcpServers,
  extractSafeYamlMcpServers,
} from '../../core/sanitizer.js';
import { scanSkillsDirectory, type ScannedSkillDirEntry } from '../skills/junctionResolver.js';
import { readAntigravityManifestSkills } from '../../updaters/antigravityManifest.js';
import { probeVersion } from '../versionProbe.js';

const execFileAsync = promisify(execFile);

export interface DetectedAgentRaw {
  id: AgentId;
  name: string;
  tier: AgentTier;
  installed: boolean;
  configDir: string;
  skillsDir: string;
  skillsDirExists: boolean;
  executablePath?: string;
  supportsSkillMountToggle: boolean;
  supportsPluginToggle: boolean;
  skillEntries: ScannedSkillDirEntry[];
  disabledSharedSkills: Array<{ name?: string; path?: string }>;
  plugins: PluginItem[];
  pluginCacheEntries: PluginCacheEntry[];
  mcpServers: McpServerItem[];
  configFilesRead: string[];
  nativelyReadsSharedPool: boolean;
}

export interface AgentDetector {
  id: AgentId;
  name: string;
  tier: AgentTier;
  detect(paths: HomePaths): Promise<DetectedAgentRaw>;
}

async function dirExists(p: string): Promise<boolean> {
  try {
    const stat = await fs.stat(p);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function readTextSafe(p: string): Promise<string | null> {
  try {
    return await fs.readFile(p, 'utf8');
  } catch {
    return null;
  }
}

async function readJsonSafe(p: string): Promise<unknown | null> {
  const raw = await readTextSafe(p);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function findExecutable(commands: string | string[]): Promise<string | undefined> {
  const list = Array.isArray(commands) ? commands : [commands];
  const bin = process.platform === 'win32' ? 'where.exe' : 'which';
  for (const cmd of list) {
    if (!cmd) continue;
    try {
      const { stdout } = await execFileAsync(bin, [cmd], { timeout: 1200, windowsHide: true });
      const candidates = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (candidates.length > 0) {
        const preferred = candidates.find((c) => /\.(exe|cmd|bat|ps1)$/i.test(c));
        return preferred ?? candidates[0];
      }
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

export const antigravityDetector: AgentDetector = {
  id: 'antigravity',
  name: 'Antigravity',
  tier: 'tier1',
  async detect(paths: HomePaths): Promise<DetectedAgentRaw> {
    const executablePath = await findExecutable('agy');
    const installed = Boolean(executablePath) || await dirExists(paths.antigravityConfigDir);
    const skillsDirExists = installed && (await dirExists(paths.antigravitySkillsDir));
    const configFilesRead: string[] = [];
    const plugins: PluginItem[] = [];
    let mcpServers: McpServerItem[] = [];
    let skillEntries: ScannedSkillDirEntry[] = [];

    if (installed) {
      skillEntries = await scanSkillsDirectory(paths.antigravitySkillsDir);
      const manifest = await readAntigravityManifestSkills(paths);
      if (manifest.exists) {
        configFilesRead.push(paths.antigravitySkillsManifestPath);
        const seenKeys = new Set(skillEntries.map((entry) => entry.canonicalKey));
        for (const entry of manifest.entries) {
          if (!seenKeys.has(entry.canonicalKey)) {
            seenKeys.add(entry.canonicalKey);
            skillEntries.push(entry);
          }
        }
        skillEntries.sort((a, b) => a.folderName.localeCompare(b.folderName));
      }

      const configJsonPath = path.join(paths.antigravityConfigDir, 'config.json');
      const configJson = await readJsonSafe(configJsonPath);
      const pluginMap = new Map<string, PluginItem>();
      if (configJson) {
        configFilesRead.push(configJsonPath);
        const safePlugins = extractSafeAntigravityPlugins(configJson);
        for (const [name, meta] of Object.entries(safePlugins)) {
          pluginMap.set(name, {
            id: name,
            name,
            enabled: meta.enabled,
            source: 'config.json',
          });
        }
      }

      const pluginsDir = path.join(paths.antigravityConfigDir, 'plugins');
      try {
        const pluginDirs = await fs.readdir(pluginsDir, { withFileTypes: true });
        for (const d of pluginDirs) {
          if (!d.isDirectory() || d.name.startsWith('.')) continue;
          const existing = pluginMap.get(d.name);
          const installPath = path.join(pluginsDir, d.name);
          if (existing) {
            existing.installPath = installPath;
            existing.source = 'installed';
          } else {
            pluginMap.set(d.name, {
              id: d.name,
              name: d.name,
              enabled: true,
              installPath,
              source: 'plugins/',
            });
          }
        }
      } catch {
        // Ignore missing plugins dir
      }
      plugins.push(...Array.from(pluginMap.values()).sort((a, b) => a.name.localeCompare(b.name)));

      const mcpConfigPath = path.join(paths.antigravityConfigDir, 'mcp_config.json');
      const mcpJson = await readJsonSafe(mcpConfigPath);
      if (mcpJson && typeof mcpJson === 'object') {
        configFilesRead.push(mcpConfigPath);
        mcpServers = extractSafeMcpServers(
          (mcpJson as Record<string, unknown>).mcpServers,
          '~/.gemini/config/mcp_config.json',
        );
      }
    }

    return {
      id: 'antigravity',
      name: 'Antigravity',
      tier: 'tier1',
      installed,
      configDir: paths.antigravityConfigDir,
      skillsDir: paths.antigravitySkillsDir,
      skillsDirExists,
      executablePath,
      supportsSkillMountToggle: true,
      supportsPluginToggle: true,
      skillEntries,
      disabledSharedSkills: [],
      plugins,
      pluginCacheEntries: [],
      mcpServers,
      configFilesRead,
      nativelyReadsSharedPool: false,
    };
  },
};

export const claudeCodeDetector: AgentDetector = {
  id: 'claude-code',
  name: 'Claude Code',
  tier: 'tier1',
  async detect(paths: HomePaths): Promise<DetectedAgentRaw> {
    const executablePath = await findExecutable('claude');
    const installed = Boolean(executablePath) || await dirExists(paths.claudeDir);
    const skillsDirExists = installed && (await dirExists(paths.claudeSkillsDir));
    const configFilesRead: string[] = [];
    const plugins: PluginItem[] = [];
    let mcpServers: McpServerItem[] = [];
    let skillEntries: ScannedSkillDirEntry[] = [];

    if (installed) {
      skillEntries = await scanSkillsDirectory(paths.claudeSkillsDir);

      const settingsPath = path.join(paths.claudeDir, 'settings.json');
      const settingsJson = await readJsonSafe(settingsPath);
      const enabledMap = settingsJson ? extractSafeEnabledPlugins(settingsJson) : {};
      if (settingsJson) configFilesRead.push(settingsPath);

      const installedPluginsPath = path.join(paths.claudeDir, 'plugins', 'installed_plugins.json');
      const installedJson = await readJsonSafe(installedPluginsPath);
      const pluginMap = new Map<string, PluginItem>();

      if (installedJson && typeof installedJson === 'object') {
        configFilesRead.push(installedPluginsPath);
        const rawPlugins = (installedJson as Record<string, unknown>).plugins;
        if (rawPlugins && typeof rawPlugins === 'object' && !Array.isArray(rawPlugins)) {
          for (const [id, entries] of Object.entries(rawPlugins as Record<string, unknown>)) {
            const first = Array.isArray(entries) && entries.length > 0 ? entries[0] : entries;
            const rec = first && typeof first === 'object' ? (first as Record<string, unknown>) : {};
            const [shortName, source] = id.includes('@') ? id.split('@', 2) : [id, undefined];
            pluginMap.set(id, {
              id,
              name: shortName,
              source,
              enabled: id in enabledMap ? enabledMap[id] : true,
              version: typeof rec.version === 'string' ? rec.version : undefined,
              installPath: typeof rec.installPath === 'string' ? rec.installPath : undefined,
              installedAt: typeof rec.installedAt === 'string' ? rec.installedAt : undefined,
              lastUpdated: typeof rec.lastUpdated === 'string' ? rec.lastUpdated : undefined,
              gitCommitSha: typeof rec.gitCommitSha === 'string' ? rec.gitCommitSha : undefined,
            });
          }
        }
      }

      for (const [id, enabled] of Object.entries(enabledMap)) {
        if (!pluginMap.has(id)) {
          const [shortName, source] = id.includes('@') ? id.split('@', 2) : [id, undefined];
          pluginMap.set(id, { id, name: shortName, source, enabled });
        }
      }
      plugins.push(...Array.from(pluginMap.values()).sort((a, b) => a.name.localeCompare(b.name)));

      const claudeJson = await readJsonSafe(paths.claudeJsonPath);
      if (claudeJson && typeof claudeJson === 'object') {
        configFilesRead.push(paths.claudeJsonPath);
        // Allowlist: ONLY read mcpServers, never oauthAccount / primaryApiKey / customApiKeyResponses
        mcpServers = extractSafeMcpServers(
          (claudeJson as Record<string, unknown>).mcpServers,
          '~/.claude.json',
        );
      }
    }

    return {
      id: 'claude-code',
      name: 'Claude Code',
      tier: 'tier1',
      installed,
      configDir: paths.claudeDir,
      skillsDir: paths.claudeSkillsDir,
      skillsDirExists,
      executablePath,
      supportsSkillMountToggle: true,
      supportsPluginToggle: true,
      skillEntries,
      disabledSharedSkills: [],
      plugins,
      pluginCacheEntries: [],
      mcpServers,
      configFilesRead,
      nativelyReadsSharedPool: false,
    };
  },
};

async function scanCodexPluginCache(cacheDir: string): Promise<PluginCacheEntry[]> {
  const entries: PluginCacheEntry[] = [];
  let marketplaces;
  try {
    marketplaces = await fs.readdir(cacheDir, { withFileTypes: true });
  } catch {
    return entries;
  }

  for (const mp of marketplaces) {
    if (!mp.isDirectory() || mp.name.startsWith('.')) continue;
    const mpDir = path.join(cacheDir, mp.name);
    let plugins;
    try {
      plugins = await fs.readdir(mpDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const pl of plugins) {
      if (!pl.isDirectory() || pl.name.startsWith('.')) continue;
      const plDir = path.join(mpDir, pl.name);
      const versions: string[] = [];
      try {
        const verDirs = await fs.readdir(plDir, { withFileTypes: true });
        for (const v of verDirs) {
          if (v.isDirectory() && !v.name.startsWith('.')) {
            versions.push(v.name);
          }
        }
      } catch {
        // ignore
      }
      entries.push({
        marketplace: mp.name,
        name: pl.name,
        versions: versions.sort(),
      });
    }
  }

  return entries.sort((a, b) => `${a.marketplace}/${a.name}`.localeCompare(`${b.marketplace}/${b.name}`));
}

export const codexDetector: AgentDetector = {
  id: 'codex',
  name: 'Codex',
  tier: 'tier1',
  async detect(paths: HomePaths): Promise<DetectedAgentRaw> {
    const executablePath = await findExecutable('codex');
    const installed = Boolean(executablePath) || await dirExists(paths.codexDir);
    const skillsDirExists = installed && (await dirExists(paths.codexSkillsDir));
    const configFilesRead: string[] = [];
    const plugins: PluginItem[] = [];
    let mcpServers: McpServerItem[] = [];
    let skillEntries: ScannedSkillDirEntry[] = [];
    let disabledSharedSkills: Array<{ name?: string; path?: string }> = [];
    let pluginCacheEntries: PluginCacheEntry[] = [];

    if (installed) {
      skillEntries = await scanSkillsDirectory(paths.codexSkillsDir, { includeSystemSubdir: true });
      pluginCacheEntries = await scanCodexPluginCache(path.join(paths.codexDir, 'plugins', 'cache'));

      const cacheLookup = new Map<string, string[]>();
      for (const entry of pluginCacheEntries) {
        cacheLookup.set(`${entry.name}@${entry.marketplace}`, entry.versions);
      }

      const configTomlPath = path.join(paths.codexDir, 'config.toml');
      const rawToml = await readTextSafe(configTomlPath);
      if (rawToml !== null) {
        try {
          const parsed = parseToml(rawToml);
          configFilesRead.push(configTomlPath);
          const safe = extractSafeCodexToml(parsed);
          mcpServers = safe.mcpServers;
          disabledSharedSkills = safe.disabledSkills.map(rule =>
            rule.path ? { ...rule, path: resolveHomeAlias(rule.path, paths) } : rule,
          );
          for (const p of safe.plugins) {
            const [shortName, source] = p.id.includes('@') ? p.id.split('@', 2) : [p.id, undefined];
            plugins.push({
              id: p.id,
              name: shortName,
              source,
              enabled: p.enabled,
              cachedVersions: cacheLookup.get(p.id),
            });
          }
        } catch {
          // Unparseable config.toml
        }
      }
    }

    return {
      id: 'codex',
      name: 'Codex',
      tier: 'tier1',
      installed,
      configDir: paths.codexDir,
      skillsDir: paths.codexSkillsDir,
      skillsDirExists,
      executablePath,
      supportsSkillMountToggle: true,
      supportsPluginToggle: true,
      skillEntries,
      disabledSharedSkills,
      plugins,
      pluginCacheEntries,
      mcpServers,
      configFilesRead,
      nativelyReadsSharedPool: true,
    };
  },
};

interface StandardAgentSpec {
  id: AgentId;
  name: string;
  tier: AgentTier;
  resolveConfigDirs: (paths: HomePaths) => string[];
  skillsSubdir?: string;
  mcpFiles?: Array<{ relPath: string; format: 'json' | 'yaml'; label: string }>;
  cliCommands?: string[];
  nativelyReadsSharedPool?: boolean;
}

function createStandardAgentDetector(spec: StandardAgentSpec): AgentDetector {
  return {
    id: spec.id,
    name: spec.name,
    tier: spec.tier,
    async detect(paths: HomePaths): Promise<DetectedAgentRaw> {
      const candidates = spec.resolveConfigDirs(paths);
      let chosenConfigDir = candidates[0];
      let configDirExists = false;
      for (const candidate of candidates) {
        if (await dirExists(candidate)) {
          chosenConfigDir = candidate;
          configDirExists = true;
          break;
        }
      }

      const skillsSubdir = spec.skillsSubdir ?? 'skills';
      const skillsDir = path.join(chosenConfigDir, skillsSubdir);
      const skillsDirExists = configDirExists && (await dirExists(skillsDir));
      const skillEntries = skillsDirExists ? await scanSkillsDirectory(skillsDir) : [];

      const mcpServers: McpServerItem[] = [];
      const seenMcpNames = new Set<string>();
      const configFilesRead: string[] = [];

      if (configDirExists && spec.mcpFiles) {
        for (const mf of spec.mcpFiles) {
          const fullPath = path.join(chosenConfigDir, mf.relPath);
          if (mf.format === 'yaml') {
            const raw = await readTextSafe(fullPath);
            if (raw !== null) {
              configFilesRead.push(fullPath);
              const parsed = extractSafeYamlMcpServers(raw, mf.label);
              for (const srv of parsed) {
                if (!seenMcpNames.has(srv.name)) {
                  seenMcpNames.add(srv.name);
                  mcpServers.push(srv);
                }
              }
            }
          } else {
            const json = await readJsonSafe(fullPath);
            if (json && typeof json === 'object' && !Array.isArray(json)) {
              configFilesRead.push(fullPath);
              const obj = json as Record<string, unknown>;
              const rawMap = obj.mcpServers ?? obj.mcp ?? obj.extensions;
              const parsed = extractSafeMcpServers(rawMap, mf.label);
              for (const srv of parsed) {
                if (!seenMcpNames.has(srv.name)) {
                  seenMcpNames.add(srv.name);
                  mcpServers.push(srv);
                }
              }
            }
          }
        }
      }

      const executablePath = spec.cliCommands ? await findExecutable(spec.cliCommands) : undefined;

      // Require concrete evidence (skills dir, configured MCP servers, or installed CLI binary)
      // so leftover/empty vendor stub directories (e.g. ~/.gemini/settings.json created by Antigravity)
      // never cause false-positive agent detections.
      const installed = Boolean(skillsDirExists || mcpServers.length > 0 || executablePath);

      return {
        id: spec.id,
        name: spec.name,
        tier: spec.tier,
        installed,
        configDir: chosenConfigDir,
        skillsDir,
        skillsDirExists,
        executablePath,
        supportsSkillMountToggle: true,
        supportsPluginToggle: false,
        skillEntries,
        disabledSharedSkills: [],
        plugins: [],
        pluginCacheEntries: [],
        mcpServers: mcpServers.sort((a, b) => a.name.localeCompare(b.name)),
        configFilesRead,
        nativelyReadsSharedPool: Boolean(spec.nativelyReadsSharedPool),
      };
    },
  };
}

const standardAgentSpecs: StandardAgentSpec[] = [
  // Tier 1 mainstream clients
  {
    id: 'cursor',
    name: 'Cursor',
    tier: 'tier1',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.cursor')],
    mcpFiles: [{ relPath: 'mcp.json', format: 'json', label: '~/.cursor/mcp.json' }],
    cliCommands: ['cursor-agent', 'cursor'],
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    tier: 'tier1',
    resolveConfigDirs: (p) => [
      path.join(p.homeDir, '.codeium', 'windsurf'),
      path.join(p.homeDir, '.windsurf'),
    ],
    mcpFiles: [{ relPath: 'mcp_config.json', format: 'json', label: '~/.codeium/windsurf/mcp_config.json' }],
    cliCommands: ['windsurf'],
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    tier: 'tier1',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.gemini')],
    mcpFiles: [{ relPath: 'settings.json', format: 'json', label: '~/.gemini/settings.json' }],
    cliCommands: ['gemini'],
  },
  {
    id: 'github-copilot',
    name: 'GitHub Copilot',
    tier: 'tier1',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.copilot')],
    mcpFiles: [{ relPath: 'mcp-config.json', format: 'json', label: '~/.copilot/mcp-config.json' }],
    cliCommands: ['copilot'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    tier: 'tier1',
    resolveConfigDirs: (p) => [
      path.join(p.homeDir, '.config', 'opencode'),
      path.join(p.homeDir, '.opencode'),
    ],
    mcpFiles: [{ relPath: 'opencode.json', format: 'json', label: '~/.config/opencode/opencode.json' }],
    cliCommands: ['opencode'],
  },
  // Tier 2 clients (including Hermes, WorkBuddy, CodeBuddy, Cline, Roo Code, Trae, Kiro, Goose, Qoder, OpenClaw, Factory Droid, Augment)
  {
    id: 'hermes',
    name: 'Hermes Agent',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.hermes')],
    mcpFiles: [{ relPath: 'config.yaml', format: 'yaml', label: '~/.hermes/config.yaml' }],
    cliCommands: ['hermes'],
  },
  {
    id: 'workbuddy',
    name: 'WorkBuddy',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.workbuddy')],
    mcpFiles: [
      { relPath: 'mcp.json', format: 'json', label: '~/.workbuddy/mcp.json' },
      { relPath: '.mcp.json', format: 'json', label: '~/.workbuddy/.mcp.json' },
    ],
    cliCommands: ['workbuddy'],
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy',
    tier: 'tier2',
    resolveConfigDirs: (p) => {
      const envDir = process.env.CODEBUDDY_CONFIG_DIR?.trim();
      return envDir ? [envDir, path.join(p.homeDir, '.codebuddy')] : [path.join(p.homeDir, '.codebuddy')];
    },
    mcpFiles: [
      { relPath: 'mcp.json', format: 'json', label: '~/.codebuddy/mcp.json' },
      { relPath: '.mcp.json', format: 'json', label: '~/.codebuddy/.mcp.json' },
    ],
    cliCommands: ['codebuddy'],
  },
  {
    id: 'cline',
    name: 'Cline',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.cline')],
    mcpFiles: [
      { relPath: 'cline_mcp_settings.json', format: 'json', label: '~/.cline/cline_mcp_settings.json' },
      { relPath: 'mcp.json', format: 'json', label: '~/.cline/mcp.json' },
    ],
  },
  {
    id: 'roo-code',
    name: 'Roo Code',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.roo')],
    mcpFiles: [{ relPath: 'mcp.json', format: 'json', label: '~/.roo/mcp.json' }],
  },
  {
    id: 'trae',
    name: 'Trae',
    tier: 'tier2',
    resolveConfigDirs: (p) => [
      path.join(p.homeDir, '.trae'),
      path.join(p.homeDir, '.trae-cn'),
    ],
    mcpFiles: [{ relPath: 'mcp.json', format: 'json', label: '~/.trae/mcp.json' }],
    cliCommands: ['trae'],
  },
  {
    id: 'kiro',
    name: 'Kiro',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.kiro')],
    mcpFiles: [{ relPath: path.join('settings', 'mcp.json'), format: 'json', label: '~/.kiro/settings/mcp.json' }],
    cliCommands: ['kiro-cli'],
  },
  {
    id: 'goose',
    name: 'Goose',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.config', 'goose')],
    mcpFiles: [{ relPath: 'config.yaml', format: 'yaml', label: '~/.config/goose/config.yaml' }],
    cliCommands: ['goose'],
  },
  {
    id: 'qoder',
    name: 'Qoder',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.qoder')],
    mcpFiles: [
      { relPath: 'mcp.json', format: 'json', label: '~/.qoder/mcp.json' },
      { relPath: 'settings.json', format: 'json', label: '~/.qoder/settings.json' },
    ],
    cliCommands: ['qoder'],
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.openclaw')],
    mcpFiles: [{ relPath: 'openclaw.json', format: 'json', label: '~/.openclaw/openclaw.json' }],
    cliCommands: ['openclaw'],
  },
  {
    id: 'factory-droid',
    name: 'Factory Droid',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.factory')],
    mcpFiles: [
      { relPath: 'mcp.json', format: 'json', label: '~/.factory/mcp.json' },
      { relPath: 'settings.json', format: 'json', label: '~/.factory/settings.json' },
    ],
    cliCommands: ['droid'],
  },
  {
    id: 'augment',
    name: 'Augment Code',
    tier: 'tier2',
    resolveConfigDirs: (p) => [path.join(p.homeDir, '.augment')],
    mcpFiles: [{ relPath: 'settings.json', format: 'json', label: '~/.augment/settings.json' }],
    cliCommands: ['auggie'],
  },
];

export async function probeAgentCliVersion(executablePath: string): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await probeVersion(executablePath, ['--version']);
    return `${stdout}\n${stderr}`.match(/\bv?(\d+\.\d+(?:\.\d+)+(?:[-+][\w.-]+)?)(?![\w.])/)?.[1];
  } catch {
    return undefined;
  }
}

export const defaultAgentDetectors: AgentDetector[] = [
  antigravityDetector,
  claudeCodeDetector,
  codexDetector,
  ...standardAgentSpecs.map(createStandardAgentDetector),
];
