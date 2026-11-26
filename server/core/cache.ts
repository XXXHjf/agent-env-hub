import fs from 'node:fs/promises';
import path from 'node:path';
import type { SnapshotData } from '../../shared/types.js';
import { getHomePaths } from './paths.js';

export async function readCachedSnapshot(cacheFile = getHomePaths().cacheFile): Promise<SnapshotData | null> {
  try {
    const raw = await fs.readFile(cacheFile, 'utf8');
    const parsed = JSON.parse(raw) as SnapshotData;
    if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.skills)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function writeCachedSnapshot(
  snapshot: SnapshotData,
  cacheFile = getHomePaths().cacheFile,
): Promise<void> {
  await fs.mkdir(path.dirname(cacheFile), { recursive: true });
  const tmpFile = `${cacheFile}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(snapshot, null, 2), 'utf8');
  await fs.rename(tmpFile, cacheFile);
}
