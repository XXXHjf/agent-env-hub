import { githubRepository, githubSkillSubdirectory } from '../../../shared/github';
import type { AppLanguage, SkillRecord, SkillUpdateStatus, SparseSourceConfig } from '../../../shared/types';
import { t } from '../i18n/translations';
import { ExternalAction } from './ActionControls';

function commitSha(sha?: string): sha is string {
  return Boolean(sha && /^[a-f\d]{7,64}$/i.test(sha));
}

export function UpstreamLinks({ skill, sparse, status, lang }: {
  skill: SkillRecord;
  sparse?: SparseSourceConfig;
  status?: SkillUpdateStatus;
  lang: AppLanguage;
}) {
  const githubLock = skill.lock?.sourceType === 'github' ? skill.lock : undefined;
  const repository = githubRepository(githubLock?.sourceUrl ?? githubLock?.source ?? sparse?.repoUrl ?? '');
  if (!repository) return null;
  const root = 'https://github.com/' + repository;
  const dir = githubLock?.skillPath ? githubSkillSubdirectory(githubLock.skillPath) : sparse?.subPath;
  const ref = commitSha(status?.remoteCommit) ? status.remoteCommit : sparse?.branch ?? 'HEAD';
  const segments = dir?.replace(/\\/g, '/').split('/').filter(Boolean) ?? [];
  const subdir = segments.length && !segments.some((segment) => segment === '.' || segment === '..')
    ? root + '/tree/' + encodeURIComponent(ref) + '/' + segments.map(encodeURIComponent).join('/')
    : root;
  const local = status?.localCommit ?? githubLock?.commit ?? sparse?.trackedCommit;
  const remote = status?.remoteCommit;
  const compare = status?.status === 'update-available' && commitSha(local) && commitSha(remote) && local !== remote
    ? root + '/compare/' + local + '...' + remote
    : undefined;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <ExternalAction href={subdir} label={t(lang, 'githubUpstream')} />
      {compare && <ExternalAction href={compare} label={t(lang, 'githubCompare')} />}
    </div>
  );
}
