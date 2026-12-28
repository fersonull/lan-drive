import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import archiver from 'archiver';
import Busboy from 'busboy';
import type { Request, Response } from 'express';
import mime from 'mime-types';
import { resolveSafePath } from './fs-service.ts';

function encodeContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const utf8Encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`;
}

export async function streamFileResponse(
  req: Request,
  res: Response,
  inputPath: string,
  inline: boolean,
): Promise<void> {
  const safePath = resolveSafePath(inputPath);
  const stat = await fsp.stat(safePath);
  if (!stat.isFile()) {
    res.status(400).json({ error: 'Target path is not a file' });
    return;
  }

  const fileName = path.basename(safePath);
  const contentType = String(mime.lookup(fileName) || 'application/octet-stream');
  const totalSize = stat.size;

  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader(
    'Content-Disposition',
    encodeContentDisposition(inline ? 'inline' : 'attachment', fileName),
  );

  const rangeHeader = req.headers.range;
  if (rangeHeader && totalSize > 0) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }

    const start = match[1] ? Number.parseInt(match[1], 10) : 0;
    const end = match[2] ? Number.parseInt(match[2], 10) : totalSize - 1;

    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }

    const clampedEnd = Math.min(end, totalSize - 1);
    const chunkSize = clampedEnd - start + 1;

    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${clampedEnd}/${totalSize}`);
    res.setHeader('Content-Length', String(chunkSize));

    const stream = fs.createReadStream(safePath, { start, end: clampedEnd });
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).end();
      } else {
        res.end();
      }
    });
    stream.pipe(res);
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', String(totalSize));
  const stream = fs.createReadStream(safePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).end();
    } else {
      res.end();
    }
  });
  stream.pipe(res);
}

async function appendDirectoryRecursive(
  archive: archiver.Archiver,
  dirPath: string,
  archivePrefix: string,
): Promise<void> {
  let dirents;
  try {
    dirents = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  if (dirents.length === 0) {
    archive.append('', { name: `${archivePrefix.replace(/\/?$/, '/')}` });
    return;
  }

  for (const dirent of dirents) {
    const fullPath = path.join(dirPath, dirent.name);
    const entryName = archivePrefix ? `${archivePrefix}/${dirent.name}` : dirent.name;
    try {
      const stat = await fsp.stat(fullPath);
      if (stat.isDirectory()) {
        if (!dirent.isSymbolicLink()) {
          await appendDirectoryRecursive(archive, fullPath, entryName);
        }
      } else if (stat.isFile()) {
        archive.file(fullPath, { name: entryName });
      }
    } catch {
      // Skip locked or unreadable system files gracefully
    }
  }
}

export async function streamZipResponse(
  res: Response,
  rawPaths: string[],
  zipName: string,
): Promise<void> {
  if (rawPaths.length === 0) {
    res.status(400).json({ error: 'No paths provided for ZIP archive' });
    return;
  }

  const resolvedItems: Array<{ fullPath: string; isDirectory: boolean; baseName: string }> = [];
  for (const raw of rawPaths) {
    const safePath = resolveSafePath(raw);
    const stat = await fsp.stat(safePath);
    const baseName = path.basename(safePath) || safePath.replace(/[^a-zA-Z0-9]/g, '');
    resolvedItems.push({
      fullPath: safePath,
      isDirectory: stat.isDirectory(),
      baseName,
    });
  }

  const safeZipName = zipName.endsWith('.zip') ? zipName : `${zipName}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', encodeContentDisposition('attachment', safeZipName));

  const archive = archiver('zip', { zlib: { level: 1 } });

  archive.on('warning', (err) => {
    if (err.code !== 'ENOENT') {
      console.warn('[zip warning]', err.message);
    }
  });

  archive.on('error', (err) => {
    console.error('[zip error]', err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to create ZIP archive' });
    } else {
      res.end();
    }
  });

  archive.pipe(res);

  const usedNames = new Set<string>();
  for (const item of resolvedItems) {
    let entryBase = item.baseName || 'item';
    let counter = 1;
    while (usedNames.has(entryBase.toLowerCase())) {
      entryBase = `${item.baseName} (${counter++})`;
    }
    usedNames.add(entryBase.toLowerCase());

    if (item.isDirectory) {
      await appendDirectoryRecursive(archive, item.fullPath, entryBase);
    } else {
      archive.file(item.fullPath, { name: entryBase });
    }
  }

  await archive.finalize();
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'upload.bin');
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/^\.+$/, 'upload.bin')
    .trim();
  return cleaned || 'upload.bin';
}

async function getUniqueFilePath(targetDir: string, fileName: string): Promise<string> {
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  let candidate = path.join(targetDir, fileName);
  let counter = 1;

  while (true) {
    try {
      await fsp.access(candidate);
      candidate = path.join(targetDir, `${stem} (${counter++})${ext}`);
    } catch {
      return candidate;
    }
  }
}

export async function handleMultipartUpload(
  req: Request,
  targetDirInput: string,
): Promise<Array<{ originalName: string; savedName: string; path: string; size: number }>> {
  const targetDir = resolveSafePath(targetDirInput);
  const stat = await fsp.stat(targetDir);
  if (!stat.isDirectory()) {
    throw new Error('Upload target must be a directory');
  }

  return await new Promise((resolve, reject) => {
    const uploaded: Array<{
      originalName: string;
      savedName: string;
      path: string;
      size: number;
    }> = [];
    const writePromises: Promise<void>[] = [];
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const busboy = Busboy({ headers: req.headers });

    busboy.on('file', (_fieldName, fileStream, info) => {
      // Pause stream synchronously before async filename resolution so no chunks are lost
      fileStream.pause();
      const originalName = info.filename || 'upload.bin';
      const safeName = sanitizeFilename(originalName);

      const writeTask = (async () => {
        const destPath = await getUniqueFilePath(targetDir, safeName);
        const outStream = fs.createWriteStream(destPath);
        let bytes = 0;

        await new Promise<void>((resWrite, rejWrite) => {
          const onOutErr = (err: Error) => {
            fileStream.unpipe(outStream);
            fileStream.resume(); // Drain remaining bytes so HTTP response isn't reset
            rejWrite(err);
          };
          fileStream.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
          });
          fileStream.on('error', rejWrite);
          outStream.on('error', onOutErr);
          outStream.on('finish', () => resWrite());
          fileStream.pipe(outStream);
          fileStream.resume();
        });

        uploaded.push({
          originalName,
          savedName: path.basename(destPath),
          path: destPath,
          size: bytes,
        });
      })();

      writePromises.push(writeTask);
    });

    busboy.on('error', (err: unknown) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    busboy.on('finish', () => {
      Promise.all(writePromises)
        .then(() => {
          if (!settled) {
            settled = true;
            resolve(uploaded);
          }
        })
        .catch((err) => fail(err instanceof Error ? err : new Error(String(err))));
    });

    req.pipe(busboy);
  });
}
