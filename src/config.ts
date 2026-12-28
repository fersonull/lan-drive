import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

export interface PersistedSettings {
  serverName?: string;
  autoUpdate?: boolean;
  remoteConfigUrl?: string;
  updatedAt?: string;
}

export interface AppConfig {
  port: number;
  host: string;
  serverName: string;
  sessionTtlMs: number;
  maxSearchResults: number;
  dataDir: string;
  authFile: string;
  settingsFile: string;
  runtimeFile: string;
  pidFile: string;
  publicDir: string;
  zrokEnabled: boolean;
  zrokBin: string;
  zrokName: string;
  autoUpdate: boolean;
  remoteConfigUrl: string;
  tlsCertPath: string;
  tlsKeyPath: string;
}

export function loadPersistedSettings(settingsFile: string): PersistedSettings {
  if (!fs.existsSync(settingsFile)) return {};
  try {
    const raw = fs.readFileSync(settingsFile, 'utf8');
    const parsed = JSON.parse(raw) as PersistedSettings;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function savePersistedSettings(
  settingsFile: string,
  patch: Partial<PersistedSettings>,
): PersistedSettings {
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const current = loadPersistedSettings(settingsFile);
  const next: PersistedSettings = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(settingsFile, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dataDir = overrides.dataDir ?? path.join(PROJECT_ROOT, 'data');
  const settingsFile = overrides.settingsFile ?? path.join(dataDir, 'settings.json');
  const saved = loadPersistedSettings(settingsFile);

  const port = overrides.port ?? Number(process.env.PORT || 8080);
  const host = overrides.host ?? (process.env.HOST || '0.0.0.0');
  const serverName =
    overrides.serverName ??
    (saved.serverName?.trim() ||
      process.env.SERVER_NAME?.trim() ||
      os.hostname() ||
      'LAN Drive');
  const ttlHours = Number(process.env.SESSION_TTL_HOURS || 12);
  const maxSearchResults =
    overrides.maxSearchResults ?? Number(process.env.MAX_SEARCH_RESULTS || 200);
  const zrokEnabled =
    overrides.zrokEnabled ??
    String(process.env.ZROK_ENABLED ?? 'true').toLowerCase() !== 'false';
  const zrokBin = overrides.zrokBin ?? (process.env.ZROK_BIN?.trim() || resolveDefaultZrokBin());
  const zrokName = overrides.zrokName ?? (process.env.ZROK_NAME?.trim() || '');
  const autoUpdate =
    overrides.autoUpdate ??
    (typeof saved.autoUpdate === 'boolean'
      ? saved.autoUpdate
      : String(process.env.AUTO_UPDATE ?? 'true').toLowerCase() !== 'false');
  const remoteConfigUrl =
    overrides.remoteConfigUrl ??
    (typeof saved.remoteConfigUrl === 'string'
      ? saved.remoteConfigUrl.trim()
      : process.env.REMOTE_CONFIG_URL?.trim() || '');

  return {
    port: Number.isFinite(port) && port >= 0 ? port : 8080,
    host,
    serverName,
    sessionTtlMs:
      (Number.isFinite(ttlHours) && ttlHours > 0 ? ttlHours : 12) * 3600 * 1000,
    maxSearchResults:
      Number.isFinite(maxSearchResults) && maxSearchResults > 0
        ? maxSearchResults
        : 200,
    dataDir,
    authFile: overrides.authFile ?? path.join(dataDir, 'auth.json'),
    settingsFile,
    runtimeFile: overrides.runtimeFile ?? path.join(dataDir, 'runtime.json'),
    pidFile: overrides.pidFile ?? path.join(dataDir, 'server.pid'),
    publicDir: overrides.publicDir ?? path.join(PROJECT_ROOT, 'public'),
    zrokEnabled,
    zrokBin,
    zrokName,
    autoUpdate,
    remoteConfigUrl,
    tlsCertPath:
      overrides.tlsCertPath ??
      (process.env.TLS_CERT?.trim() || path.join(PROJECT_ROOT, 'certs', 'cert.pem')),
    tlsKeyPath:
      overrides.tlsKeyPath ??
      (process.env.TLS_KEY?.trim() || path.join(PROJECT_ROOT, 'certs', 'key.pem')),
  };
}

function resolveDefaultZrokBin(): string {
  const defaultWinPath = 'C:\\zrok2\\zrok2.exe';
  if (fs.existsSync(defaultWinPath)) {
    return defaultWinPath;
  }
  return 'zrok2';
}

export function getLanUrls(port: number, protocol: 'http' | 'https' = 'http'): string[] {
  const interfaces = os.networkInterfaces();
  const urls: string[] = [];

  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        urls.push(`${protocol}://${info.address}:${port}`);
      }
    }
  }

  return urls;
}

export function ensureDataDir(dataDir: string): void {
  fs.mkdirSync(dataDir, { recursive: true });
}
