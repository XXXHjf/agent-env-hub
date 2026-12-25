import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { githubRepository, SKILLS_CLI_AGENTS } from '../../shared/github.js';
import type { SkillInstallRequest, SnapshotData } from '../../shared/types.js';
import { getHomePaths, isPathInside } from '../core/paths.js';
import { updateSparseSources } from '../core/settings.js';
import { getRemoteSubdirTree, readRemoteBlobs, syncBareRepoCache } from './gitRepoCache.js';
import { saveManagedScope, withSkillLock } from './managedSkills.js';
import { runSkillsCli } from './skillActions.js';

const execFileAsync = promisify(execFile);
type InstallLog = (line: string) => void;

function portableSegment(value: string): boolean {
  return Boolean(value) && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(value)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value)
    && !/^\.git$/i.test(value);
}

function validBranch(branch: string): boolean {
  return /^[a-z0-9_][a-z0-9_./-]*$/i.test(branch) && !branch.includes('..')
    && branch.split('/').every((part) => part && !part.startsWith('.') && !/\.lock$|\.$/.test(part));
}

export function parseInstallRequest(body: unknown, snapshot: SnapshotData): SkillInstallRequest {
  if (!body || typeof body !== 'object') throw new Error('Invalid skill installation request');
  const { mode, repository, skill, branch, subPath, agentIds } = body as Partial<SkillInstallRequest>;
  const slug = typeof repository === 'string' ? githubRepository(repository) : undefined;
  if (!slug || (mode !== 'github' && mode !== 'sparse')) throw new Error('Enter a GitHub owner/repo');
  if (!Array.isArray(agentIds) || agentIds.some((id) =>
    typeof id !== 'string' || !Object.hasOwn(snapshot.agentDetails, id)
    || !snapshot.agentDetails[id].supportsSkillMountToggle
    || (mode === 'github' && !Object.hasOwn(SKILLS_CLI_AGENTS, id)),
  )) throw new Error('Select installed, supported agents');
  const selected = Array.from(new Set(agentIds));

  if (mode === 'github') {
    const name = typeof skill === 'string' ? skill.trim() : '';
    if (name && !/^[a-z0-9_][a-z0-9_.-]*$/i.test(name)) throw new Error('Invalid skill name');
    return { mode, repository: slug, skill: name, agentIds: selected };
  }
  const sub = typeof subPath === 'string' ? subPath.trim().replace(/^\/+|\/+$/g, '') : '';
  const ref = typeof branch === 'string' ? branch.trim() : '';
  if (sub && !sub.split('/').every(portableSegment)) throw new Error('Invalid repository subdirectory');
  if (ref && !validBranch(ref)) throw new Error('Invalid Git branch');
  return { mode, repository: slug, subPath: sub, branch: ref, agentIds: selected };
}

async function lookupDefaultBranch(url: string, env: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execFileAsync('git', ['ls-remote', '--symref', url, 'HEAD'], {
    env, timeout: 12000, windowsHide: true,
  });
  const branch = stdout.match(/^ref: refs\/heads\/([^\t]+)\tHEAD\r?$/m)?.[1];
  if (!branch || !validBranch(branch)) throw new Error('Could not resolve the default Git branch');
  return branch;
}

export async function installSkill(
  request: SkillInstallRequest,
  snapshot: SnapshotData,
  proxyEnv: NodeJS.ProcessEnv,
  log: InstallLog,
): Promise<number> {
  if (request.mode === 'github') {
    const agents = request.agentIds.length ? request.agentIds.map((id) => SKILLS_CLI_AGENTS[id]) : ['universal'];
    log('Installing with Skills CLI from ' + request.repository);
    return runSkillsCli(['add', request.repository, '-g', '--yes', '--skill', request.skill || '*', '--agent', ...agents], proxyEnv, log);
  }

  const paths = getHomePaths(snapshot.homeDir);
  const subPath = request.subPath ?? '';
  const name = path.posix.basename(subPath || request.repository);
  if (!portableSegment(name) || name.startsWith('.') || name.length > 128) throw new Error('Invalid skill directory name');
  const target = path.join(paths.managedSkillsDir, name);
  if (!isPathInside(target, paths.managedSkillsDir)) throw new Error('Invalid skill directory');
  const nameKey = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  if (snapshot.skills.some((skill) => nameKey(skill.name) === nameKey(name))) {
    throw new Error('A skill with this name already exists: ' + name);
  }

  const repoUrl = 'https://github.com/' + request.repository + '.git';
  const branch = request.branch || await lookupDefaultBranch(repoUrl, proxyEnv);
  log('Fetching ' + request.repository + ' @ ' + branch + ' / ' + (subPath || '.'));
  const { cacheDir, commit } = await syncBareRepoCache(repoUrl, branch, proxyEnv, paths.repoCacheDir);
  const { treeSha, entries } = await getRemoteSubdirTree(cacheDir, commit, subPath, proxyEnv);
  if (!entries.some((entry) => entry.relPath === 'SKILL.md')) {
    throw new Error('The selected directory must contain SKILL.md');
  }
  if (entries.some((entry) => !entry.relPath.split('/').every(portableSegment))) {
    throw new Error('The skill contains an unsupported filename');
  }
  const blobs = await readRemoteBlobs(cacheDir, entries.map((entry) => entry.blobSha), branch, proxyEnv);
  log('Installing ' + name + ' (' + entries.length + ' files)');

  return withSkillLock(async () => {
    let mapped = false;
    await fs.mkdir(paths.managedSkillsDir, { recursive: true });
    await fs.mkdir(target);
    try {
      for (const entry of entries) {
        const blob = blobs.get(entry.blobSha);
        if (!blob) throw new Error('Could not read ' + entry.relPath);
        const destination = path.join(target, ...entry.relPath.split('/'));
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, blob, { flag: 'wx', mode: entry.mode === '100755' ? 0o755 : 0o644 });
      }
      await updateSparseSources(paths.sparseSourcesFile, (map) => {
        if (Object.keys(map).some((key) => nameKey(key) === nameKey(name))) {
          throw new Error('An upstream mapping already exists for ' + name);
        }
        map[name] = { repoUrl, branch, subPath, trackedCommit: commit, trackedTreeSha: treeSha, updatedAt: new Date().toISOString() };
        return map;
      });
      mapped = true;
      const agents = Object.values(snapshot.agentDetails).filter(a => a.supportsSkillMountToggle);
      const all = agents.length > 0 && agents.every(a => request.agentIds.includes(a.id));
      await saveManagedScope(paths, snapshot, { id: '', name, canonicalPath: target, scope: 'partial', attachments: [] },
        all ? { mode: 'global' } : { mode: 'selected', agentIds: request.agentIds });
    } catch (err) {
      if (mapped) await updateSparseSources(paths.sparseSourcesFile, map => { delete map[name]; return map; });
      await fs.rm(target, { recursive: true, force: true });
      throw err;
    }
    log('Recorded upstream commit ' + commit.slice(0, 8));
    return 0;
  });
}
