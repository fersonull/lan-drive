import fs from 'node:fs';
import qrcode from 'qrcode-terminal';
import { loadConfig } from './config.ts';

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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function main(): void {
  const config = loadConfig();
  if (!fs.existsSync(config.runtimeFile)) {
    console.log('LAN Drive is not running.');
    process.exit(1);
  }

  const runtime = JSON.parse(fs.readFileSync(config.runtimeFile, 'utf8')) as RuntimeState;
  if (!runtime.pid || !isProcessAlive(runtime.pid)) {
    console.log('LAN Drive is not running (stale runtime file).');
    process.exit(1);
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
    console.log(` Remote: ${runtime.remoteUrl} (zrok2 persistent: ${runtime.zrokName})`);
  } else {
    console.log(` Remote: ${runtime.zrokState} (zrok2 name: ${runtime.zrokName || 'not set'})`);
  }
  console.log('==============================================');

  const qrTarget = runtime.remoteUrl || runtime.lanUrls[0] || `${runtime.protocol}://localhost:${runtime.port}`;
  console.log(`\nScan to open (${qrTarget}):\n`);
  qrcode.generate(qrTarget, { small: true });
}

main();
