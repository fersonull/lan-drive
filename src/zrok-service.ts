import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import EventEmitter from 'node:events';

export type ZrokState = 'disabled' | 'starting' | 'connected' | 'reconnecting' | 'error';

export interface ZrokStatusSnapshot {
  enabled: boolean;
  state: ZrokState;
  name: string;
  remoteUrl: string | null;
  lastError: string | null;
}

const URL_REGEX =
  /https:\/\/[a-zA-Z0-9._-]+\.shares?\.zrok\.io(?:\/[^\s"']*)?|https:\/\/[a-zA-Z0-9._-]+\.zrok\.io(?:\/[^\s"']*)?/;
const STALE_SHARE_REGEX = /in use by share '([a-zA-Z0-9]+)'/i;

export class ZrokManager extends EventEmitter {
  private readonly enabled: boolean;
  private readonly bin: string;
  private readonly name: string;
  private readonly targetUrl: string;
  private child: ChildProcess | null = null;
  private state: ZrokState = 'disabled';
  private remoteUrl: string | null = null;
  private lastError: string | null = null;
  private activeShareToken: string | null = null;
  private stopping = false;
  private backoffMs = 2000;
  private restartTimer: NodeJS.Timeout | null = null;
  private probeTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private consecutiveFailures = 0;

  constructor(options: { enabled: boolean; bin: string; name: string; port: number }) {
    super();
    this.enabled = options.enabled;
    this.bin = options.bin;
    this.name = options.name.trim();
    this.targetUrl = `http://127.0.0.1:${options.port}`;
  }

  getSnapshot(): ZrokStatusSnapshot {
    return {
      enabled: this.enabled,
      state: this.state,
      name: this.name,
      remoteUrl: this.remoteUrl,
      lastError: this.lastError,
    };
  }

  start(): void {
    if (!this.enabled) {
      this.state = 'disabled';
      return;
    }

    if (!this.name) {
      this.state = 'error';
      this.lastError =
        'ZROK_NAME is required when ZROK_ENABLED=true. Run setup.bat to reserve a persistent zrok2 name.';
      this.emit('update', this.getSnapshot());
      return;
    }

    this.stopping = false;
    this.state = 'starting';
    this.emit('update', this.getSnapshot());

    this.cleanupExistingShareForName()
      .catch(() => {})
      .finally(() => {
        if (!this.stopping) {
          this.launchProcess();
          this.startWatchdog();
        }
      });
  }

  private markConnected(url: string): void {
    const cleanUrl = url.replace(/\/+$/, '');
    this.consecutiveFailures = 0;
    if (this.remoteUrl !== cleanUrl || this.state !== 'connected') {
      this.remoteUrl = cleanUrl;
      this.state = 'connected';
      this.lastError = null;
      this.backoffMs = 2000;
      this.emit('connected', cleanUrl);
      this.emit('update', this.getSnapshot());
      this.findShareTokenForName()
        .then((token) => {
          if (token) this.activeShareToken = token;
        })
        .catch(() => {});
    }
  }

  private runZrokCommand(args: string[]): Promise<{ stdout: string; stderr: string; code: number | null }> {
    return new Promise((resolve) => {
      const proc = spawn(this.bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      proc.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      proc.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      proc.on('error', () => resolve({ stdout, stderr, code: -1 }));
      proc.on('exit', (code) => resolve({ stdout, stderr, code }));
    });
  }

  private async findShareTokenForName(): Promise<string | null> {
    const { stdout, code } = await this.runZrokCommand(['list', 'names', '--json']);
    if (code === 0 && stdout.trim()) {
      try {
        const parsed = JSON.parse(stdout) as Array<{
          name?: string;
          namespaceToken?: string;
          shareToken?: string;
        }>;
        const targetLower = this.name.toLowerCase();
        const match = parsed.find(
          (item) =>
            item.name?.toLowerCase() === targetLower &&
            (!item.namespaceToken || item.namespaceToken.toLowerCase() === 'public') &&
            typeof item.shareToken === 'string' &&
            item.shareToken.length > 0,
        );
        if (match?.shareToken) {
          return match.shareToken;
        }
        return null;
      } catch {
        // Fallback to text parsing
      }
    }

    const fallback = await this.runZrokCommand(['list', 'names']);
    const combined = `${fallback.stdout}\n${fallback.stderr}`;
    const targetLower = this.name.toLowerCase();

    for (const rawLine of combined.split(/\r?\n/)) {
      if (!rawLine.toLowerCase().includes(targetLower)) continue;
      const cells = rawLine
        .split(/[│|]/)
        .map((c) => c.trim())
        .filter(Boolean);
      if (cells.length >= 4 && cells[1].toLowerCase() === targetLower && cells[2].toLowerCase() === 'public') {
        const token = cells[3];
        if (token && token !== '-' && token !== '<none>' && /^[a-zA-Z0-9]+$/.test(token)) {
          return token;
        }
      }
    }
    return null;
  }

  private async cleanupExistingShareForName(): Promise<void> {
    const token = await this.findShareTokenForName();
    if (token) {
      await this.releaseStaleShare(token);
    }
  }

  private async releaseStaleShare(shareToken: string): Promise<void> {
    await this.runZrokCommand(['delete', 'share', shareToken]);
  }

  private async probeRemoteHealth(timeoutMs = 6000): Promise<boolean> {
    const expectedUrl = `https://${this.name}.shares.zrok.io`;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(`${expectedUrl}/api/health`, {
        headers: { skip_zrok_interstitial: 'true' },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) return false;
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('json')) return false;
      const data = (await res.json()) as { ok?: boolean };
      if (data.ok) {
        this.markConnected(expectedUrl);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  private scheduleInitialProbe(): void {
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    let attempts = 0;

    const tick = async () => {
      this.probeTimer = null;
      if (this.stopping || !this.child || this.state === 'connected') return;
      attempts += 1;
      const ok = await this.probeRemoteHealth(4000);
      if (ok) return;
      if (attempts < 15 && !this.stopping && this.child && !this.remoteUrl) {
        this.probeTimer = setTimeout(tick, 2000);
      }
    };

    this.probeTimer = setTimeout(tick, 2000);
  }

  // Periodic watchdog: detects silent zrok2 tunnel drops after sleep/wake or Wi-Fi changes
  // and cleanly recycles the zombie process + stale share.
  private startWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
    }
    this.watchdogTimer = setInterval(async () => {
      if (this.stopping || !this.child) return;
      const ok = await this.probeRemoteHealth(7000);
      if (ok) {
        this.consecutiveFailures = 0;
        return;
      }
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= 2) {
        this.consecutiveFailures = 0;
        console.warn('[zrok2] Watchdog: tunnel unresponsive — recycling share...');
        this.state = 'reconnecting';
        this.emit('update', this.getSnapshot());
        const zombie = this.child;
        this.child = null;
        if (zombie) {
          try {
            zombie.kill();
          } catch {
            // Ignore kill error
          }
        }
        await this.cleanupExistingShareForName().catch(() => {});
        if (!this.stopping) {
          this.launchProcess();
        }
      }
    }, 45_000);
    this.watchdogTimer.unref();
  }

  private launchProcess(): void {
    if (this.stopping) return;

    this.state = this.remoteUrl ? 'reconnecting' : 'starting';
    this.emit('update', this.getSnapshot());

    const args = [
      'share',
      'public',
      this.targetUrl,
      '--headless',
      '--force-local',
      '-v',
      '-n',
      `public:${this.name}`,
    ];

    const child = spawn(this.bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    let staleShareToken: string | null = null;

    this.scheduleInitialProbe();

    const handleOutput = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;

        const staleMatch = STALE_SHARE_REGEX.exec(line);
        if (staleMatch && staleMatch[1]) {
          staleShareToken = staleMatch[1];
        }

        const match = URL_REGEX.exec(line);
        if (match && match[0]) {
          this.markConnected(match[0]);
        } else if (/error|failed|unable|unauthorized/i.test(line) && !this.remoteUrl) {
          this.lastError = line;
        }
      }
    };

    child.stdout?.on('data', handleOutput);
    child.stderr?.on('data', handleOutput);

    child.on('error', (err) => {
      this.lastError = `Failed to start zrok2 (${this.bin}): ${err.message}`;
      this.state = 'error';
      this.emit('update', this.getSnapshot());
    });

    child.on('exit', (code) => {
      // Ignore exit event if watchdog already replaced this child
      if (this.child !== child) return;
      this.child = null;
      if (this.probeTimer) {
        clearTimeout(this.probeTimer);
        this.probeTimer = null;
      }
      if (this.stopping) return;

      this.state = 'reconnecting';
      if (code !== 0 && !this.lastError) {
        this.lastError = `zrok2 exited with code ${code ?? 'unknown'}`;
      }
      this.emit('update', this.getSnapshot());

      if (staleShareToken) {
        const tokenToDelete = staleShareToken;
        staleShareToken = null;
        this.releaseStaleShare(tokenToDelete).then(() => {
          if (!this.stopping) {
            this.launchProcess();
          }
        });
        return;
      }

      const delay = this.backoffMs;
      this.backoffMs = Math.min(this.backoffMs * 2, 30000);
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        this.cleanupExistingShareForName()
          .catch(() => {})
          .finally(() => {
            if (!this.stopping) this.launchProcess();
          });
      }, delay);
    });
  }

  stop(): void {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // Ignore kill errors on shutdown
      }
      this.child = null;
    }
    if (this.activeShareToken) {
      try {
        spawnSync(this.bin, ['delete', 'share', this.activeShareToken], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 4000,
        });
      } catch {
        // Ignore cleanup errors on exit
      }
      this.activeShareToken = null;
    }
  }
}
