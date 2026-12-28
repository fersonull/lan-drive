import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import qrcode from 'qrcode-terminal';
import { AuthService, saveStoredAuth } from './auth.ts';
import {
  ensureDataDir,
  loadConfig,
  PROJECT_ROOT,
  savePersistedSettings,
} from './config.ts';
import { runHeadlessUpdateCheck } from './update-service.ts';

interface RuntimeState {
  pid: number;
  serverName: string;
  port: number;
  protocol: 'http' | 'https';
  lanUrls: string[];
  remoteUrl: string | null;
  zrokName: string;
  zrokState: string;
  updatedAt: string;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readRuntime(runtimeFile: string): RuntimeState | null {
  if (!fs.existsSync(runtimeFile)) return null;
  try {
    return JSON.parse(fs.readFileSync(runtimeFile, 'utf8')) as RuntimeState;
  } catch {
    return null;
  }
}

function getRunningPid(pidFile: string): number | null {
  if (!fs.existsSync(pidFile)) return null;
  const raw = fs.readFileSync(pidFile, 'utf8').trim();
  const pid = Number.parseInt(raw, 10);
  if (!Number.isFinite(pid) || pid <= 0) return null;
  return isAlive(pid) ? pid : null;
}

function printHelp(): void {
  console.log(`
LAN Drive CLI — Global Host Administration

Usage:
  lan-drive <command> [args]

Commands:
  status                 Show live server status, LAN/Remote URLs, and QR code
  start                  Start LAN Drive + zrok2 tunnel in background
  stop                   Stop LAN Drive + zrok2 tunnel cleanly
  restart                Restart LAN Drive + zrok2 tunnel
  logs [--tail N]        Show recent server log lines (default: 40)
  password <new-pass>    Change login password (min 6 chars)
  name <display-name>    Change laptop display name
  update                 Run headless update check (remote config + git pull)
  firewall               Configure Private-network Windows Firewall rule (Admin)
  setup                  Run full from-scratch host setup
  uninstall              Uninstall LAN Drive (keeps Node.js and zrok2)
  help                   Show this help message
`);
}

async function cmdStatus(): Promise<void> {
  const config = loadConfig();
  const runtime = readRuntime(config.runtimeFile);
  if (!runtime || !runtime.pid || !isAlive(runtime.pid)) {
    console.log('LAN Drive is STOPPED.');
    console.log('Run `lan-drive start` to launch it.');
    process.exitCode = 1;
    return;
  }

  console.log('==============================================');
  console.log(` LAN Drive is RUNNING (${runtime.serverName})`);
  console.log(` PID: ${runtime.pid}`);
  console.log('----------------------------------------------');
  console.log(` Local:  ${runtime.protocol}://localhost:${runtime.port}`);
  for (const url of runtime.lanUrls) {
    console.log(` LAN:    ${url}`);
  }
  if (runtime.remoteUrl) {
    console.log(` Remote: ${runtime.remoteUrl} (zrok2: ${runtime.zrokName})`);
  } else {
    console.log(` Remote: ${runtime.zrokState} (zrok2: ${runtime.zrokName || 'not set'})`);
  }
  console.log('==============================================');

  const qrTarget =
    runtime.remoteUrl ||
    runtime.lanUrls[0] ||
    `${runtime.protocol}://localhost:${runtime.port}`;
  console.log(`\nScan to open (${qrTarget}):\n`);
  qrcode.generate(qrTarget, { small: true });
}

function cmdStop(): void {
  const config = loadConfig();
  const pid = getRunningPid(config.pidFile);
  if (!pid) {
    console.log('LAN Drive is not running.');
    if (fs.existsSync(config.pidFile)) {
      fs.unlinkSync(config.pidFile);
    }
    return;
  }

  console.log(`Stopping LAN Drive (PID ${pid}) and child zrok2 tunnel...`);
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Ignore
    }
  }
  if (fs.existsSync(config.pidFile)) {
    try {
      fs.unlinkSync(config.pidFile);
    } catch {
      // Ignore
    }
  }
  console.log('LAN Drive stopped.');
}

async function cmdStart(): Promise<void> {
  const config = loadConfig();
  const existing = getRunningPid(config.pidFile);
  if (existing) {
    console.log(`LAN Drive is already running (PID ${existing}).`);
    await cmdStatus();
    return;
  }

  if (process.platform === 'win32') {
    const vbsPath = path.join(PROJECT_ROOT, 'scripts', 'start-hidden.vbs');
    const child = spawn('wscript.exe', [vbsPath], {
      cwd: PROJECT_ROOT,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  } else {
    const child = spawn(process.execPath, [path.join(PROJECT_ROOT, 'src', 'server.ts')], {
      cwd: PROJECT_ROOT,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }

  console.log('Starting LAN Drive + persistent zrok2 tunnel...');
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const rt = readRuntime(config.runtimeFile);
    if (rt && rt.pid && isAlive(rt.pid) && (!config.zrokEnabled || rt.remoteUrl)) {
      await cmdStatus();
      return;
    }
  }

  await cmdStatus();
}

function cmdLogs(args: string[]): void {
  const config = loadConfig();
  const logPath = path.join(config.dataDir, 'server.log');
  if (!fs.existsSync(logPath)) {
    console.log(`No log file found at ${logPath}`);
    return;
  }

  let tail = 40;
  const tailIdx = args.indexOf('--tail');
  if (tailIdx >= 0 && args[tailIdx + 1]) {
    const parsed = Number.parseInt(args[tailIdx + 1], 10);
    if (Number.isFinite(parsed) && parsed > 0) tail = parsed;
  }

  const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/);
  console.log(lines.slice(-tail).join('\n'));
}

function cmdPassword(args: string[]): void {
  const newPass = (args[0] || '').trim();
  if (newPass.length < 6) {
    console.error('Usage: lan-drive password <new-password> (minimum 6 characters)');
    process.exit(1);
  }
  const config = loadConfig();
  ensureDataDir(config.dataDir);
  saveStoredAuth(config.authFile, newPass);
  console.log('Password updated. Run `lan-drive restart` if server is running.');
}

function cmdName(args: string[]): void {
  const newName = args.join(' ').trim();
  if (!newName) {
    console.error('Usage: lan-drive name <new-display-name>');
    process.exit(1);
  }
  const config = loadConfig();
  savePersistedSettings(config.settingsFile, { serverName: newName });
  console.log(`Display name set to "${newName}". Run \`lan-drive restart\` to apply immediately.`);
}

async function cmdUpdate(): Promise<void> {
  const config = loadConfig();
  const auth = new AuthService(config.authFile, config.sessionTtlMs);
  console.log('Running headless update check...');
  const res = await runHeadlessUpdateCheck(config, auth);
  for (const line of res.details) {
    console.log(`  - ${line}`);
  }
  if (res.codeUpdated) {
    console.log('Updates pulled. Run `lan-drive restart` to apply.');
  }
}

function runPsScript(scriptName: string, extraArgs: string[] = []): void {
  const scriptPath = path.join(PROJECT_ROOT, 'scripts', scriptName);
  const res = spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...extraArgs],
    { cwd: PROJECT_ROOT, stdio: 'inherit' },
  );
  process.exit(res.status ?? 0);
}

async function main(): Promise<void> {
  const [cmd = 'help', ...args] = process.argv.slice(2);
  switch (cmd.toLowerCase()) {
    case 'status':
      await cmdStatus();
      break;
    case 'start':
      await cmdStart();
      break;
    case 'stop':
      cmdStop();
      break;
    case 'restart':
      cmdStop();
      await new Promise((r) => setTimeout(r, 1200));
      await cmdStart();
      break;
    case 'logs':
      cmdLogs(args);
      break;
    case 'password':
      cmdPassword(args);
      break;
    case 'name':
      cmdName(args);
      break;
    case 'update':
      await cmdUpdate();
      break;
    case 'firewall': {
      const config = loadConfig();
      runPsScript('allow-firewall.ps1', ['-Port', String(config.port)]);
      break;
    }
    case 'setup':
      runPsScript('setup.ps1', args);
      break;
    case 'uninstall':
      runPsScript('uninstall.ps1', args);
      break;
    case 'help':
    case '-h':
    case '--help':
      printHelp();
      break;
    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error('CLI error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
