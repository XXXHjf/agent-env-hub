import fs from 'node:fs/promises';
import path from 'node:path';
import type { BackupRecord } from '../../shared/types.js';
import { getHomePaths } from './paths.js';

function formatStamp(d = new Date()): string {
  const p = (n: number, len = 2) => String(n).padStart(len, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
  );
}

function sanitizeLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'backup';
}

export async function createBackupDir(
  label: string,
  backupsDir = getHomePaths().backupsDir,
): Promise<{ id: string; dir: string; createdAt: string }> {
  const now = new Date();
  const id = `${formatStamp(now)}-${sanitizeLabel(label)}`;
  const dir = path.join(backupsDir, id);
  await fs.mkdir(dir, { recursive: true });
  return { id, dir, createdAt: now.toISOString() };
}

export async function backupFile(
  filePath: string,
  label: string,
  backupsDir = getHomePaths().backupsDir,
): Promise<BackupRecord> {
  const { id, dir, createdAt } = await createBackupDir(label, backupsDir);
  const fileName = path.basename(filePath);
  const dest = path.join(dir, fileName);
  const files: string[] = [];

  try {
    await fs.copyFile(filePath, dest);
    files.push(fileName);
  } catch {
    // Original file might not exist yet when creating new config
  }

  await fs.writeFile(
    path.join(dir, 'meta.json'),
    JSON.stringify({ id, label, createdAt, sources: [filePath], files }, null, 2),
    'utf8',
  );

  return { id, label, createdAt, path: dir, files };
}

export async function backupDirectory(
  dirPath: string,
  label: string,
  backupsDir = getHomePaths().backupsDir,
): Promise<BackupRecord> {
  const { id, dir, createdAt } = await createBackupDir(label, backupsDir);
  const dirName = path.basename(dirPath);
  const dest = path.join(dir, dirName);

  await fs.cp(dirPath, dest, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'meta.json'),
    JSON.stringify({ id, label, createdAt, sources: [dirPath], files: [dirName] }, null, 2),
    'utf8',
  );

  return { id, label, createdAt, path: dir, files: [dirName] };
}

export async function listBackups(
  backupsDir = getHomePaths().backupsDir,
  limit = 30,
): Promise<BackupRecord[]> {
  let entries;
  try {
    entries = await fs.readdir(backupsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const dirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .reverse()
    .slice(0, limit);

  const records: BackupRecord[] = [];
  for (const name of dirs) {
    const dir = path.join(backupsDir, name);
    try {
      const metaRaw = await fs.readFile(path.join(dir, 'meta.json'), 'utf8');
      const meta = JSON.parse(metaRaw) as {
        id?: string;
        label?: string;
        createdAt?: string;
        files?: string[];
      };
      records.push({
        id: meta.id ?? name,
        label: meta.label ?? name,
        createdAt: meta.createdAt ?? '',
        path: dir,
        files: Array.isArray(meta.files) ? meta.files : [],
      });
    } catch {
      records.push({
        id: name,
        label: name,
        createdAt: '',
        path: dir,
        files: [],
      });
    }
  }
  return records;
}
