import os from 'node:os';
import type { SnapshotData } from '../../shared/types.js';
import { writeCachedSnapshot } from '../core/cache.js';
import { getHomePaths, type HomePaths } from '../core/paths.js';
import { defaultAgentDetectors, probeAgentCliVersion, type AgentDetector } from './agents/detectors.js';
import { scanDevEnvironment } from './env/envScanner.js';
import { aggregateSkillsAndAgents } from './skills/aggregator.js';

export interface FullScanOptions {
  homeDir?: string;
  paths?: HomePaths;
  detectors?: AgentDetector[];
  skipEnv?: boolean;
  persistCache?: boolean;
}

export async function runFullScan(options: FullScanOptions = {}): Promise<SnapshotData> {
  const start = Date.now();
  const paths = options.paths ?? getHomePaths(options.homeDir);
  const detectors = options.detectors ?? defaultAgentDetectors;

  const [detectedAgents, envTools] = await Promise.all([
    Promise.all(detectors.map((d) => d.detect(paths))),
    options.skipEnv ? Promise.resolve([]) : scanDevEnvironment(paths.toolsConfigFile),
  ]);

  const aggregated = await aggregateSkillsAndAgents(paths, detectedAgents);
  await Promise.all(aggregated.agents.map(async (agent) => {
    if (agent.executablePath) agent.cliVersion = await probeAgentCliVersion(agent.executablePath);
  }));

  const snapshot: SnapshotData = {
    schemaVersion: 1,
    scannedAt: new Date().toISOString(),
    scanDurationMs: Date.now() - start,
    hostname: os.hostname(),
    homeDir: paths.homeDir,
    platform: process.platform,
    agents: aggregated.agents,
    agentDetails: aggregated.agentDetails,
    skills: aggregated.skills,
    diagnostics: aggregated.diagnostics,
    envTools,
    localSourceSkills: aggregated.localSourceSkills,
  };

  if (options.persistCache !== false) {
    await writeCachedSnapshot(snapshot, paths.cacheFile);
  }

  return snapshot;
}
