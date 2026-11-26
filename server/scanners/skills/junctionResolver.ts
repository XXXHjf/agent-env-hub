import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import type { AttachmentMode } from '../../../shared/types.js';
import { normalizePathKey } from '../../core/paths.js';

export interface ScannedSkillDirEntry {
  folderName: string;
  entryPath: string;
  canonicalPath: string;
  canonicalKey: string;
  mode: AttachmentMode;
  targetPath?: string;
  broken: boolean;
  isSystem: boolean;
}

export interface ParsedSkillMeta {
  displayName: string;
  description: string;
  hasSkillMd: boolean;
  fileCount: number;
  contentHash: string;
}

function stripWinPrefix(p: string): string {
  return p.startsWith('\\\\?\\') ? p.slice(4) : p;
}

export async function inspectSkillEntry(
  entryPath: string,
  folderName: string,
  isSystem = false,
): Promise<ScannedSkillDirEntry | null> {
  try {
    const lstat = await fs.lstat(entryPath);
    if (lstat.isSymbolicLink()) {
      let targetPath: string | undefined;
      try {
        const rawTarget = await fs.readlink(entryPath);
        targetPath = stripWinPrefix(
          path.isAbsolute(rawTarget) ? rawTarget : path.resolve(path.dirname(entryPath), rawTarget),
        );
      } catch {
        targetPath = undefined;
      }

      try {
        const real = stripWinPrefix(await fs.realpath(entryPath));
        const realStat = await fs.stat(real);
        if (!realStat.isDirectory()) return null;
        return {
          folderName,
          entryPath,
          canonicalPath: real,
          canonicalKey: normalizePathKey(real),
          mode: process.platform === 'win32' ? 'junction' : 'symlink',
          targetPath: targetPath ?? real,
          broken: false,
          isSystem,
        };
      } catch {
        const fallback = targetPath ?? entryPath;
        return {
          folderName,
          entryPath,
          canonicalPath: fallback,
          canonicalKey: normalizePathKey(fallback),
          mode: process.platform === 'win32' ? 'junction' : 'symlink',
          targetPath,
          broken: true,
          isSystem,
        };
      }
    }

    if (lstat.isDirectory()) {
      const real = stripWinPrefix(await fs.realpath(entryPath));
      return {
        folderName,
        entryPath,
        canonicalPath: real,
        canonicalKey: normalizePathKey(real),
        mode: 'directory',
        broken: false,
        isSystem,
      };
    }

    return null;
  } catch {
    return null;
  }
}

export async function scanSkillsDirectory(
  dirPath: string,
  options: { includeSystemSubdir?: boolean } = {},
): Promise<ScannedSkillDirEntry[]> {
  const results: ScannedSkillDirEntry[] = [];
  let dirents;
  try {
    dirents = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const dirent of dirents) {
    if (dirent.name === '.system' && options.includeSystemSubdir) {
      const systemDir = path.join(dirPath, '.system');
      try {
        const sysEntries = await fs.readdir(systemDir, { withFileTypes: true });
        for (const sysEntry of sysEntries) {
          if (sysEntry.name.startsWith('.')) continue;
          const inspected = await inspectSkillEntry(
            path.join(systemDir, sysEntry.name),
            sysEntry.name,
            true,
          );
          if (inspected) results.push(inspected);
        }
      } catch {
        // Ignore unreadable .system
      }
      continue;
    }

    if (dirent.name.startsWith('.')) continue;
    const inspected = await inspectSkillEntry(path.join(dirPath, dirent.name), dirent.name, false);
    if (inspected) results.push(inspected);
  }

  return results.sort((a, b) => a.folderName.localeCompare(b.folderName));
}

async function walkFilesForHash(rootDir: string, currentDir: string, acc: string[]): Promise<void> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '__pycache__') {
      continue;
    }
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await walkFilesForHash(rootDir, full, acc);
    } else if (entry.isFile()) {
      acc.push(full);
    }
  }
}

export async function readSkillMetadata(canonicalPath: string, fallbackName: string): Promise<ParsedSkillMeta> {
  const skillMdPath = path.join(canonicalPath, 'SKILL.md');
  let displayName = fallbackName;
  let description = '';
  let hasSkillMd = false;

  try {
    const raw = await fs.readFile(skillMdPath, 'utf8');
    hasSkillMd = true;
    const parsed = matter(raw);
    if (typeof parsed.data.name === 'string' && parsed.data.name.trim()) {
      displayName = parsed.data.name.trim();
    }
    if (typeof parsed.data.description === 'string' && parsed.data.description.trim()) {
      description = parsed.data.description.trim().replace(/\s+/g, ' ');
    }
  } catch {
    // Missing or unreadable SKILL.md
  }

  const hash = crypto.createHash('sha256');
  let fileCount = 0;
  try {
    const files: string[] = [];
    await walkFilesForHash(canonicalPath, canonicalPath, files);
    fileCount = files.length;
    for (const file of files) {
      const rel = path.relative(canonicalPath, file).replace(/\\/g, '/');
      hash.update(rel);
      hash.update('\0');
      const buf = await fs.readFile(file);
      hash.update(buf);
      hash.update('\0');
    }
  } catch {
    hash.update('unreadable');
  }

  return {
    displayName,
    description,
    hasSkillMd,
    fileCount,
    contentHash: hash.digest('hex').slice(0, 16),
  };
}

export async function readSkillDocument(canonicalPath: string): Promise<{
  skillMdPath: string;
  rawContent: string;
  bodyMarkdown: string;
  frontmatter: Record<string, unknown>;
} | null> {
  const skillMdPath = path.join(canonicalPath, 'SKILL.md');
  try {
    const rawContent = await fs.readFile(skillMdPath, 'utf8');
    const parsed = matter(rawContent);
    return {
      skillMdPath,
      rawContent,
      bodyMarkdown: parsed.content,
      frontmatter: (parsed.data ?? {}) as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}
