import type { AgentDetection } from '../../../shared/types';

const GUIDES: Record<string, { releases: string; command?: string }> = {
  antigravity: { releases: 'https://antigravity.google/changelog' },
  codex: { releases: 'https://github.com/openai/codex/releases', command: 'npm install -g @openai/codex@latest' },
  'claude-code': { releases: 'https://code.claude.com/docs/en/changelog', command: 'claude update' },
  cursor: { releases: 'https://cursor.com/docs/cli/changelog', command: 'agent update' },
  windsurf: { releases: 'https://windsurf.com/changelog' },
  'gemini-cli': { releases: 'https://github.com/google-gemini/gemini-cli/releases', command: 'npm install -g @google/gemini-cli@latest' },
  'github-copilot': { releases: 'https://github.com/github/copilot-cli/releases', command: 'copilot update' },
  opencode: { releases: 'https://github.com/anomalyco/opencode/releases', command: 'opencode upgrade' },
  hermes: { releases: 'https://github.com/NousResearch/hermes-agent/releases', command: 'hermes update' },
  workbuddy: { releases: 'https://www.codebuddy.cn/work/' },
  codebuddy: { releases: 'https://www.codebuddy.cn/docs/cli/troubleshooting', command: 'codebuddy update' },
  cline: { releases: 'https://github.com/cline/cline/releases' },
  'roo-code': { releases: 'https://github.com/RooCodeInc/Roo-Code/releases' },
  trae: { releases: 'https://www.trae.ai/changelog' },
  kiro: { releases: 'https://kiro.dev/changelog/cli/', command: 'kiro-cli update' },
  goose: { releases: 'https://github.com/block/goose/releases', command: 'goose update' },
  qoder: { releases: 'https://qoder.com/changelog?type=cli', command: 'qoder update' },
  openclaw: { releases: 'https://github.com/openclaw/openclaw/releases', command: 'openclaw update' },
  'factory-droid': { releases: 'https://docs.factory.ai/changelog' },
  augment: { releases: 'https://docs.augmentcode.com/cli/release-notes' },
};

export function getAgentGuidance(agent: AgentDetection, platform?: string) {
  const guide = GUIDES[agent.id];
  if (!guide || !agent.executablePath) return undefined;
  const bin = agent.executablePath.replace(/\\/g, '/').toLowerCase();
  if (agent.id === 'cursor' && /\/cursor(?:\.(?:exe|cmd|bat))?$/.test(bin)) {
    return {
      releases: 'https://cursor.com/changelog',
      command: platform === 'win32' ? 'winget upgrade --id Anysphere.Cursor -e' : undefined,
    };
  }
  if (agent.id === 'claude-code') {
    if (/\/(?:homebrew|caskroom)\//.test(bin)) return { ...guide, command: 'brew upgrade --cask claude-code' };
    if (bin.includes('/winget/')) return { ...guide, command: 'winget upgrade --id Anthropic.ClaudeCode -e' };
  }
  if (agent.id === 'codex') {
    if (/\/(?:homebrew|caskroom)\//.test(bin)) return { ...guide, command: 'brew upgrade --cask codex' };
    if (bin.includes('/winget/')) return { ...guide, command: 'winget upgrade --id OpenAI.Codex -e' };
    if (bin.includes('/windowsapps/openai.codex') || bin.includes('/local/openai/codex/')) {
      return { releases: 'https://developers.openai.com/codex/changelog', command: 'winget upgrade --id 9PLM9XGG6VKS -e --source msstore' };
    }
  }
  if (agent.id === 'gemini-cli' && /\/(?:homebrew|cellar)\//.test(bin)) {
    return { ...guide, command: 'brew upgrade gemini-cli' };
  }
  return guide;
}
