import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isPathInside, normalizePathKey, type HomePaths } from '../core/paths.js';
import { scanSkillsDirectory, type ScannedSkillDirEntry } from '../scanners/skills/junctionResolver.js';

interface ManifestEntryObject {
  path: string;
  include_only?: string[];
  exclude?: string[];
  [key: string]: unknown;
}

interface ManifestDocument {
  entries?: unknown[];
  inherits?: unknown[];
  exclude?: unknown[];
  [key: string]: unknown;
}

function stripWinPrefix(p: string): string {
  return p.startsWith('\\\\?\\') ? p.slice(4) : p;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toStringSet(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set();
  return new Set(value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0));
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(dirPath: string): Promise<boolean> {
  try {
    return (await fs.stat(dirPath)).isDirectory();
  } catch {
    return false;
  }
}

async function writeAtomicText(filePath: string, content: string): Promise<void> {
  const temp = `${filePath}.${randomUUID()}`;
  try {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(temp, content, 'utf8');
    await fs.rename(temp, filePath);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

export function formatManifestPath(dirPath: string): string {
  return path.resolve(dirPath).replace(/\\/g, '/');
}

export function resolveManifestEntryPath(rawPath: string, configDir: string): string {
  return path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(configDir, rawPath);
}

/**
 * Parse ~/.gemini/config/skills.json and resolve declared one-level or include_only skills.
 */
export async function readAntigravityManifestSkills(
  paths: HomePaths,
): Promise<{ exists: boolean; entries: ScannedSkillDirEntry[] }> {
  let raw: string;
  try {
    raw = await fs.readFile(paths.antigravitySkillsManifestPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { exists: false, entries: [] };
    }
    return { exists: false, entries: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { exists: false, entries: [] };
  }
  if (!isPlainObject(parsed)) {
    return { exists: false, entries: [] };
  }

  const doc = parsed as ManifestDocument;
  const topLevelExclude = toStringSet(doc.exclude);
  const rawEntries = Array.isArray(doc.entries) ? doc.entries : [];
  const byKey = new Map<string, ScannedSkillDirEntry>();

  const addResolvedSkill = async (skillDir: string, folderName: string) => {
    try {
      if (!(await isDirectory(skillDir)) || !(await isFile(path.join(skillDir, 'SKILL.md')))) {
        return;
      }
      const real = stripWinPrefix(await fs.realpath(skillDir));
      const canonicalKey = normalizePathKey(real);
      if (byKey.has(canonicalKey)) return;
      byKey.set(canonicalKey, {
        folderName,
        entryPath: skillDir,
        canonicalPath: real,
        canonicalKey,
        mode: 'manifest',
        broken: false,
        isSystem: false,
      });
    } catch {
      // Ignore unreadable manifest targets
    }
  };

  for (const item of rawEntries) {
    if (!isPlainObject(item) || typeof item.path !== 'string' || !item.path.trim()) continue;
    const entryDir = resolveManifestEntryPath(item.path.trim(), paths.antigravityConfigDir);
    const hasIncludeOnly = Array.isArray(item.include_only);
    const includeOnly = hasIncludeOnly
      ? (item.include_only as unknown[]).filter((v): v is string => typeof v === 'string')
      : undefined;
    const includeOnlySet = includeOnly ? new Set(includeOnly.map((v) => v.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))) : undefined;
    const entryExclude = toStringSet(item.exclude);

    if (await isFile(path.join(entryDir, 'SKILL.md'))) {
      const folderName = path.basename(entryDir);
      const excluded = topLevelExclude.has(folderName) || entryExclude.has(folderName);
      const included = !includeOnlySet || includeOnlySet.has(folderName);
      if (!excluded && included) {
        await addResolvedSkill(entryDir, folderName);
      }
      continue;
    }

    if (!(await isDirectory(entryDir))) continue;

    if (includeOnly !== undefined) {
      for (const rawRel of includeOnly) {
        const cleanRel = rawRel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!cleanRel) continue;
        const segments = cleanRel.split('/');
        if (segments.some((seg) => !seg || seg === '.' || seg === '..')) continue;

        const skillDir = path.resolve(entryDir, ...segments);
        if (!isPathInside(skillDir, entryDir)) continue;

        const base = path.basename(skillDir);
        if (
          entryExclude.has(cleanRel)
          || entryExclude.has(base)
          || topLevelExclude.has(cleanRel)
          || topLevelExclude.has(base)
        ) {
          continue;
        }
        await addResolvedSkill(skillDir, base);
      }
      continue;
    }

    const scanned = await scanSkillsDirectory(entryDir);
    for (const scannedEntry of scanned) {
      if (scannedEntry.broken) continue;
      if (entryExclude.has(scannedEntry.folderName) || topLevelExclude.has(scannedEntry.folderName)) continue;
      if (!(await isFile(path.join(scannedEntry.canonicalPath, 'SKILL.md')))) continue;
      if (byKey.has(scannedEntry.canonicalKey)) continue;
      byKey.set(scannedEntry.canonicalKey, {
        ...scannedEntry,
        mode: 'manifest',
      });
    }
  }

  return {
    exists: true,
    entries: Array.from(byKey.values()).sort((a, b) => a.folderName.localeCompare(b.folderName)),
  };
}

/**
 * Sync the Hub-managed entry inside ~/.gemini/config/skills.json while preserving user entries, inherits, and exclude.
 */
export async function syncAntigravityManagedManifest(
  paths: HomePaths,
  skillNames: string[],
): Promise<{ changed: boolean; previousRaw: string | null }> {
  const included = [...new Set(skillNames)].sort((a, b) => a.localeCompare(b));

  let previousRaw: string | null = null;
  let doc: ManifestDocument = {};
  try {
    previousRaw = await fs.readFile(paths.antigravitySkillsManifestPath, 'utf8');
    const parsed = JSON.parse(previousRaw) as unknown;
    if (!isPlainObject(parsed) || (parsed.entries !== undefined && !Array.isArray(parsed.entries))) {
      throw new Error('skills.json must be a JSON object with an optional entries array.');
    }
    doc = parsed as ManifestDocument;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      previousRaw = null;
      doc = {};
    } else if (err instanceof SyntaxError) {
      throw new Error(`Invalid JSON in ${paths.antigravitySkillsManifestPath}: ${err.message}`);
    } else {
      throw err;
    }
  }

  const managedKeys = new Set<string>([normalizePathKey(paths.managedSkillsDir)]);
  try {
    managedKeys.add(normalizePathKey(await fs.realpath(paths.managedSkillsDir)));
  } catch {
    // Managed dir may not exist yet
  }

  const existingEntries = Array.isArray(doc.entries) ? doc.entries : [];
  const nextEntries: unknown[] = [];
  let insertIndex = -1;

  for (const entry of existingEntries) {
    if (isPlainObject(entry) && typeof entry.path === 'string' && entry.path.trim()) {
      const resolved = resolveManifestEntryPath(entry.path.trim(), paths.antigravityConfigDir);
      let matchesManaged = managedKeys.has(normalizePathKey(resolved));
      if (!matchesManaged) {
        try {
          matchesManaged = managedKeys.has(normalizePathKey(await fs.realpath(resolved)));
        } catch {
          // Ignore non-existent user path
        }
      }
      if (matchesManaged) {
        if (insertIndex === -1) insertIndex = nextEntries.length;
        continue;
      }
    }
    nextEntries.push(entry);
  }

  if (included.length > 0) {
    const managedEntry: ManifestEntryObject = {
      path: formatManifestPath(paths.managedSkillsDir),
      include_only: included,
    };
    if (insertIndex >= 0) {
      nextEntries.splice(insertIndex, 0, managedEntry);
    } else {
      nextEntries.push(managedEntry);
    }
  }

  const nextDoc: ManifestDocument = { ...doc };
  if (nextEntries.length > 0) {
    nextDoc.entries = nextEntries;
  } else {
    delete nextDoc.entries;
  }

  if (Object.keys(nextDoc).length === 0) {
    if (previousRaw === null) {
      return { changed: false, previousRaw: null };
    }
    await fs.rm(paths.antigravitySkillsManifestPath, { force: true });
    return { changed: true, previousRaw };
  }

  const nextRaw = `${JSON.stringify(nextDoc, null, 2)}\n`;
  if (nextRaw === previousRaw) {
    return { changed: false, previousRaw };
  }

  await writeAtomicText(paths.antigravitySkillsManifestPath, nextRaw);
  return { changed: true, previousRaw };
}

export async function restoreAntigravityManifest(
  paths: HomePaths,
  previousRaw: string | null,
): Promise<void> {
  if (previousRaw === null) {
    await fs.rm(paths.antigravitySkillsManifestPath, { force: true });
    return;
  }
  await writeAtomicText(paths.antigravitySkillsManifestPath, previousRaw);
}
