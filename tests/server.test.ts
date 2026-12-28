import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/server.ts';

describe('LAN Drive Server Integration Tests', () => {
  let tmpDir: string;
  let dataDir: string;
  let filesDir: string;
  let server: http.Server;
  let baseUrl: string;
  let sessionCookie = '';

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lan-drive-test-'));
    dataDir = path.join(tmpDir, 'data');
    filesDir = path.join(tmpDir, 'files');
    await fs.mkdir(path.join(filesDir, 'nested'), { recursive: true });
    await fs.writeFile(path.join(filesDir, 'hello.txt'), 'Hello LAN Drive 1234567890!', 'utf8');
    await fs.writeFile(path.join(filesDir, 'nested', 'notes.md'), '# Nested Note', 'utf8');

    const bundle = createApp({
      port: 0,
      host: '127.0.0.1',
      serverName: 'TestLaptop',
      dataDir,
      zrokEnabled: false,
    });
    bundle.auth.setPassword('SuperSecretPass123');

    server = http.createServer(bundle.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('exposes CORS-enabled /api/health for the Servers directory page', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    const body = (await res.json()) as { ok: boolean; name: string };
    assert.equal(body.ok, true);
    assert.equal(body.name, 'TestLaptop');
  });

  it('serves PWA manifest and service worker with no-cache header', async () => {
    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    const manifest = (await manifestRes.json()) as { name: string; display: string };
    assert.equal(manifest.name, 'LAN Drive');
    assert.equal(manifest.display, 'standalone');

    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.match(String(swRes.headers.get('cache-control') || ''), /no-cache/);
  });

  it('rejects unauthenticated access to protected endpoints', async () => {
    const res = await fetch(`${baseUrl}/api/roots`);
    assert.equal(res.status, 401);
  });

  it('rejects wrong password and authenticates with correct password', async () => {
    const badRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    assert.equal(badRes.status, 401);

    const goodRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'SuperSecretPass123' }),
    });
    assert.equal(goodRes.status, 200);
    const setCookie = goodRes.headers.get('set-cookie') || '';
    assert.match(setCookie, /lan_drive_session=/);
    assert.match(setCookie, /HttpOnly/i);
    sessionCookie = setCookie.split(';')[0];
  });

  it('lists files and supports nested search', async () => {
    const listRes = await fetch(
      `${baseUrl}/api/files?path=${encodeURIComponent(filesDir)}&sort=name&order=asc`,
      { headers: { Cookie: sessionCookie } },
    );
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as { entries: Array<{ name: string; isDirectory: boolean }> };
    assert.equal(listData.entries.length, 2);
    assert.equal(listData.entries[0].name, 'nested');
    assert.equal(listData.entries[0].isDirectory, true);
    assert.equal(listData.entries[1].name, 'hello.txt');

    const searchRes = await fetch(
      `${baseUrl}/api/search?path=${encodeURIComponent(filesDir)}&q=NOTES`,
      { headers: { Cookie: sessionCookie } },
    );
    assert.equal(searchRes.status, 200);
    const searchData = (await searchRes.json()) as { results: Array<{ name: string }> };
    assert.equal(searchData.results.length, 1);
    assert.equal(searchData.results[0].name, 'notes.md');
  });

  it('downloads single files and supports HTTP Range requests for previews', async () => {
    const target = path.join(filesDir, 'hello.txt');
    const dlRes = await fetch(`${baseUrl}/api/download?path=${encodeURIComponent(target)}`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(dlRes.status, 200);
    assert.match(String(dlRes.headers.get('content-disposition') || ''), /^attachment;/);
    assert.equal(await dlRes.text(), 'Hello LAN Drive 1234567890!');

    const rangeRes = await fetch(`${baseUrl}/api/preview?path=${encodeURIComponent(target)}`, {
      headers: { Cookie: sessionCookie, Range: 'bytes=0-4' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(await rangeRes.text(), 'Hello');
  });

  it('streams folders as valid ZIP archives', async () => {
    const zipRes = await fetch(
      `${baseUrl}/api/download-zip?path=${encodeURIComponent(filesDir)}`,
      { headers: { Cookie: sessionCookie } },
    );
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const buf = Buffer.from(await zipRes.arrayBuffer());
    // ZIP local file header magic bytes: PK\x03\x04
    assert.equal(buf[0], 0x50);
    assert.equal(buf[1], 0x4b);
    assert.equal(buf[2], 0x03);
    assert.equal(buf[3], 0x04);
  });

  it('uploads files and auto-renames collisions without overwriting', async () => {
    const form1 = new FormData();
    form1.append('files', new Blob(['first-version'], { type: 'text/plain' }), 'upload.txt');
    const up1 = await fetch(`${baseUrl}/api/upload?path=${encodeURIComponent(filesDir)}`, {
      method: 'POST',
      headers: { Cookie: sessionCookie },
      body: form1,
    });
    assert.equal(up1.status, 201);
    const data1 = (await up1.json()) as { uploaded: Array<{ savedName: string }> };
    assert.equal(data1.uploaded[0].savedName, 'upload.txt');

    const form2 = new FormData();
    form2.append('files', new Blob(['second-version'], { type: 'text/plain' }), 'upload.txt');
    const up2 = await fetch(`${baseUrl}/api/upload?path=${encodeURIComponent(filesDir)}`, {
      method: 'POST',
      headers: { Cookie: sessionCookie },
      body: form2,
    });
    assert.equal(up2.status, 201);
    const data2 = (await up2.json()) as { uploaded: Array<{ savedName: string }> };
    assert.equal(data2.uploaded[0].savedName, 'upload (1).txt');

    assert.equal(await fs.readFile(path.join(filesDir, 'upload.txt'), 'utf8'), 'first-version');
    assert.equal(await fs.readFile(path.join(filesDir, 'upload (1).txt'), 'utf8'), 'second-version');
  });

  it('updates serverName and password remotely while preserving active session', async () => {
    const updateRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: {
        Cookie: sessionCookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        serverName: 'RenamedLaptop',
        currentPassword: 'SuperSecretPass123',
        newPassword: 'UpdatedPassword456',
      }),
    });
    assert.equal(updateRes.status, 200);
    const updateData = (await updateRes.json()) as { serverName: string; changed: string[] };
    assert.equal(updateData.serverName, 'RenamedLaptop');
    assert.ok(updateData.changed.includes('password'));

    // Current session stays valid after password change
    const settingsRes = await fetch(`${baseUrl}/api/settings`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(settingsRes.status, 200);
    const settingsData = (await settingsRes.json()) as { serverName: string };
    assert.equal(settingsData.serverName, 'RenamedLaptop');
  });

  it('supports cross-origin Vercel CORS preflight and Bearer token auth', async () => {
    const preflight = await fetch(`${baseUrl}/api/files`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://lan-drive.vercel.app',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization, skip_zrok_interstitial',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://lan-drive.vercel.app');
    assert.match(String(preflight.headers.get('access-control-allow-headers') || ''), /skip_zrok_interstitial/i);
    assert.match(String(preflight.headers.get('access-control-allow-headers') || ''), /Authorization/i);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'https://lan-drive.vercel.app',
        'Content-Type': 'application/json',
        skip_zrok_interstitial: 'true',
      },
      body: JSON.stringify({ password: 'UpdatedPassword456' }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = (await loginRes.json()) as { ok: boolean; token?: string };
    assert.equal(loginData.ok, true);
    assert.ok(loginData.token && loginData.token.length >= 32);

    const rootsRes = await fetch(`${baseUrl}/api/roots`, {
      headers: {
        Origin: 'https://lan-drive.vercel.app',
        Authorization: `Bearer ${loginData.token}`,
        skip_zrok_interstitial: 'true',
      },
    });
    assert.equal(rootsRes.status, 200);
    assert.equal(rootsRes.headers.get('access-control-allow-origin'), 'https://lan-drive.vercel.app');
  });

  it('invalidates session on logout', async () => {
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: sessionCookie },
    });
    assert.equal(logoutRes.status, 200);

    const afterRes = await fetch(`${baseUrl}/api/roots`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(afterRes.status, 401);
  });
});
