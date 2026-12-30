import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { NextFunction, Request, Response } from 'express';
import { one } from './db.js';

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export type Role = 'owner' | 'builder' | 'operator' | 'auditor' | 'platform_admin';
export interface User { id: number; tenant_id: number | null; name: string; email: string; role: Role; tenant_name: string | null }

const APP_SECRET = process.env.APP_SECRET ?? '';
if (!APP_SECRET && process.env.NODE_ENV === 'production') throw new Error('APP_SECRET must be set');
const encKey = scryptSync(APP_SECRET || 'local-development-only', 'agentsphere-secrets', 32);

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const scryptAsync = promisify(scrypt) as (p: string, salt: string, len: number) => Promise<Buffer>;
export async function hashPassword(p: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await scryptAsync(p, salt, 64)).toString('hex')}`;
}
export async function checkPassword(p: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await scryptAsync(p, salt, 64), Buffer.from(hash, 'hex'));
}

/** AES-256-GCM. The tenant id is tied in, so one tenant's secret cannot be opened as another's. */
export function encrypt(text: string, tenantId: number) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', encKey, iv).setAAD(Buffer.from(String(tenantId)));
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function decrypt(data: string, tenantId: number) {
  const b = Buffer.from(data, 'base64');
  const d = createDecipheriv('aes-256-gcm', encKey, b.subarray(0, 12)).setAAD(Buffer.from(String(tenantId)));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

export async function newSession(userId: number) {
  const token = randomBytes(32).toString('base64url');
  await one(`INSERT INTO sessions VALUES ($1, $2, now() + interval '8 hours')`, [sha256(token), userId]);
  return token;
}

export function sessionToken(req: Request) {
  return /(?:^|;\s*)as_session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
}

declare global { namespace Express { interface Request { user?: User; id?: string } } }

/** Lets a request through only when the person is signed in with one of these roles. */
export const allow = (...roles: Role[]) => async (req: Request, _res: Response, next: NextFunction) => {
  const token = sessionToken(req);
  const row = token && await one(
    `SELECT u.id, u.tenant_id, u.name, u.email, u.role, t.name AS tenant_name, t.active
     FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN tenants t ON t.id = u.tenant_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`, [sha256(token)]);
  if (!row) throw new AppError(401, 'NOT_SIGNED_IN', 'Please sign in.');
  if (row.active === false) throw new AppError(403, 'SUSPENDED', 'This organization is suspended.');
  if (roles.length && !roles.includes(row.role)) throw new AppError(403, 'NOT_ALLOWED', 'Your role cannot do this.');
  const { active, ...user } = row;
  req.user = user;
  next();
};

const KEY_SHAPES = /\b(sk-[\w-]{12,}|ask_[\w-]{20,}|AKIA[A-Z0-9]{16}|ghp_\w{20,})/g;
/** Model output is untrusted: remove anything that looks like, or is, a secret. */
export function redact(text: string, known: string[] = []) {
  let out = text;
  for (const k of known) if (k.length >= 6) out = out.split(k).join('[hidden]');
  return out.replace(KEY_SHAPES, '[hidden]');
}
