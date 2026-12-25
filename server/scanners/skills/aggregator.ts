import { readScopes, reconcileManagedSkills, withSkillLock } from '../../updaters/managedSkills.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AgentDetail,
  AgentDetection,
  AgentId,
  AgentSkillEntry,
  DiagnosticIssue,
  SkillAttachment,
  SkillLockMeta,
  SkillRecord,
  SkillScope,
} from '../../../shared/types.js';
import { isPathInside, normalizePathKey, type HomePaths } from '../../core/paths.js';
import { readSparseSources } from '../../core/settings.js';
import type { DetectedAgentRaw } from '../agents/detectors.js';
import {
  readSkillMetadata,
  scanSkillsDirectory,
  type ScannedSkillDirEntry,
} from './junctionResolver.js';

interface RawSkillLockFile {
  version?: number;
  skills?: Record<string, Record<string, unknown>>;
}

async function readSkillLock(lockPath: string): Promise<Map<string, SkillLockMeta>> {
  const map = new Map<string, SkillLockMeta>();
  try {
    const raw = await fs.readFile(lockPath, 'utf8');
    const parsed = JSON.parse(raw) as RawSkillLockFile;
    if (!parsed?.skills || typeof parsed.skills !== 'object') return map;

    for (const [name, entry] of Object.entries(parsed.skills)) {
      if (!entry || typeof entry !== 'object') continue;
      const sourceTypeRaw = entry.sourceType;
      const sourceType: SkillLockMeta['sourceType'] =
        sourceTypeRaw === 'github' || sourceTypeRaw === 'local' ? sourceTypeRaw : 'unknown';

      map.set(name, {
        source: typeof entry.source === 'string' ? entry.source : '',
        sourceType,
        sourceUrl: typeof entry.sourceUrl === 'string' ? entry.sourceUrl : undefined,
        commit: typeof entry.commit === 'string' ? entry.commit : undefined,
        skillPath: typeof entry.skillPath === 'string' ? entry.skillPath : undefined,
        skillFolderHash: typeof entry.skillFolderHash === 'string' ? entry.skillFolderHash : undefined,
        installMode: entry.installMode === 'copy' ? 'copy' : undefined,
        pluginName: typeof entry.pluginName === 'string' ? entry.pluginName : undefined,
        installedAt: typeof entry.installedAt === 'string' ? entry.installedAt : undefined,
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : undefined,
      });
    }
  } catch {
    // Missing or unreadable lockfile
  }
  return map;
}

function isSkillDisabledByCodexConfig(
  skillName: string,
  canonicalPath: string,
  disabledRules: Array<{ name?: string; path?: string }>,
): boolean {
  const canonicalDirKey = normalizePathKey(canonicalPath);
  const canonicalMdKey = normalizePathKey(path.join(canonicalPath, 'SKILL.md'));

  for (const rule of disabledRules) {
    if (rule.name && rule.name.toLowerCase() === skillName.toLowerCase()) {
      return true;
    }
    if (rule.path) {
      const ruleKey = normalizePathKey(rule.path);
      if (ruleKey === canonicalDirKey || ruleKey === canonicalMdKey) {
        return true;
      }
    }
  }
  return false;
}

function makeSkillId(canonicalKey: string): string {
  return crypto.createHash('sha1').update(canonicalKey).digest('hex').slice(0, 12);
}

export interface AggregatedWorkspace {
  agents: AgentDetection[];
  agentDetails: Record<string, AgentDetail>;
  skills: SkillRecord[];
  diagnostics: DiagnosticIssue[];
  localSourceSkills: string[];
}

export async function aggregateSkillsAndAgents(
  paths: HomePaths,
  detectedAgents: DetectedAgentRaw[],
): Promise<AggregatedWorkspace> {
  const { scopes, mountIssues } = await withSkillLock(async () => {
    const scopes = await readScopes(paths);
    return { scopes, mountIssues: await reconcileManagedSkills(paths, detectedAgents, scopes) };
  });
  const installedAgents = detectedAgents.filter((a) => a.installed);
  const skillsCapableAgents = installedAgents.filter(
    (a) => a.skillsDirExists || a.nativelyReadsSharedPool || a.skillEntries.length > 0,
  );
  const [lockMap, sparseSources, sharedPoolEntries, managedEntries] = await Promise.all([
    readSkillLock(paths.skillLockPath),
    readSparseSources(paths.sparseSourcesFile),
    scanSkillsDirectory(paths.sharedSkillsDir),
    scanSkillsDirectory(paths.managedSkillsDir),
  ]);

  interface Bucket {
    canonicalPath: string;
    canonicalKey: string;
    folderName: string;
    inSharedPool: boolean;
    isSystem: boolean;
    attachments: SkillAttachment[];
    brokenOnly: boolean;
  }

  const buckets = new Map<string, Bucket>();

  // 1. Seed canonical buckets from ~/.agents/skills/
  for (const entry of [...managedEntries.filter(e => e.mode === 'directory'), ...sharedPoolEntries]) {
    buckets.set(entry.canonicalKey, {
      canonicalPath: entry.canonicalPath,
      canonicalKey: entry.canonicalKey,
      folderName: entry.folderName,
      inSharedPool: sharedPoolEntries.includes(entry),
      isSystem: false,
      attachments: [],
      brokenOnly: entry.broken,
    });
  }

  // 2. Attach explicit entries from each installed agent's skills/ directory
  const agentExplicitLookup = new Map<AgentId, Map<string, ScannedSkillDirEntry>>();

  for (const agent of installedAgents) {
    const entryMap = new Map<string, ScannedSkillDirEntry>();
    agentExplicitLookup.set(agent.id, entryMap);

    for (const entry of agent.skillEntries) {
      entryMap.set(entry.canonicalKey, entry);

      let bucket = buckets.get(entry.canonicalKey);
      if (!bucket) {
        bucket = {
          canonicalPath: entry.canonicalPath,
          canonicalKey: entry.canonicalKey,
          folderName: entry.folderName,
          inSharedPool: isPathInside(entry.canonicalPath, paths.sharedSkillsDir),
          isSystem: entry.isSystem,
          attachments: [],
          brokenOnly: entry.broken,
        };
        buckets.set(entry.canonicalKey, bucket);
      } else {
        if (!entry.broken) bucket.brokenOnly = false;
      }

      const managed = normalizePathKey(path.dirname(entry.canonicalPath)) === normalizePathKey(paths.managedSkillsDir)
        && scopes.has(bucket.folderName);
      const disabledByConfig = managed && agent.id === 'codex' && [entry.entryPath, entry.canonicalPath]
        .some(dir => isSkillDisabledByCodexConfig(bucket.folderName, dir, agent.disabledSharedSkills));
      if (disabledByConfig) mountIssues.push({
        id: 'managed:disabled:' + bucket.folderName, code: 'MANAGED_MOUNT_FAILED', severity: 'warning',
        skillName: bucket.folderName, message: 'Codex 配置已禁用此 Skill。请检查 config.toml 中的 skills.config。',
        diagnosticParams: { reason: 'codex-disabled' }, paths: [entry.entryPath, entry.canonicalPath],
      });
      bucket.attachments.push({
        disabledByConfig: disabledByConfig || undefined,
        agentId: agent.id,
        agentName: agent.name,
        mode: entry.mode,
        linkPath: entry.entryPath,
        targetPath: entry.targetPath,
        broken: entry.broken,
      });
    }
  }

  // 3. Account for agents that natively read ~/.agents/skills/ (e.g. Codex)
  const disabledSharedByAgent = new Map<AgentId, Array<{ name: string; path?: string }>>();

  for (const agent of installedAgents) {
    disabledSharedByAgent.set(agent.id, []);
    if (!agent.nativelyReadsSharedPool) continue;

    const explicitMap = agentExplicitLookup.get(agent.id);
    for (const bucket of buckets.values()) {
      if (!bucket.inSharedPool || bucket.brokenOnly) continue;
      if (explicitMap?.has(bucket.canonicalKey)) continue;

      const disabled = isSkillDisabledByCodexConfig(
        bucket.folderName,
        bucket.canonicalPath,
        agent.disabledSharedSkills,
      );

      if (disabled) {
        disabledSharedByAgent.get(agent.id)!.push({
          name: bucket.folderName,
          path: bucket.canonicalPath,
        });
      } else {
        bucket.attachments.push({
          agentId: agent.id,
          agentName: agent.name,
          mode: 'native',
          linkPath: bucket.canonicalPath,
          broken: false,
        });
      }
    }
  }

  // 4. Read metadata & content hashes in parallel
  const diagnostics: DiagnosticIssue[] = [...mountIssues];
  const skills: SkillRecord[] = [];
  const skillsCapableCount = skillsCapableAgents.length;
  const sharedNames = new Set(sharedPoolEntries.map((entry) => entry.folderName.toLowerCase()));

  const bucketList = Array.from(buckets.values());
  const metas = await Promise.all(
    bucketList.map((b) =>
      b.brokenOnly
        ? Promise.resolve({
            displayName: b.folderName,
            description: '',
            hasSkillMd: false,
            fileCount: 0,
            contentHash: 'broken',
          })
        : readSkillMetadata(b.canonicalPath, b.folderName),
    ),
  );

  bucketList.forEach((bucket, idx) => {
    const meta = metas[idx];
    const activeAgents = new Set(
      bucket.attachments.filter((a) => !a.broken && !a.disabledByConfig).map((a) => a.agentId),
    );

    let scope: SkillScope = 'exclusive';
    if (bucket.isSystem) {
      scope = 'system';
    } else if (skillsCapableCount >= 2 && activeAgents.size >= skillsCapableCount) {
      scope = 'global';
    } else if (activeAgents.size >= 2 || (bucket.inSharedPool && activeAgents.size >= 1)) {
      scope = 'partial';
    }

    const managedScope = normalizePathKey(path.dirname(bucket.canonicalPath)) === normalizePathKey(paths.managedSkillsDir)
      ? scopes.get(bucket.folderName) : undefined;
    if (managedScope) scope = managedScope.mode === 'global' ? 'global' :
      managedScope.agentIds.length > 1 ? 'partial' : 'exclusive';

    const recorded = lockMap.get(bucket.folderName);
    // The Skills CLI copies a single-target install into the agent's directory.
    const directCopy = !bucket.isSystem && recorded?.sourceType === 'github'
      && (recorded.installMode === 'copy' || !sharedNames.has(bucket.folderName.toLowerCase()))
      && bucket.attachments.some((item) => item.mode === 'directory' && normalizePathKey(item.linkPath) === bucket.canonicalKey);
    const lock = bucket.inSharedPool || managedScope || directCopy ? recorded : undefined;
    const skillDiags = mountIssues.filter(issue => issue.paths[1] === bucket.canonicalPath);

    for (const att of bucket.attachments) {
      if (att.broken) {
        const issue: DiagnosticIssue = {
          id: `broken:${att.agentId}:${bucket.folderName}`,
          code: 'BROKEN_LINK',
          severity: 'error',
          skillName: bucket.folderName,
          message: `${att.agentName} 中的软链接目标不存在（失效断链）`,
          diagnosticParams: { agentName: att.agentName },
          paths: [att.linkPath, ...(att.targetPath ? [att.targetPath] : [])],
        };
        skillDiags.push(issue);
        diagnostics.push(issue);
      }

      if (!att.broken && (att.mode === 'junction' || att.mode === 'symlink') && !bucket.inSharedPool) {
        const otherOwner = installedAgents.find(
          (other) => other.id !== att.agentId && isPathInside(bucket.canonicalPath, other.skillsDir),
        );
        if (otherOwner) {
          const issue: DiagnosticIssue = {
            id: `cross:${att.agentId}:${otherOwner.id}:${bucket.folderName}`,
            code: 'CROSS_AGENT_LINK',
            severity: 'info',
            skillName: bucket.folderName,
            message: `${att.agentName} 跨端直接软链到了 ${otherOwner.name} 私有目录，建议将本体迁入 ~/.agent-env-hub/skills/ 统一管理`,
            diagnosticParams: { fromAgent: att.agentName, toAgent: otherOwner.name },
            paths: [att.linkPath, bucket.canonicalPath],
          };
          skillDiags.push(issue);
          diagnostics.push(issue);
        }
      }
    }

    if (bucket.inSharedPool && !lock && !sparseSources[bucket.folderName]?.repoUrl) {
      const issue: DiagnosticIssue = {
        id: `untracked:${bucket.folderName}`,
        code: 'UNTRACKED_IN_LOCK',
        severity: 'info',
        skillName: bucket.folderName,
        message: '存在于 ~/.agents/skills/ 但未记录在 .skill-lock.json 中（手动放入的本地技能）',
        paths: [bucket.canonicalPath],
      };
      skillDiags.push(issue);
      diagnostics.push(issue);
    }

    skills.push({
      id: makeSkillId(bucket.canonicalKey),
      name: bucket.folderName,
      displayName: meta.displayName,
      description: meta.description,
      canonicalPath: bucket.canonicalPath,
      inSharedPool: bucket.inSharedPool,
      managedScope,
      scope,
      attachments: bucket.attachments.sort((a, b) => a.agentName.localeCompare(b.agentName)),
      lock,
      contentHash: meta.contentHash,
      hasSkillMd: meta.hasSkillMd,
      fileCount: meta.fileCount,
      diagnostics: skillDiags,
    });
  });

  // 5. Cross-bucket diagnostics: DUPLICATE_NAME & DIVERGENT_COPY
  const byName = new Map<string, SkillRecord[]>();
  for (const s of skills) {
    if (s.scope === 'system') continue;
    const key = s.name.toLowerCase();
    const list = byName.get(key) ?? [];
    list.push(s);
    byName.set(key, list);
  }

  for (const [, group] of byName.entries()) {
    if (group.length < 2) continue;
    const hashes = new Set(group.map((g) => g.contentHash));
    const isDivergent = hashes.size > 1;
    const issue: DiagnosticIssue = {
      id: `${isDivergent ? 'divergent' : 'dup'}:${group[0].name}`,
      code: isDivergent ? 'DIVERGENT_COPY' : 'DUPLICATE_NAME',
      severity: isDivergent ? 'error' : 'warning',
      skillName: group[0].name,
      message: isDivergent
        ? `检测到 ${group.length} 份同名独立副本且文件内容哈希不一致`
        : `检测到 ${group.length} 份同名独立目录（未使用软链接共享）`,
      diagnosticParams: { count: group.length },
      paths: group.map((g) => g.canonicalPath),
    };
    diagnostics.push(issue);
    for (const s of group) {
      s.diagnostics.push(issue);
    }
  }

  // 6. Lockfile orphan check
  const trackedNames = new Set(skills.filter((skill) => skill.lock && skill.hasSkillMd).map((skill) => skill.name.toLowerCase()));
  for (const [lockName] of lockMap.entries()) {
    const key = lockName.toLowerCase();
    if (!sharedNames.has(key) && !trackedNames.has(key)) {
      diagnostics.push({
        id: `lock-orphan:${lockName}`,
        code: 'LOCK_ORPHAN',
        severity: 'warning',
        skillName: lockName,
        message: `.skill-lock.json 中存在记录，但 ~/.agents/skills/${lockName} 目录缺失`,
        paths: [paths.skillLockPath, path.join(paths.sharedSkillsDir, lockName)],
      });
    }
  }

  // 7. Build per-agent details & summaries
  const agentDetails: Record<string, AgentDetail> = {};
  const agents: AgentDetection[] = [];

  for (const agent of installedAgents) {
    const userSkills: AgentSkillEntry[] = [];
    const systemSkills: AgentSkillEntry[] = [];

    for (const s of skills) {
      const att = s.attachments.find((a) => a.agentId === agent.id);
      if (!att) continue;
      const entry: AgentSkillEntry = {
        id: s.id,
        name: s.name,
        displayName: s.displayName,
        description: s.description,
        entryPath: att.linkPath,
        canonicalPath: s.canonicalPath,
        mode: att.mode,
        broken: att.broken,
        isSystem: s.scope === 'system',
        sharedWithAgents: s.attachments
          .filter((a) => !a.broken && a.agentId !== agent.id)
          .map((a) => a.agentId),
        disabledByConfig: att.disabledByConfig,
      };
      if (s.scope === 'system') {
        systemSkills.push(entry);
      } else {
        userSkills.push(entry);
      }
    }

    userSkills.sort((a, b) => a.name.localeCompare(b.name));
    systemSkills.sort((a, b) => a.name.localeCompare(b.name));

    const detail: AgentDetail = {
      id: agent.id,
      name: agent.name,
      tier: agent.tier,
      configDir: agent.configDir,
      skillsDir: agent.skillsDir,
      supportsSkillMountToggle: agent.supportsSkillMountToggle,
      supportsPluginToggle: agent.supportsPluginToggle,
      skills: userSkills,
      systemSkills,
      disabledSharedSkills: disabledSharedByAgent.get(agent.id) ?? [],
      plugins: agent.plugins,
      pluginCacheEntries: agent.pluginCacheEntries,
      mcpServers: agent.mcpServers,
      configFilesRead: agent.configFilesRead,
    };

    agentDetails[agent.id] = detail;
    agents.push({
      id: agent.id,
      name: agent.name,
      tier: agent.tier,
      installed: true,
      configDir: agent.configDir,
      skillsDir: agent.skillsDir,
      executablePath: agent.executablePath,
      summary: {
        skillCount: userSkills.length,
        systemSkillCount: systemSkills.length,
        pluginCount: agent.plugins.length,
        enabledPluginCount: agent.plugins.filter((p) => p.enabled).length,
        mcpCount: agent.mcpServers.length,
      },
    });
  }

  skills.sort((a, b) => {
    const order: Record<SkillScope, number> = { global: 0, partial: 1, exclusive: 2, system: 3 };
    if (order[a.scope] !== order[b.scope]) return order[a.scope] - order[b.scope];
    return a.name.localeCompare(b.name);
  });

  const localSourceSkills = skills
    .filter((s) => s.lock?.sourceType === 'local')
    .map((s) => s.name)
    .sort();

  return {
    agents,
    agentDetails,
    skills,
    diagnostics,
    localSourceSkills,
  };
}
