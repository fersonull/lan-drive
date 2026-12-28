import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type Express, type Request, type Response } from 'express';
import qrcode from 'qrcode-terminal';
import { AuthService, parseCookies, SESSION_COOKIE_NAME } from './auth.ts';
import {
  ensureDataDir,
  getLanUrls,
  loadConfig,
  PROJECT_ROOT,
  savePersistedSettings,
  type AppConfig,
} from './config.ts';
import {
  getParentPath,
  listDirectory,
  listQuickAccessFolders,
  listWindowsDrives,
  resolveSafePath,
  searchFiles,
  type SortField,
  type SortOrder,
} from './fs-service.ts';
import {
  handleMultipartUpload,
  streamFileResponse,
  streamZipResponse,
} from './transfer-service.ts';
import { runHeadlessUpdateCheck, type UpdateCheckResult } from './update-service.ts';
import { ZrokManager } from './zrok-service.ts';

export interface ServerBundle {
  app: Express;
  config: AppConfig;
  auth: AuthService;
  zrok: ZrokManager;
  getRemoteUrl: () => string | null;
}

export function createApp(overrides: Partial<AppConfig> = {}): ServerBundle {
  const config = loadConfig(overrides);
  ensureDataDir(config.dataDir);

  const auth = new AuthService(config.authFile, config.sessionTtlMs);
  const zrok = new ZrokManager({
    enabled: config.zrokEnabled,
    bin: config.zrokBin,
    name: config.zrokName,
    port: config.port,
  });
  let lastUpdateCheck: UpdateCheckResult | null = null;

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  const getProtocol = (): 'http' | 'https' =>
    fs.existsSync(config.tlsCertPath) && fs.existsSync(config.tlsKeyPath) ? 'https' : 'http';

  const getRemoteUrl = (): string | null => zrok.getSnapshot().remoteUrl;

  // Global CORS middleware for /api/* so the Vercel-hosted PWA can operate
  // directly against the zrok2 tunnel without redirecting away from Vercel.
  app.use('/api', (req: Request, res: Response, next) => {
    const origin = req.headers.origin;
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    if (origin) {
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    const reqHeaders = req.headers['access-control-request-headers'];
    res.setHeader(
      'Access-Control-Allow-Headers',
      typeof reqHeaders === 'string' && reqHeaders.trim()
        ? reqHeaders
        : 'Content-Type, Authorization, skip_zrok_interstitial, Range',
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Disposition, Content-Range, Content-Length, Accept-Ranges',
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Lightweight health endpoint for the client-side Servers directory page
  app.get('/api/health', (_req: Request, res: Response) => {
    const snap = zrok.getSnapshot();
    res.json({
      ok: true,
      name: config.serverName,
      port: config.port,
      zrokName: snap.name || null,
      zrokState: snap.state,
      remoteUrl: snap.remoteUrl,
      lanUrls: getLanUrls(config.port, getProtocol()),
      timestamp: new Date().toISOString(),
    });
  });

  // Auth routes
  app.get('/api/auth/status', (req: Request, res: Response) => {
    const snap = zrok.getSnapshot();
    res.json({
      configured: auth.isConfigured(),
      authenticated: auth.isRequestAuthenticated(req),
      serverName: config.serverName,
      remoteUrl: snap.remoteUrl,
      zrokName: snap.name || null,
      zrokState: snap.state,
      lanUrls: getLanUrls(config.port, getProtocol()),
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    if (!auth.isConfigured()) {
      res.status(503).json({
        error: 'Server password is not configured. Run setup.bat or npm run init-auth.',
      });
      return;
    }

    const limit = auth.checkRateLimit(req);
    if (limit.blocked) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({
        error: `Too many failed attempts. Try again in ${limit.retryAfterSec}s.`,
      });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password || !auth.verify(password)) {
      auth.recordFailedAttempt(req);
      res.status(401).json({ error: 'Invalid password' });
      return;
    }

    auth.clearFailedAttempts(req);
    const token = auth.createSession();
    auth.setSessionCookie(req, res, token);
    res.json({ ok: true, serverName: config.serverName, token });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    auth.revokeSession(auth.extractToken(req));
    auth.clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Protected API routes
  app.get('/api/roots', auth.requireAuth, async (_req: Request, res: Response) => {
    try {
      const [quickAccess, drives] = await Promise.all([
        listQuickAccessFolders(),
        listWindowsDrives(),
      ]);
      const snap = zrok.getSnapshot();
      res.json({
        serverName: config.serverName,
        quickAccess,
        drives,
        lanUrls: getLanUrls(config.port, getProtocol()),
        remoteUrl: snap.remoteUrl,
        zrokName: snap.name || null,
        zrokState: snap.state,
      });
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/files', auth.requireAuth, async (req: Request, res: Response) => {
    try {
      const rawPath = String(req.query.path || '');
      const sortRaw = String(req.query.sort || 'name');
      const orderRaw = String(req.query.order || 'asc');

      const sortBy: SortField =
        sortRaw === 'size' || sortRaw === 'modified' ? sortRaw : 'name';
      const sortOrder: SortOrder = orderRaw === 'desc' ? 'desc' : 'asc';

      const safePath = resolveSafePath(rawPath);
      const entries = await listDirectory(safePath, sortBy, sortOrder);
      res.json({
        path: safePath,
        parent: getParentPath(safePath),
        entries,
      });
    } catch (err) {
      const status = isClientPathError(err) ? 400 : isAccessError(err) ? 403 : 404;
      res.status(status).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/search', auth.requireAuth, async (req: Request, res: Response) => {
    const rawPath = String(req.query.path || '');
    const query = String(req.query.q || '').trim();
    if (!query) {
      res.json({ path: rawPath, query: '', results: [], truncated: false });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => controller.abort());

    try {
      const safePath = resolveSafePath(rawPath);
      const { results, truncated } = await searchFiles(
        safePath,
        query,
        config.maxSearchResults,
        controller.signal,
      );
      if (!res.headersSent) {
        res.json({ path: safePath, query, results, truncated });
      }
    } catch (err) {
      if (!res.headersSent) {
        res.status(400).json({ error: getErrorMessage(err) });
      }
    }
  });

  app.get('/api/download', auth.requireAuth, async (req: Request, res: Response) => {
    try {
      const rawPath = String(req.query.path || '');
      await streamFileResponse(req, res, rawPath, false);
    } catch (err) {
      if (!res.headersSent) {
        res.status(400).json({ error: getErrorMessage(err) });
      }
    }
  });

  app.get('/api/preview', auth.requireAuth, async (req: Request, res: Response) => {
    try {
      const rawPath = String(req.query.path || '');
      await streamFileResponse(req, res, rawPath, true);
    } catch (err) {
      if (!res.headersSent) {
        res.status(400).json({ error: getErrorMessage(err) });
      }
    }
  });

  app.get('/api/download-zip', auth.requireAuth, async (req: Request, res: Response) => {
    try {
      const rawPath = String(req.query.path || '');
      const safePath = resolveSafePath(rawPath);
      const base = path.basename(safePath) || 'archive';
      await streamZipResponse(res, [safePath], `${base}.zip`);
    } catch (err) {
      if (!res.headersSent) {
        res.status(400).json({ error: getErrorMessage(err) });
      }
    }
  });

  app.post('/api/download-zip', auth.requireAuth, async (req: Request, res: Response) => {
    try {
      const paths = Array.isArray(req.body?.paths)
        ? req.body.paths.filter((p: unknown): p is string => typeof p === 'string')
        : [];
      const zipName =
        typeof req.body?.name === 'string' && req.body.name.trim()
          ? req.body.name.trim()
          : 'selected-files.zip';
      await streamZipResponse(res, paths, zipName);
    } catch (err) {
      if (!res.headersSent) {
        res.status(400).json({ error: getErrorMessage(err) });
      }
    }
  });

  app.post('/api/upload', auth.requireAuth, async (req: Request, res: Response) => {
    try {
      const targetDir = String(req.query.path || '');
      const files = await handleMultipartUpload(req, targetDir);
      res.status(201).json({ ok: true, uploaded: files });
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  // Remote Host Settings & Update Check API
  app.get('/api/settings', auth.requireAuth, (_req: Request, res: Response) => {
    res.json({
      serverName: config.serverName,
      port: config.port,
      zrokName: config.zrokName || null,
      autoUpdate: config.autoUpdate,
      remoteConfigUrl: config.remoteConfigUrl,
      lastUpdateCheck,
    });
  });

  app.post('/api/settings', auth.requireAuth, (req: Request, res: Response) => {
    const body = req.body ?? {};
    const changed: string[] = [];

    if (typeof body.serverName === 'string' && body.serverName.trim()) {
      config.serverName = body.serverName.trim();
      savePersistedSettings(config.settingsFile, { serverName: config.serverName });
      changed.push('serverName');
    }

    if (typeof body.autoUpdate === 'boolean') {
      config.autoUpdate = body.autoUpdate;
      savePersistedSettings(config.settingsFile, { autoUpdate: config.autoUpdate });
      changed.push('autoUpdate');
    }

    if (typeof body.remoteConfigUrl === 'string') {
      const trimmed = body.remoteConfigUrl.trim();
      if (trimmed && !/^https?:\/\//i.test(trimmed)) {
        res.status(400).json({ error: 'Remote config URL must start with http:// or https://' });
        return;
      }
      config.remoteConfigUrl = trimmed;
      savePersistedSettings(config.settingsFile, { remoteConfigUrl: trimmed });
      changed.push('remoteConfigUrl');
    }

    if (typeof body.newPassword === 'string' && body.newPassword.length > 0) {
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      if (!auth.verify(currentPassword)) {
        res.status(400).json({ error: 'Current password is incorrect' });
        return;
      }
      if (body.newPassword.length < 6) {
        res.status(400).json({ error: 'New password must be at least 6 characters' });
        return;
      }
      auth.setPassword(body.newPassword, auth.extractToken(req));
      changed.push('password');
    }

    res.json({
      ok: true,
      changed,
      serverName: config.serverName,
      autoUpdate: config.autoUpdate,
      remoteConfigUrl: config.remoteConfigUrl,
    });
  });

  app.post('/api/settings/check-update', auth.requireAuth, async (_req: Request, res: Response) => {
    try {
      lastUpdateCheck = await runHeadlessUpdateCheck(config, auth);
      res.json({
        ok: true,
        result: lastUpdateCheck,
        serverName: config.serverName,
      });
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  // Static PWA assets
  app.use(
    express.static(config.publicDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }),
  );

  // SPA fallback for client routes (Express 5 wildcard syntax)
  app.get('/{*splat}', (_req: Request, res: Response) => {
    res.sendFile(path.join(config.publicDir, 'index.html'));
  });

  return { app, config, auth, zrok, getRemoteUrl };
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function isClientPathError(err: unknown): boolean {
  const msg = getErrorMessage(err).toLowerCase();
  return msg.includes('path is required') || msg.includes('invalid path') || msg.includes('windows drive');
}

function isAccessError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code;
  return code === 'EACCES' || code === 'EPERM';
}

function writeRuntimeState(
  config: AppConfig,
  protocol: 'http' | 'https',
  zrok: ZrokManager,
): void {
  const snap = zrok.getSnapshot();
  const payload = {
    pid: process.pid,
    serverName: config.serverName,
    port: config.port,
    protocol,
    lanUrls: getLanUrls(config.port, protocol),
    remoteUrl: snap.remoteUrl,
    zrokName: snap.name,
    zrokState: snap.state,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(config.runtimeFile, JSON.stringify(payload, null, 2), 'utf8');
  fs.writeFileSync(config.pidFile, String(process.pid), 'utf8');
}

async function startServer(): Promise<void> {
  const { app, config, auth, zrok } = createApp();

  // Headless startup update check (remote config/credentials sync + git pull)
  if (!process.env.LAN_DRIVE_SKIP_UPDATE_CHECK) {
    try {
      const updateResult = await runHeadlessUpdateCheck(config, auth);
      if (updateResult.details.length > 0) {
        console.log(`[LAN Drive] Startup update check: ${updateResult.details.join(' | ')}`);
      }
      if (updateResult.codeUpdated) {
        console.log('[LAN Drive] Code updated from remote. Restarting server cleanly...');
        const respawn = spawn(process.execPath, [path.join(PROJECT_ROOT, 'src', 'server.ts')], {
          cwd: PROJECT_ROOT,
          detached: true,
          stdio: 'inherit',
          windowsHide: true,
          env: { ...process.env, LAN_DRIVE_SKIP_UPDATE_CHECK: '1' },
        });
        respawn.unref();
        process.exit(0);
      }
    } catch {
      // Never block server boot if offline
    }
  }

  if (!auth.isConfigured()) {
    console.warn(
      '[LAN Drive] Password is not set yet. Run setup.bat or `npm run init-auth` before logging in.',
    );
  }

  if (config.zrokEnabled && !config.zrokName) {
    console.error(
      '[LAN Drive] ERROR: ZROK_NAME is required when ZROK_ENABLED=true.\n' +
        'Run setup.bat to configure your persistent zrok2 name, or set ZROK_NAME in .env.',
    );
    process.exit(1);
  }

  const useTls =
    fs.existsSync(config.tlsCertPath) && fs.existsSync(config.tlsKeyPath);
  const protocol: 'http' | 'https' = useTls ? 'https' : 'http';

  const server = useTls
    ? https.createServer(
        {
          cert: fs.readFileSync(config.tlsCertPath),
          key: fs.readFileSync(config.tlsKeyPath),
        },
        app,
      )
    : http.createServer(app);

  server.listen(config.port, config.host, () => {
    const lanUrls = getLanUrls(config.port, protocol);
    writeRuntimeState(config, protocol, zrok);

    console.log('==============================================');
    console.log(` LAN Drive started: ${config.serverName}`);
    console.log(` Local:  ${protocol}://localhost:${config.port}`);
    for (const url of lanUrls) {
      console.log(` LAN:    ${url}`);
    }
    if (config.zrokEnabled) {
      console.log(` zrok2:  Connecting persistent share "public:${config.zrokName}"...`);
    }
    console.log('==============================================');

    if (lanUrls[0] && !config.zrokEnabled) {
      console.log(`\nScan to open on LAN (${lanUrls[0]}):\n`);
      qrcode.generate(lanUrls[0], { small: true });
    }

    zrok.on('update', () => {
      writeRuntimeState(config, protocol, zrok);
    });

    zrok.on('connected', (remoteUrl: string) => {
      console.log(`\n[zrok2] Remote HTTPS active: ${remoteUrl}`);
      console.log(`\nScan to open from anywhere (${remoteUrl}):\n`);
      qrcode.generate(remoteUrl, { small: true });
    });

    zrok.start();
  });

  const shutdown = () => {
    zrok.stop();
    try {
      if (fs.existsSync(config.pidFile)) fs.unlinkSync(config.pidFile);
    } catch {
      // Ignore cleanup errors
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('uncaughtException', (err) => {
    console.error('[LAN Drive] Uncaught exception (kept alive):', err.message);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[LAN Drive] Unhandled rejection (kept alive):', reason);
  });
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('[LAN Drive] Fatal startup error:', err);
    process.exit(1);
  });
}
