export function githubRepository(input: string): string | undefined {
  const slug = input.trim().replace(/^(?:https?:\/\/github\.com\/|git@github\.com:)/i, '')
    .replace(/\/$/, '').replace(/\.git$/i, '');
  return /^[a-z\d][a-z\d-]*\/[a-z\d_][a-z\d_.-]*$/i.test(slug) ? slug : undefined;
}

export function githubSkillSubdirectory(skillPath: string): string {
  return skillPath.replace(/\\/g, '/').replace(/(?:^|\/)SKILL\.md$/i, '');
}

export const SKILLS_CLI_AGENTS: Readonly<Record<string, string>> = {
  antigravity: 'antigravity',
  'claude-code': 'claude-code',
  codex: 'codex',
  cursor: 'cursor',
  windsurf: 'windsurf',
  'gemini-cli': 'gemini-cli',
  'github-copilot': 'github-copilot',
  opencode: 'opencode',
  hermes: 'hermes-agent',
  codebuddy: 'codebuddy',
  cline: 'cline',
  'roo-code': 'roo',
  trae: 'trae',
  kiro: 'kiro-cli',
  goose: 'goose',
  qoder: 'qoder',
  openclaw: 'openclaw',
  'factory-droid': 'droid',
  augment: 'augment',
};
