export type AgentId = 'antigravity' | 'claude-code' | 'codex' | (string & {});

export type AgentTier = 'tier1' | 'tier2';

export type AppLanguage = 'zh' | 'en';
export type ThemePreference = 'system' | 'light' | 'dark';
export type ProxyMode = 'auto' | 'direct' | 'custom';

export interface AppSettings {
  language: AppLanguage;
  theme: ThemePreference;
  proxyMode: ProxyMode;
  customProxyUrl: string;
  dismissedDiagnostics: string[];
  dismissedDiagnosticVersions?: Record<string, string>;
}

export interface CustomToolConfig {
  id: string;
  name: string;
  command: string;
  versionArgs: string[];
  category: EnvToolItem['category'];
  servicePattern?: string;
}

export interface SparseSourceConfig {
  repoUrl: string;
  branch: string;
  subPath: string;
  trackedCommit?: string;
  trackedTreeSha?: string;
  updatedAt?: string;
}

export type SparseSourcesMap = Record<string, SparseSourceConfig>;

export interface BackupRecord {
  id: string;
  label: string;
  createdAt: string;
  path: string;
  files: string[];
}

export interface SkillUpdateStatus {
  skillId: string;
  skillName: string;
  sourceKind: 'github' | 'sparse' | 'unmapped';
  status: 'up-to-date' | 'update-available' | 'unmapped' | 'error';
  localCommit?: string;
  remoteCommit?: string;
  checkedAt: string;
  error?: string;
}

export interface ToolLatestInfo {
  latestVersion?: string;
  outdated: boolean;
  source?: string;
  ltsTrack?: string;
}

export interface ToolGuidance {
  downloadUrl: string;
  releaseNotesUrl: string;
  command?: string;
  restartCommand?: string;
}

export interface SkillInstallRequest {
  mode: 'github' | 'sparse';
  repository: string;
  skill?: string;
  branch?: string;
  subPath?: string;
  agentIds: AgentId[];
}

export interface RemoteCheckResult {
  checkedAt: string;
  effectiveProxy?: string;
  skills: Record<string, SkillUpdateStatus>;
  toolLatest: Record<string, ToolLatestInfo>;
}

export interface MutationPreview {
  action: string;
  description: string;
  targetFiles: string[];
  backupDirPreview: string;
  diffText?: string;
}

export interface SparseDiffResult {
  skillName: string;
  repoUrl: string;
  branch: string;
  subPath: string;
  remoteCommit: string;
  changedFiles: Array<{ path: string; status: 'added' | 'modified' | 'removed' }>;
  unifiedDiff: string;
}

export interface AgentSummary {
  skillCount: number;
  systemSkillCount: number;
  pluginCount: number;
  enabledPluginCount: number;
  mcpCount: number;
}

export interface AgentDetection {
  id: AgentId;
  name: string;
  tier: AgentTier;
  installed: boolean;
  configDir: string;
  skillsDir: string;
  executablePath?: string;
  cliVersion?: string;
  summary: AgentSummary;
}

export type AttachmentMode = 'junction' | 'symlink' | 'directory' | 'native' | 'manifest';

export interface SkillAttachment {
  agentId: AgentId;
  agentName: string;
  mode: AttachmentMode;
  linkPath: string;
  targetPath?: string;
  broken: boolean;
  disabledByConfig?: boolean;
}

export interface SkillLockMeta {
  source: string;
  sourceType: 'github' | 'local' | 'unknown';
  sourceUrl?: string;
  commit?: string;
  skillPath?: string;
  skillFolderHash?: string;
  installMode?: 'copy';
  pluginName?: string;
  installedAt?: string;
  updatedAt?: string;
}

export type DiagnosticCode =
  | 'BROKEN_LINK'
  | 'DUPLICATE_NAME'
  | 'DIVERGENT_COPY'
  | 'CROSS_AGENT_LINK'
  | 'MANAGED_MOUNT_FAILED'
  | 'LOCK_ORPHAN'
  | 'UNTRACKED_IN_LOCK';

export interface DiagnosticIssue {
  id: string;
  code: DiagnosticCode;
  severity: 'error' | 'warning' | 'info';
  skillName: string;
  message: string;
  diagnosticParams?: Record<string, string | number>;
  paths: string[];
}

export type SkillScope = 'global' | 'partial' | 'exclusive' | 'system';

export type ManagedScope = { mode: 'global' } | { mode: 'selected'; agentIds: AgentId[] };

export interface SkillRecord {
  managedScope?: ManagedScope;
  id: string;
  name: string;
  displayName: string;
  description: string;
  canonicalPath: string;
  inSharedPool: boolean;
  scope: SkillScope;
  attachments: SkillAttachment[];
  lock?: SkillLockMeta;
  contentHash: string;
  hasSkillMd: boolean;
  fileCount: number;
  diagnostics: DiagnosticIssue[];
}

export interface SkillConflictCopy {
  skillId?: string;
  canonicalPath: string;
  locationKind: 'managed' | 'shared-pool' | 'agent-private' | 'external';
  locationLabel: string;
  isManaged: boolean;
  fileCount: number;
  contentHash: string;
  updatedAt?: string;
  hasSkillMd: boolean;
  attachments: Array<{
    agentId: AgentId;
    agentName: string;
    mode: AttachmentMode;
    linkPath: string;
  }>;
}

export interface SkillMountConflict {
  diagnosticId: string;
  agentId: AgentId;
  agentName: string;
  entryPath: string;
  entryKind: 'symlink' | 'directory';
  actualTarget?: string;
}

export interface SkillConflictDiff {
  fromPath: string;
  fromLabel: string;
  toPath: string;
  toLabel: string;
  changedFiles: Array<{ path: string; status: 'added' | 'modified' | 'removed' }>;
  unifiedDiff: string;
}

export interface SkillConflictInspectResult {
  skillName: string;
  hasManagedCopy: boolean;
  managedPath?: string;
  recommendedKeepPath: string;
  selectedKeepPath: string;
  copies: SkillConflictCopy[];
  mountConflicts: SkillMountConflict[];
  diffs: SkillConflictDiff[];
  backupDirPreview: string;
}

export interface SkillConflictResolveResult {
  skillName: string;
  keptPath: string;
  removedPaths: string[];
  relinkedPaths: string[];
  backupPaths: string[];
}

export interface ManagedSyncCandidate {
  skillName: string;
  managedPath: string;
  externalPath: string;
  hasContentDiff: boolean;
  managedUpdatedAt?: string;
  externalUpdatedAt?: string;
}

export interface AgentSkillEntry {
  id: string;
  name: string;
  displayName: string;
  description: string;
  entryPath: string;
  canonicalPath: string;
  mode: AttachmentMode;
  broken: boolean;
  isSystem: boolean;
  sharedWithAgents: AgentId[];
  disabledByConfig?: boolean;
}

export interface PluginItem {
  id: string;
  name: string;
  source?: string;
  enabled: boolean;
  version?: string;
  installPath?: string;
  installedAt?: string;
  lastUpdated?: string;
  gitCommitSha?: string;
  cachedVersions?: string[];
}

export interface PluginCacheEntry {
  marketplace: string;
  name: string;
  versions: string[];
}

export interface McpServerItem {
  name: string;
  transport: 'stdio' | 'http' | 'unknown';
  command?: string;
  url?: string;
  enabled: boolean;
  sourceFile: string;
}

export interface AgentDetail {
  id: AgentId;
  name: string;
  tier: AgentTier;
  configDir: string;
  skillsDir: string;
  supportsSkillMountToggle: boolean;
  supportsPluginToggle: boolean;
  skills: AgentSkillEntry[];
  systemSkills: AgentSkillEntry[];
  disabledSharedSkills: Array<{ name: string; path?: string }>;
  plugins: PluginItem[];
  pluginCacheEntries: PluginCacheEntry[];
  mcpServers: McpServerItem[];
  configFilesRead: string[];
}

export interface WindowsServiceStatus {
  name: string;
  displayName: string;
  status: 'Running' | 'Stopped' | 'Other' | 'NotFound';
  rawStatus?: string;
  clientExecutablePath?: string;
}

export interface EnvToolItem {
  id: string;
  name: string;
  category: 'runtime' | 'toolchain' | 'database' | 'custom';
  command: string;
  installed: boolean;
  version?: string;
  executablePath?: string;
  service?: WindowsServiceStatus;
  latestVersion?: string;
  guidance?: ToolGuidance;
  probeMs: number;
}

export interface SnapshotData {
  schemaVersion: 1;
  scannedAt: string;
  scanDurationMs: number;
  hostname: string;
  homeDir: string;
  platform?: string;
  demoMode?: boolean;
  agents: AgentDetection[];
  agentDetails: Record<string, AgentDetail>;
  skills: SkillRecord[];
  diagnostics: DiagnosticIssue[];
  envTools: EnvToolItem[];
  localSourceSkills: string[];
}

export interface SkillDocResponse {
  id: string;
  name: string;
  canonicalPath: string;
  skillMdPath: string;
  rawContent: string;
  bodyMarkdown: string;
  frontmatter: Record<string, unknown>;
}
