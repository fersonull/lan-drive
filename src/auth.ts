import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'lan_drive_session';

export interface StoredAuth {
  salt: string;
  hash: string;
  updatedAt: string;
}

interface SessionEntry {
  expiresAt: number;
}

interface RateLimitEntry {
  attempts: number;
  resetAt: number;
}

const MAX_FAILED_ATTEMPTS = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export function hashPassword(password: string): StoredAuth {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return {
    salt,
    hash: derived,
    updatedAt: new Date().toISOString(),
  };
}

export function verifyPassword(password: string, stored: StoredAuth): boolean {
  const derived = crypto.scryptSync(password, stored.salt, 64);
  const expected = Buffer.from(stored.hash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function saveStoredAuth(authFile: string, password: string): StoredAuth {
  fs.mkdirSync(path.dirname(authFile), { recursive: true });
  const record = hashPassword(password);
  fs.writeFileSync(authFile, JSON.stringify(record, null, 2), 'utf8');
  return record;
}

export function loadStoredAuth(authFile: string): StoredAuth | null {
  if (!fs.existsSync(authFile)) return null;
  try {
    const raw = fs.readFileSync(authFile, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredAuth>;
    if (typeof parsed.salt === 'string' && typeof parsed.hash === 'string') {
      return {
        salt: parsed.salt,
        hash: parsed.hash,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

export class AuthService {
  private readonly authFile: string;
  private readonly sessionTtlMs: number;
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly rateLimits = new Map<string, RateLimitEntry>();
  private cachedAuth: StoredAuth | null = null;

  constructor(authFile: string, sessionTtlMs: number) {
    this.authFile = authFile;
    this.sessionTtlMs = sessionTtlMs;
    this.cachedAuth = loadStoredAuth(authFile);
  }

  isConfigured(): boolean {
    if (!this.cachedAuth) {
      this.cachedAuth = loadStoredAuth(this.authFile);
    }
    return this.cachedAuth !== null;
  }

  setPassword(password: string, keepSessionToken?: string): void {
    this.cachedAuth = saveStoredAuth(this.authFile, password);
    const kept = keepSessionToken ? this.sessions.get(keepSessionToken) : undefined;
    this.sessions.clear();
    if (keepSessionToken && kept) {
      this.sessions.set(keepSessionToken, kept);
    }
  }

  setRawHash(salt: string, hash: string): void {
    fs.mkdirSync(path.dirname(this.authFile), { recursive: true });
    const record: StoredAuth = {
      salt,
      hash,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(this.authFile, JSON.stringify(record, null, 2), 'utf8');
    this.cachedAuth = record;
    this.sessions.clear();
  }

  private getClientIp(req: Request): string {
    return req.ip || req.socket.remoteAddress || 'unknown';
  }

  checkRateLimit(req: Request): { blocked: boolean; retryAfterSec: number } {
    const ip = this.getClientIp(req);
    const entry = this.rateLimits.get(ip);
    const now = Date.now();
    if (!entry) return { blocked: false, retryAfterSec: 0 };
    if (now >= entry.resetAt) {
      this.rateLimits.delete(ip);
      return { blocked: false, retryAfterSec: 0 };
    }
    if (entry.attempts >= MAX_FAILED_ATTEMPTS) {
      return {
        blocked: true,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      };
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  recordFailedAttempt(req: Request): void {
    const ip = this.getClientIp(req);
    const now = Date.now();
    const existing = this.rateLimits.get(ip);
    if (!existing || now >= existing.resetAt) {
      this.rateLimits.set(ip, {
        attempts: 1,
        resetAt: now + RATE_LIMIT_WINDOW_MS,
      });
    } else {
      existing.attempts += 1;
    }
  }

  clearFailedAttempts(req: Request): void {
    this.rateLimits.delete(this.getClientIp(req));
  }

  verify(password: string): boolean {
    if (!this.cachedAuth) {
      this.cachedAuth = loadStoredAuth(this.authFile);
    }
    if (!this.cachedAuth) return false;
    return verifyPassword(password, this.cachedAuth);
  }

  createSession(): string {
    this.pruneSessions();
    const token = crypto.randomBytes(32).toString('hex');
    this.sessions.set(token, { expiresAt: Date.now() + this.sessionTtlMs });
    return token;
  }

  validateSession(token: string | undefined): boolean {
    if (!token) return false;
    const entry = this.sessions.get(token);
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  revokeSession(token: string | undefined): void {
    if (token) {
      this.sessions.delete(token);
    }
  }

  private pruneSessions(): void {
    const now = Date.now();
    for (const [token, entry] of this.sessions.entries()) {
      if (now > entry.expiresAt) {
        this.sessions.delete(token);
      }
    }
  }

  extractToken(req: Request): string | undefined {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token) return token;
    }
    const cookies = parseCookies(req.headers.cookie);
    return cookies[SESSION_COOKIE_NAME];
  }

  isRequestAuthenticated(req: Request): boolean {
    return this.validateSession(this.extractToken(req));
  }

  setSessionCookie(req: Request, res: Response, token: string): void {
    const isSecure =
      req.secure ||
      String(req.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        ?.trim() === 'https';
    const maxAgeSec = Math.floor(this.sessionTtlMs / 1000);
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${maxAgeSec}`,
    ];
    if (isSecure) {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  clearSessionCookie(req: Request, res: Response): void {
    const isSecure =
      req.secure ||
      String(req.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        ?.trim() === 'https';
    const parts = [
      `${SESSION_COOKIE_NAME}=`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      'Max-Age=0',
    ];
    if (isSecure) {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    if (!this.isConfigured()) {
      res.status(503).json({
        error: 'Server password is not configured. Run setup.bat or npm run init-auth.',
      });
      return;
    }
    if (!this.isRequestAuthenticated(req)) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    next();
  };
}
