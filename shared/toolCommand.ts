import type { EnvToolItem, ToolLatestInfo } from './types.js';

export function usesLtsVersion(id: string): boolean {
  return id === 'node' || id === 'java' || id === 'mysql';
}

export function resolveToolCommand(tool: EnvToolItem, latest?: ToolLatestInfo) {
  const template = tool.guidance?.command;
  if (!template?.includes('{version}')) return tool.installed && usesLtsVersion(tool.id) ? undefined : template;
  const version = latest?.latestVersion;
  if (!version || (usesLtsVersion(tool.id) && !latest?.ltsTrack)) return undefined;
  const valid = tool.id === 'java' ? /^\d+(?:\.\d+)+\+\d+$/.test(version) : /^\d+(?:\.\d+)+$/.test(version);
  if (!valid) return undefined;
  const [major, minor] = version.split(/[.+]/);
  return template.replaceAll('{version}', version)
    .replaceAll('{line}', `${major}.${minor}`)
    .replaceAll('{major}', major)
    .replace('{assetVersion}', version.replace('+', '_'))
    .replace('{nodePackage}', latest?.ltsTrack ? 'OpenJS.NodeJS.LTS' : 'OpenJS.NodeJS');
}
