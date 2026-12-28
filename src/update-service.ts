import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthService } from './auth.ts';
import {
  PROJECT_ROOT,
  savePersistedSettings,
  type AppConfig,
} from './config.ts';

export interface UpdateCheckResult {
  checkedAt: string;
  configSynced: boolean;
  codeUpdated: boolean;
  details: string[];
}

interface RemoteConfigPayload {
  serverName?: string;
  password?: string;
  passwordSalt?: string;
  passwordHash?: string;
  autoUpdate?: boolean;
  hosts?: Record<
    string,
    {
      serverName?: string;
      password?: string;
      passwordSalt?: string;
      passwordHash?: string;
    }
  >;
}

function runHeadlessCmd(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 15000,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignore kill error
      }
      resolve({ stdout, stderr, code: -1 });
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code: -1 });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });
}

async function syncRemoteConfig(
  config: AppConfig,
  auth: AuthService,
): Promise<{ synced: boolean; notes: string[] }> {
  const url = config.remoteConfigUrl.trim();
  if (!url) return { synced: false, notes: [] };

  const notes: string[] = [];
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, {
      cache: 'no-store',
      headers: { skip_zrok_interstitial: 'true' },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) {
      notes.push(`Remote config returned HTTP ${res.status}`);
      return { synced: false, notes };
    }

    const payload = (await res.json()) as RemoteConfigPayload;
    const hostOverride =
      (config.zrokName && payload.hosts?.[config.zrokName]) ||
      payload.hosts?.[config.serverName] ||
      null;

    const targetName = hostOverride?.serverName ?? payload.serverName;
    const targetPassword = hostOverride?.password ?? payload.password;
    const targetSalt = hostOverride?.passwordSalt ?? payload.passwordSalt;
    const targetHash = hostOverride?.passwordHash ?? payload.passwordHash;

    let changed = false;

    if (typeof targetName === 'string' && targetName.trim() && targetName.trim() !== config.serverName) {
      config.serverName = targetName.trim();
      savePersistedSettings(config.settingsFile, { serverName: config.serverName });
      notes.push(`Synced serverName="${config.serverName}"`);
      changed = true;
    }

    if (typeof targetSalt === 'string' && typeof targetHash === 'string' && targetSalt && targetHash) {
      auth.setRawHash(targetSalt, targetHash);
      notes.push('Synced hashed credentials');
      changed = true;
    } else if (typeof targetPassword === 'string' && targetPassword.length >= 4) {
      if (!auth.verify(targetPassword)) {
        auth.setPassword(targetPassword);
        notes.push('Synced updated password');
        changed = true;
      }
    }

    if (typeof payload.autoUpdate === 'boolean' && payload.autoUpdate !== config.autoUpdate) {
      config.autoUpdate = payload.autoUpdate;
      savePersistedSettings(config.settingsFile, { autoUpdate: config.autoUpdate });
      changed = true;
    }

    if (!changed) {
      notes.push('Remote config already up to date');
    }
    return { synced: changed, notes };
  } catch (err) {
    notes.push(`Remote config check skipped: ${err instanceof Error ? err.message : String(err)}`);
    return { synced: false, notes };
  }
}

async function checkGitAutoUpdate(
  config: AppConfig,
): Promise<{ updated: boolean; notes: string[] }> {
  if (!config.autoUpdate) return { updated: false, notes: ['Git auto-update disabled'] };
  if (!fs.existsSync(path.join(PROJECT_ROOT, '.git'))) {
    return { updated: false, notes: ['Not a git checkout (skipped git pull)'] };
  }

  const notes: string[] = [];
  const fetchRes = await runHeadlessCmd('git', ['fetch', '--quiet'], PROJECT_ROOT, 10000);
  if (fetchRes.code !== 0) {
    notes.push('Git fetch skipped (offline or no remote)');
    return { updated: false, notes };
  }

  const countRes = await runHeadlessCmd(
    'git',
    ['rev-list', 'HEAD..@{u}', '--count'],
    PROJECT_ROOT,
    5000,
  );
  const behindCount = Number.parseInt(countRes.stdout.trim(), 10);
  if (countRes.code !== 0 || !Number.isFinite(behindCount) || behindCount <= 0) {
    notes.push('App code already up to date');
    return { updated: false, notes };
  }

  const beforePkg = fs.existsSync(path.join(PROJECT_ROOT, 'package.json'))
    ? fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')
    : '';

  const pullRes = await runHeadlessCmd('git', ['pull', '--ff-only'], PROJECT_ROOT, 15000);
  if (pullRes.code !== 0) {
    notes.push('Git pull skipped (local modifications present)');
    return { updated: false, notes };
  }

  notes.push(`Pulled ${behindCount} update(s) from git remote`);

  const afterPkg = fs.existsSync(path.join(PROJECT_ROOT, 'package.json'))
    ? fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')
    : '';
  if (beforePkg !== afterPkg) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    await runHeadlessCmd(npmCmd, ['install', '--omit=dev'], PROJECT_ROOT, 60000);
    notes.push('Updated npm dependencies');
  }

  return { updated: true, notes };
}

export async function runHeadlessUpdateCheck(
  config: AppConfig,
  auth: AuthService,
): Promise<UpdateCheckResult> {
  const [cfgRes, gitRes] = await Promise.all([
    syncRemoteConfig(config, auth),
    checkGitAutoUpdate(config),
  ]);

  return {
    checkedAt: new Date().toISOString(),
    configSynced: cfgRes.synced,
    codeUpdated: gitRes.updated,
    details: [...cfgRes.notes, ...gitRes.notes],
  };
}
