import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mime from 'mime-types';

export type PreviewType = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'none';

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: string;
  mimeType: string;
  previewType: PreviewType;
  accessible: boolean;
}

export interface RootShortcut {
  name: string;
  path: string;
  kind: 'quick' | 'drive';
}

export type SortField = 'name' | 'size' | 'modified';
export type SortOrder = 'asc' | 'desc';

const SKIP_SEARCH_DIRS = new Set([
  'system volume information',
  '$recycle.bin',
  '$windows.~bt',
  'windowsapps',
  'recovery',
]);

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.json',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.css',
  '.html',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.env',
  '.log',
  '.csv',
  '.py',
  '.ps1',
  '.bat',
  '.sh',
  '.sql',
  '.c',
  '.cpp',
  '.h',
  '.java',
  '.go',
  '.rs',
  '.lua',
  '.luau',
]);

export function detectPreviewType(fileName: string, mimeType: string): PreviewType {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType.startsWith('text/')) return 'text';
  const ext = path.extname(fileName).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  return 'none';
}

export async function listWindowsDrives(): Promise<RootShortcut[]> {
  if (process.platform !== 'win32') {
    return [{ name: 'Root (/)', path: '/', kind: 'drive' }];
  }

  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const checks: Array<RootShortcut | null> = await Promise.all(
    letters.map(async (letter): Promise<RootShortcut | null> => {
      const drivePath = `${letter}:\\`;
      try {
        await fs.access(drivePath);
        return { name: `Local Disk (${letter}:)`, path: drivePath, kind: 'drive' };
      } catch {
        return null;
      }
    }),
  );

  return checks.filter((item): item is RootShortcut => item !== null);
}

export async function listQuickAccessFolders(): Promise<RootShortcut[]> {
  const home = os.homedir();
  const candidates: Array<{ name: string; target: string }> = [
    { name: 'Home', target: home },
    { name: 'Desktop', target: path.join(home, 'Desktop') },
    { name: 'Documents', target: path.join(home, 'Documents') },
    { name: 'Downloads', target: path.join(home, 'Downloads') },
    { name: 'Pictures', target: path.join(home, 'Pictures') },
    { name: 'Videos', target: path.join(home, 'Videos') },
    { name: 'Music', target: path.join(home, 'Music') },
  ];

  const results: RootShortcut[] = [];
  for (const candidate of candidates) {
    try {
      const stat = await fs.stat(candidate.target);
      if (stat.isDirectory()) {
        results.push({ name: candidate.name, path: candidate.target, kind: 'quick' });
      }
    } catch {
      // Skip folders that do not exist on this machine
    }
  }
  return results;
}

export function resolveSafePath(inputPath: string): string {
  if (!inputPath || typeof inputPath !== 'string') {
    throw new Error('Path is required');
  }
  if (inputPath.includes('\0')) {
    throw new Error('Invalid path');
  }

  let normalized = inputPath.trim();
  if (/^[a-zA-Z]:$/.test(normalized)) {
    normalized = `${normalized}\\`;
  }

  const resolved = path.resolve(normalized);
  if (process.platform === 'win32') {
    if (!/^[a-zA-Z]:\\/.test(resolved)) {
      throw new Error('Path must be an absolute Windows drive path');
    }
  }

  return resolved;
}

export function getParentPath(targetPath: string): string | null {
  const parsed = path.parse(targetPath);
  if (parsed.root === targetPath) {
    return null;
  }
  return path.dirname(targetPath);
}

export async function listDirectory(
  dirPath: string,
  sortBy: SortField = 'name',
  sortOrder: SortOrder = 'asc',
): Promise<FileEntry[]> {
  const safePath = resolveSafePath(dirPath);
  const dirents = await fs.readdir(safePath, { withFileTypes: true });

  const entries: FileEntry[] = await Promise.all(
    dirents.map(async (dirent) => {
      const fullPath = path.join(safePath, dirent.name);
      try {
        const stat = await fs.stat(fullPath);
        const isDirectory = stat.isDirectory();
        const mimeType = isDirectory
          ? 'inode/directory'
          : String(mime.lookup(dirent.name) || 'application/octet-stream');
        return {
          name: dirent.name,
          path: fullPath,
          isDirectory,
          size: isDirectory ? 0 : stat.size,
          modifiedAt: stat.mtime.toISOString(),
          mimeType,
          previewType: isDirectory
            ? 'none'
            : detectPreviewType(dirent.name, mimeType),
          accessible: true,
        };
      } catch {
        return {
          name: dirent.name,
          path: fullPath,
          isDirectory: dirent.isDirectory(),
          size: 0,
          modifiedAt: new Date(0).toISOString(),
          mimeType: 'application/octet-stream',
          previewType: 'none',
          accessible: false,
        };
      }
    }),
  );

  const dirMultiplier = sortOrder === 'desc' ? -1 : 1;
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    if (sortBy === 'size') {
      const diff = a.size - b.size;
      if (diff !== 0) return diff * dirMultiplier;
    } else if (sortBy === 'modified') {
      const diff = a.modifiedAt.localeCompare(b.modifiedAt);
      if (diff !== 0) return diff * dirMultiplier;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) * dirMultiplier;
  });

  return entries;
}

export async function searchFiles(
  rootPath: string,
  query: string,
  maxResults: number,
  signal?: AbortSignal,
): Promise<{ results: FileEntry[]; truncated: boolean }> {
  const safeRoot = resolveSafePath(rootPath);
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return { results: [], truncated: false };
  }

  const results: FileEntry[] = [];
  const queue: string[] = [safeRoot];
  let truncated = false;
  let visitedDirs = 0;
  const maxVisitedDirs = 15000;

  while (queue.length > 0) {
    if (signal?.aborted) break;
    if (results.length >= maxResults || visitedDirs >= maxVisitedDirs) {
      truncated = true;
      break;
    }

    const currentDir = queue.shift()!;
    visitedDirs += 1;

    let dirents;
    try {
      dirents = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      if (signal?.aborted) break;
      const lowerName = dirent.name.toLowerCase();
      const fullPath = path.join(currentDir, dirent.name);

      if (dirent.isDirectory() && SKIP_SEARCH_DIRS.has(lowerName)) {
        continue;
      }

      if (lowerName.includes(needle)) {
        try {
          const stat = await fs.stat(fullPath);
          const isDirectory = stat.isDirectory();
          const mimeType = isDirectory
            ? 'inode/directory'
            : String(mime.lookup(dirent.name) || 'application/octet-stream');
          results.push({
            name: dirent.name,
            path: fullPath,
            isDirectory,
            size: isDirectory ? 0 : stat.size,
            modifiedAt: stat.mtime.toISOString(),
            mimeType,
            previewType: isDirectory
              ? 'none'
              : detectPreviewType(dirent.name, mimeType),
            accessible: true,
          });
        } catch {
          // Ignore entries we cannot stat
        }
        if (results.length >= maxResults) {
          truncated = true;
          break;
        }
      }

      if (dirent.isDirectory() && !dirent.isSymbolicLink()) {
        queue.push(fullPath);
      }
    }
  }

  return { results, truncated };
}
