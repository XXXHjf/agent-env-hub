import type {
  AppLanguage,
  AppSettings,
  BackupRecord,
  CustomToolConfig,
  ManagedSyncCandidate,
  MutationPreview,
  ManagedScope,
  RemoteCheckResult,
  SkillConflictInspectResult,
  SkillConflictResolveResult,
  SkillDocResponse,
  SkillInstallRequest,
  SnapshotData,
  SparseDiffResult,
  SparseSourcesMap,
} from '../../../shared/types';

export interface SnapshotResponse {
  fromCache: boolean;
  snapshot: SnapshotData;
}

async function parseError(res: Response, fallback: string): Promise<Error> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return new Error(body.error || `${fallback} (${res.status})`);
}

export async function fetchSnapshot(): Promise<SnapshotResponse> {
  const res = await fetch('/api/snapshot');
  if (!res.ok) throw await parseError(res, 'Failed to load snapshot');
  return res.json() as Promise<SnapshotResponse>;
}

export async function triggerRescan(): Promise<SnapshotResponse> {
  const res = await fetch('/api/scan', { method: 'POST' });
  if (!res.ok) throw await parseError(res, 'Rescan failed');
  return res.json() as Promise<SnapshotResponse>;
}

export async function upgradeTool(id: string, targetVersion?: string) {
  const res = await fetch('/api/actions/tool-upgrade', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, targetVersion }),
  });
  if (!res.ok) throw await parseError(res, 'Upgrade failed');
  return res.json() as Promise<{ snapshot: SnapshotData; targetVersion?: string; targetReached: boolean }>;
}

export async function changeDatabaseService(id: string, name: string, action: 'start' | 'stop' | 'restart') {
  const res = await fetch('/api/actions/database-service', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, name, action }),
  });
  if (!res.ok) throw await parseError(res, 'Service action failed');
  return (await res.json() as { snapshot: SnapshotData }).snapshot;
}

export async function saveSkillScope(id: string, scope: ManagedScope) {
  const res = await fetch(`/api/skills/${encodeURIComponent(id)}/scope`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(scope),
  });
  if (!res.ok) throw await parseError(res, 'Could not save skill scope');
  return res.json() as Promise<{ snapshot: SnapshotData; skillId: string }>;
}

export async function fetchSkillDoc(skillId: string): Promise<SkillDocResponse> {
  const res = await fetch(`/api/skills/${encodeURIComponent(skillId)}/doc`);
  if (!res.ok) throw await parseError(res, 'Failed to load SKILL.md');
  return res.json() as Promise<SkillDocResponse>;
}

export async function fetchSettings(): Promise<{ settings: AppSettings; effectiveProxy?: string }> {
  const res = await fetch('/api/settings');
  if (!res.ok) throw await parseError(res, 'Failed to load settings');
  return res.json() as Promise<{ settings: AppSettings; effectiveProxy?: string }>;
}

export async function saveSettings(
  next: Partial<AppSettings>,
): Promise<{ settings: AppSettings; effectiveProxy?: string }> {
  const res = await fetch('/api/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(next),
  });
  if (!res.ok) throw await parseError(res, 'Failed to save settings');
  return res.json() as Promise<{ settings: AppSettings; effectiveProxy?: string }>;
}

export async function fetchCustomTools(): Promise<CustomToolConfig[]> {
  const res = await fetch('/api/tools-config');
  if (!res.ok) throw await parseError(res, 'Failed to load custom tools');
  const data = (await res.json()) as { tools: CustomToolConfig[] };
  return data.tools;
}

export async function saveCustomTools(
  tools: CustomToolConfig[],
): Promise<{ tools: CustomToolConfig[]; snapshot?: SnapshotData }> {
  const res = await fetch('/api/tools-config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tools }),
  });
  if (!res.ok) throw await parseError(res, 'Failed to save custom tools');
  return res.json() as Promise<{ tools: CustomToolConfig[]; snapshot?: SnapshotData }>;
}

export async function fetchSparseSources(): Promise<SparseSourcesMap> {
  const res = await fetch('/api/sparse-sources');
  if (!res.ok) throw await parseError(res, 'Failed to load sparse mappings');
  const data = (await res.json()) as { sparseSources: SparseSourcesMap };
  return data.sparseSources;
}

export async function saveSparseSources(sparseSources: SparseSourcesMap): Promise<SparseSourcesMap> {
  const res = await fetch('/api/sparse-sources', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sparseSources }),
  });
  if (!res.ok) throw await parseError(res, 'Failed to save sparse mappings');
  const data = (await res.json()) as { sparseSources: SparseSourcesMap };
  return data.sparseSources;
}

export async function fetchBackups(): Promise<BackupRecord[]> {
  const res = await fetch('/api/backups');
  if (!res.ok) throw await parseError(res, 'Failed to load backups');
  const data = (await res.json()) as { backups: BackupRecord[] };
  return data.backups;
}

export async function checkRemoteUpdates(forceRefreshTools = false): Promise<RemoteCheckResult> {
  const res = await fetch('/api/updates/check', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ forceRefreshTools }),
  });
  if (!res.ok) throw await parseError(res, 'Remote check failed');
  return res.json() as Promise<RemoteCheckResult>;
}

export async function fetchSparseDiff(skillName: string): Promise<SparseDiffResult> {
  const res = await fetch('/api/actions/sparse/diff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skillName }),
  });
  if (!res.ok) throw await parseError(res, 'Failed to generate sparse diff');
  return res.json() as Promise<SparseDiffResult>;
}

export async function markSparseSynced(skillName: string, remoteCommit: string): Promise<{ commit: string }> {
  const res = await fetch('/api/actions/sparse/mark-synced', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skillName, remoteCommit }),
  });
  if (!res.ok) throw await parseError(res, 'Failed to mark skill as synced');
  return res.json();
}

export async function revealPath(kind: 'skill' | 'agent' | 'backup', id: string): Promise<{ demoMode?: boolean }> {
  const res = await fetch('/api/actions/reveal-path', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, id }),
  });
  if (!res.ok) throw await parseError(res, 'Failed to open directory');
  return res.json();
}

type NdjsonStreamResult = {
  code: number;
  error?: string;
  snapshot?: SnapshotData;
  syncCandidates?: ManagedSyncCandidate[];
};

async function readNdjsonStream(
  res: Response,
  onLine: (line: string) => void,
  unavailableMessage: string,
  endedEarlyMessage: string,
): Promise<NdjsonStreamResult> {
  if (!res.body) throw new Error(unavailableMessage);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  let result: NdjsonStreamResult | undefined;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        if (pending.trim()) {
          const event = JSON.parse(pending) as {
            line?: string;
            code?: number;
            error?: string;
            snapshot?: SnapshotData;
            syncCandidates?: ManagedSyncCandidate[];
          };
          if (typeof event.code === 'number') result = { ...event, code: event.code };
          else if (typeof event.line === 'string') onLine(event.line);
        }
        if (result) return result;
        throw new Error(endedEarlyMessage);
      }
      const lines = (pending + value).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line) as {
          line?: string;
          code?: number;
          error?: string;
          snapshot?: SnapshotData;
          syncCandidates?: ManagedSyncCandidate[];
        };
        if (typeof event.code === 'number') result = { ...event, code: event.code };
        else if (typeof event.line === 'string') onLine(event.line);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function runGlobalSkillUpdate(
  onLine: (line: string) => void,
  signal?: AbortSignal,
): Promise<NdjsonStreamResult> {
  const res = await fetch('/api/actions/skills-update/stream', {
    method: 'POST',
    signal,
  });
  if (!res.ok) throw await parseError(res, 'Failed to update global skills');
  return readNdjsonStream(
    res,
    onLine,
    'Update log stream is unavailable',
    'Update log ended before receiving the result',
  );
}

export async function inspectSkillConflict(
  skillName: string,
  keepPath?: string,
): Promise<SkillConflictInspectResult> {
  const res = await fetch('/api/actions/conflicts/inspect', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(keepPath ? { skillName, keepPath } : { skillName }),
  });
  if (!res.ok) throw await parseError(res, 'Failed to inspect skill conflict');
  return res.json() as Promise<SkillConflictInspectResult>;
}

export async function resolveSkillConflict(
  skillName: string,
  keepPath: string,
): Promise<{ ok: boolean; result: SkillConflictResolveResult; snapshot: SnapshotData }> {
  const res = await fetch('/api/actions/conflicts/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skillName, keepPath }),
  });
  if (!res.ok) throw await parseError(res, 'Failed to resolve skill conflict');
  return res.json() as Promise<{ ok: boolean; result: SkillConflictResolveResult; snapshot: SnapshotData }>;
}

export async function installSkill(
  request: SkillInstallRequest,
  onLine: (line: string) => void,
): Promise<{ code: number; error?: string; snapshot?: SnapshotData }> {
  const res = await fetch('/api/actions/skills-install/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!res.ok) throw await parseError(res, 'Failed to install skill');
  return readNdjsonStream(
    res,
    onLine,
    'Installation log is unavailable',
    'Installation log ended before receiving the result',
  );
}

export async function applySparseUpdate(skillName: string): Promise<{ snapshot?: SnapshotData }> {
  const res = await fetch('/api/actions/sparse/apply', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skillName }),
  });
  if (!res.ok) throw await parseError(res, 'Failed to apply sparse update');
  return res.json() as Promise<{ snapshot?: SnapshotData }>;
}

export async function runFixDiagnostic(
  diagnosticId: string,
  dryRun: boolean,
): Promise<{ preview: MutationPreview; snapshot: SnapshotData }> {
  const res = await fetch('/api/actions/fix-diagnostic', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diagnosticId, dryRun }),
  });
  if (!res.ok) throw await parseError(res, 'Fix diagnostic failed');
  return res.json() as Promise<{ preview: MutationPreview; snapshot: SnapshotData }>;
}

export async function runToggleSkillMount(
  skillId: string,
  agentId: string,
  enable: boolean,
  dryRun: boolean,
): Promise<{ preview: MutationPreview; snapshot: SnapshotData }> {
  const res = await fetch('/api/actions/toggle-skill-mount', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skillId, agentId, enable, dryRun }),
  });
  if (!res.ok) throw await parseError(res, 'Toggle skill mount failed');
  return res.json() as Promise<{ preview: MutationPreview; snapshot: SnapshotData }>;
}

export async function runTogglePlugin(
  agentId: string,
  pluginId: string,
  enabled: boolean,
  dryRun: boolean,
): Promise<{ preview: MutationPreview; snapshot: SnapshotData }> {
  const res = await fetch('/api/actions/toggle-plugin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agentId, pluginId, enabled, dryRun }),
  });
  if (!res.ok) throw await parseError(res, 'Toggle plugin failed');
  return res.json() as Promise<{ preview: MutationPreview; snapshot: SnapshotData }>;
}

export async function fetchExportText(format: 'markdown' | 'json', lang: AppLanguage): Promise<string> {
  const res = await fetch(`/api/export?format=${format}&lang=${lang}`);
  if (!res.ok) throw await parseError(res, 'Export failed');
  return res.text();
}
