import fs from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import type {
  AppLanguage,
  MutationPreview,
  SkillRecord,
  SnapshotData,
} from '../../shared/types.js';
import { backupFile } from '../core/backup.js';
import { getHomePaths, isPathInside, normalizePathKey, redactHomeDir, resolveHomeAlias, type HomePaths } from '../core/paths.js';

function symlinkType(): 'junction' | 'dir' {
  return process.platform === 'win32' ? 'junction' : 'dir';
}

function escapeTomlString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function patchCodexSkillConfigToml(
  rawToml: string,
  skillName: string,
  skillCanonicalPath: string,
  enable: boolean,
  paths: HomePaths,
): string {
  const skillMdPath = path.join(skillCanonicalPath, 'SKILL.md');
  const dirKey = normalizePathKey(skillCanonicalPath);
  const mdKey = normalizePathKey(skillMdPath);

  const lines = rawToml.split(/\r?\n/);
  const eol = rawToml.includes('\r\n') ? '\r\n' : '\n';

  // Find existing [[skills.config]] blocks
  const blockRanges: Array<{ start: number; end: number; matches: boolean }> = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '[[skills.config]]') {
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j].trim();
        if (next.startsWith('[')) {
          end = j;
          break;
        }
      }
      const blockLines = lines.slice(i + 1, end);
      let matches = false;
      for (const bl of blockLines) {
        const nameMatch = bl.match(/^\s*name\s*=\s*["'](.+)["']\s*$/);
        if (nameMatch && nameMatch[1].toLowerCase() === skillName.toLowerCase()) {
          matches = true;
        }
        const pathMatch = bl.match(/^\s*path\s*=\s*(['"])(.+)\1\s*$/);
        if (pathMatch) {
          const rawP = pathMatch[1] === '"' ? pathMatch[2].replace(/\\\\/g, '\\') : pathMatch[2];
          const key = normalizePathKey(resolveHomeAlias(rawP, paths));
          if (key === dirKey || key === mdKey) {
            matches = true;
          }
        }
      }
      blockRanges.push({ start: i, end, matches });
    }
  }

  const matching = blockRanges.filter((b) => b.matches);
  if (enable) {
    // Re-enable by removing matching disabled block(s)
    if (matching.length === 0) return rawToml;
    const toRemove = new Set<number>();
    for (const m of matching) {
      for (let k = m.start; k < m.end; k++) {
        toRemove.add(k);
      }
      // Also trim trailing blank line immediately after block
      if (m.end < lines.length && lines[m.end].trim() === '') {
        toRemove.add(m.end);
      }
    }
    return lines.filter((_, idx) => !toRemove.has(idx)).join(eol);
  }

  // Disable: update existing block or append [[skills.config]]
  if (matching.length > 0) {
    const first = matching[0];
    let updatedEnabled = false;
    for (let k = first.start + 1; k < first.end; k++) {
      if (/^\s*enabled\s*=/.test(lines[k])) {
        lines[k] = 'enabled = false';
        updatedEnabled = true;
      }
    }
    if (!updatedEnabled) {
      lines.splice(first.start + 1, 0, 'enabled = false');
    }
    return lines.join(eol);
  }

  const trimmedEnd = rawToml.replace(/[\r\n]+$/, '');
  const appended =
    `${trimmedEnd}${trimmedEnd ? eol + eol : ''}` +
    `[[skills.config]]${eol}` +
    `path = "${escapeTomlString(skillMdPath)}"${eol}` +
    `enabled = false${eol}`;
  return appended;
}

function patchCodexPluginToml(rawToml: string, pluginId: string, enabled: boolean): string {
  const eol = rawToml.includes('\r\n') ? '\r\n' : '\n';
  const lines = rawToml.split(/\r?\n/);
  const escapedId = pluginId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRegex = new RegExp(`^\\[plugins\\.(?:"${escapedId}"|'${escapedId}'|${escapedId})\\]\\s*$`);

  const idx = lines.findIndex((l) => headerRegex.test(l.trim()));
  if (idx >= 0) {
    let end = lines.length;
    for (let j = idx + 1; j < lines.length; j++) {
      if (lines[j].trim().startsWith('[')) {
        end = j;
        break;
      }
    }
    for (let k = idx + 1; k < end; k++) {
      if (/^\s*enabled\s*=/.test(lines[k])) {
        lines[k] = `enabled = ${enabled}`;
        return lines.join(eol);
      }
    }
    lines.splice(idx + 1, 0, `enabled = ${enabled}`);
    return lines.join(eol);
  }

  const trimmedEnd = rawToml.replace(/[\r\n]+$/, '');
  return `${trimmedEnd}${trimmedEnd ? eol + eol : ''}[plugins."${escapeTomlString(pluginId)}"]${eol}enabled = ${enabled}${eol}`;
}

export async function fixBrokenLink(
  linkPath: string,
  snapshot: SnapshotData,
  dryRun: boolean,
  homeDir?: string,
): Promise<MutationPreview> {
  const paths = getHomePaths(homeDir ?? snapshot.homeDir);
  const matchingDiag = snapshot.diagnostics.find(
    (d) => d.code === 'BROKEN_LINK' && d.paths.some((p) => normalizePathKey(p) === normalizePathKey(linkPath)),
  );
  if (!matchingDiag) {
    throw new Error('仅允许清理扫描器已确认的失效断链路径');
  }

  const allowedRoots = Object.values(snapshot.agentDetails).map((a) => a.skillsDir);
  if (!allowedRoots.some((root) => isPathInside(linkPath, root))) {
    throw new Error('拒绝操作非 Agent skills 目录下的路径');
  }

  const preview: MutationPreview = {
    action: 'fix-broken-link',
    description: `清理失效软链接: ${linkPath}`,
    targetFiles: [linkPath],
    backupDirPreview: paths.backupsDir,
    diffText: `UNLINK (broken) ${linkPath}`,
  };

  if (dryRun) return preview;

  const stat = await fs.lstat(linkPath);
  if (!stat.isSymbolicLink()) {
    throw new Error('目标不是软链接，已取消删除以防误删实体目录');
  }
  await fs.unlink(linkPath);
  return preview;
}

export async function toggleSkillAttachment(
  skill: Pick<SkillRecord, 'name' | 'canonicalPath' | 'inSharedPool'>,
  agentId: string,
  enable: boolean,
  snapshot: SnapshotData,
  dryRun: boolean,
  home?: string | HomePaths,
): Promise<MutationPreview> {
  const paths = home === undefined || typeof home === 'string' ? getHomePaths(home ?? snapshot.homeDir) : home;
  const detail = snapshot.agentDetails[agentId];
  if (!detail) {
    throw new Error(`未检测到已安装的 Agent: ${agentId}`);
  }

  // Codex natively reads ~/.agents/skills/ -> toggle via [[skills.config]] in config.toml
  if (agentId === 'codex' && skill.inSharedPool) {
    const configTomlPath = path.join(paths.codexDir, 'config.toml');
    const before = await fs.readFile(configTomlPath, 'utf8').catch(() => '');
    const after = patchCodexSkillConfigToml(before, skill.name, skill.canonicalPath, enable, paths);
    const diffText = createTwoFilesPatch('config.toml (before)', 'config.toml (after)', before, after);

    const preview: MutationPreview = {
      action: 'toggle-skill-mount',
      description: enable
        ? `在 Codex config.toml 中恢复启用共享技能 ${skill.name}`
        : `在 Codex config.toml 中屏蔽共享技能 ${skill.name}`,
      targetFiles: [configTomlPath],
      backupDirPreview: paths.backupsDir,
      diffText,
    };

    if (dryRun) return preview;
    await backupFile(configTomlPath, `codex-skill-${skill.name}`, paths.backupsDir);
    await fs.mkdir(path.dirname(configTomlPath), { recursive: true });
    await fs.writeFile(configTomlPath, after, 'utf8');
    return preview;
  }

  // Standard symlink / junction agent
  const linkPath = path.join(detail.skillsDir, skill.name);
  const preview: MutationPreview = {
    action: 'toggle-skill-mount',
    description: enable
      ? `为 ${detail.name} 创建软链接挂载 ${skill.name}`
      : `从 ${detail.name} 卸载软链接 ${skill.name}`,
    targetFiles: [linkPath],
    backupDirPreview: paths.backupsDir,
    diffText: enable ? `LINK   ${linkPath} -> ${skill.canonicalPath}` : `UNLINK ${linkPath}`,
  };

  if (dryRun) return preview;

  if (enable) {
    const existing = await fs.lstat(linkPath).catch(() => null);
    if (existing) {
      if (existing.isSymbolicLink()) {
        await fs.unlink(linkPath);
      } else {
        throw new Error(`${linkPath} 已存在实体目录，无法直接覆盖为软链接`);
      }
    }
    await fs.mkdir(detail.skillsDir, { recursive: true });
    await fs.symlink(skill.canonicalPath, linkPath, symlinkType());
  } else {
    const existing = await fs.lstat(linkPath).catch(() => null);
    if (!existing) return preview;
    if (!existing.isSymbolicLink()) {
      throw new Error(`${linkPath} 是实体目录而非软链接，已阻止删除以保护文件`);
    }
    await fs.unlink(linkPath);
  }

  return preview;
}

export async function togglePlugin(
  agentId: string,
  pluginId: string,
  enabled: boolean,
  snapshot: SnapshotData,
  dryRun: boolean,
  homeDir?: string,
): Promise<MutationPreview> {
  const paths = getHomePaths(homeDir ?? snapshot.homeDir);

  let targetFile: string;
  let before = '';
  let after = '';

  if (agentId === 'claude-code') {
    targetFile = path.join(paths.claudeDir, 'settings.json');
    before = await fs.readFile(targetFile, 'utf8').catch(() => '{}\n');
    const json = JSON.parse(before || '{}') as Record<string, unknown>;
    const currentMap =
      json.enabledPlugins && typeof json.enabledPlugins === 'object' && !Array.isArray(json.enabledPlugins)
        ? { ...(json.enabledPlugins as Record<string, unknown>) }
        : {};
    currentMap[pluginId] = enabled;
    json.enabledPlugins = currentMap;
    after = `${JSON.stringify(json, null, 2)}\n`;
  } else if (agentId === 'antigravity') {
    targetFile = path.join(paths.antigravityConfigDir, 'config.json');
    before = await fs.readFile(targetFile, 'utf8').catch(() => '{}\n');
    const json = JSON.parse(before || '{}') as Record<string, unknown>;
    const plugins =
      json.plugins && typeof json.plugins === 'object' && !Array.isArray(json.plugins)
        ? { ...(json.plugins as Record<string, unknown>) }
        : {};
    const prevEntry =
      plugins[pluginId] && typeof plugins[pluginId] === 'object'
        ? { ...(plugins[pluginId] as Record<string, unknown>) }
        : {};
    prevEntry.enabled = enabled;
    plugins[pluginId] = prevEntry;
    json.plugins = plugins;
    after = `${JSON.stringify(json, null, 2)}\n`;
  } else if (agentId === 'codex') {
    targetFile = path.join(paths.codexDir, 'config.toml');
    before = await fs.readFile(targetFile, 'utf8').catch(() => '');
    after = patchCodexPluginToml(before, pluginId, enabled);
  } else {
    throw new Error(`当前 Agent (${agentId}) 暂不支持插件启停切换`);
  }

  const diffText = createTwoFilesPatch(
    `${path.basename(targetFile)} (before)`,
    `${path.basename(targetFile)} (after)`,
    before,
    after,
  );

  const preview: MutationPreview = {
    action: 'toggle-plugin',
    description: `${enabled ? '启用' : '停用'}插件 ${pluginId}`,
    targetFiles: [targetFile],
    backupDirPreview: paths.backupsDir,
    diffText,
  };

  if (dryRun) return preview;

  await backupFile(targetFile, `plugin-${agentId}-${pluginId}`, paths.backupsDir);
  await fs.mkdir(path.dirname(targetFile), { recursive: true });
  await fs.writeFile(targetFile, after, 'utf8');
  return preview;
}

export function generateExportReport(
  snapshot: SnapshotData,
  format: 'markdown' | 'json',
  lang: AppLanguage,
): string {
  const redact = (s?: string) => (s ? redactHomeDir(s, snapshot.homeDir) : s);

  if (format === 'json') {
    const cleanSnapshot = {
      scannedAt: snapshot.scannedAt,
      platform: snapshot.platform ?? process.platform,
      agents: snapshot.agents.map((a) => ({
        name: a.name,
        tier: a.tier,
        configDir: redact(a.configDir),
        skillsDir: redact(a.skillsDir),
        summary: a.summary,
      })),
      skills: snapshot.skills
        .filter((s) => s.scope !== 'system')
        .map((s) => ({
          name: s.name,
          displayName: s.displayName,
          scope: s.scope,
          source: s.lock?.sourceType === 'github' ? s.lock.source : s.lock?.sourceType ?? 'local',
          agents: s.attachments.filter((a) => !a.broken).map((a) => a.agentName),
        })),
      envTools: snapshot.envTools.map((t) => ({
        name: t.name,
        command: t.command,
        installed: t.installed,
        version: t.version,
        latestVersion: t.latestVersion,
        service: t.service ? { name: t.service.name, status: t.service.status } : undefined,
      })),
    };
    return `${JSON.stringify(cleanSnapshot, null, 2)}\n`;
  }

  const isEn = lang === 'en';
  const lines: string[] = [];
  lines.push(isEn ? '# AgentEnv Hub — Environment Snapshot' : '# AgentEnv Hub — 本地环境快照清单');
  lines.push('');
  lines.push(
    isEn
      ? `- **Scanned At**: ${snapshot.scannedAt}`
      : `- **扫描时间**: ${snapshot.scannedAt}`,
  );
  lines.push(
    isEn
      ? `- **Platform**: ${snapshot.platform ?? process.platform}`
      : `- **运行平台**: ${snapshot.platform ?? process.platform}`,
  );
  lines.push('');

  lines.push(isEn ? '## Detected AI Agents' : '## 已安装 AI Agent');
  lines.push('');
  lines.push(
    isEn
      ? '| Agent | Skills | Plugins (Enabled/Total) | MCP Servers | Config Dir |'
      : '| Agent | 技能数 | 插件 (启用/总数) | MCP 服务 | 配置目录 |',
  );
  lines.push('| :--- | :--- | :--- | :--- | :--- |');
  for (const a of snapshot.agents) {
    lines.push(
      `| ${a.name} | ${a.summary.skillCount} | ${a.summary.enabledPluginCount}/${a.summary.pluginCount} | ${a.summary.mcpCount} | \`${redact(a.configDir)}\` |`,
    );
  }
  lines.push('');

  const userSkills = snapshot.skills.filter((s) => s.scope !== 'system');
  lines.push(isEn ? `## Skills (${userSkills.length})` : `## 技能清单 (${userSkills.length})`);
  lines.push('');
  lines.push(
    isEn
      ? '| Skill | Scope | Source | Agents |'
      : '| 技能名称 | 范围 | 来源 | 已挂载 Agent |',
  );
  lines.push('| :--- | :--- | :--- | :--- |');
  for (const s of userSkills) {
    const src = s.lock?.sourceType === 'github' ? s.lock.source : s.lock?.sourceType ?? 'local';
    const ags = s.attachments
      .filter((a) => !a.broken)
      .map((a) => (a.mode === 'native' ? `${a.agentName} (native)` : a.mode === 'manifest' ? `${a.agentName} (skills.json)` : a.agentName))
      .join(', ');
    lines.push(`| ${s.name} | ${s.scope} | ${src} | ${ags || '—'} |`);
  }
  lines.push('');

  lines.push(isEn ? '## Local Dev Environment' : '## 本地开发环境与服务');
  lines.push('');
  lines.push(
    isEn
      ? '| Tool | Status | Version | Service |'
      : '| 工具 | 状态 | 当前版本 | 服务状态 |',
  );
  lines.push('| :--- | :--- | :--- | :--- |');
  for (const t of snapshot.envTools) {
    const status = t.installed ? (isEn ? 'Installed' : '已安装') : isEn ? 'Missing' : '未安装';
    const svc = t.service
      ? t.service.status === 'NotFound'
        ? '—'
        : `${t.service.name}: ${t.service.status}`
      : '—';
    lines.push(`| ${t.name} | ${status} | ${t.version ?? '—'} | ${svc} |`);
  }

  return `${lines.join('\n')}\n`;
}
