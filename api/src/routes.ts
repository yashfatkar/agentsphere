import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { audit, many, one, tx } from './db.js';
import { allow, AppError, checkPassword, encrypt, hashPassword, newSession, sessionToken, sha256 } from './security.js';
import { cancel, cost, decide, monthTokens, PLANS, startRun } from './engine.js';
import { indexFile, indexText, type IndexedDoc } from './gateway.js';
import { tenantTools, toolKeys } from './tools.js';

export const api = Router();
const Id = z.coerce.number().int().positive().max(2147483647);
const id = (req: Request) => {
  const r = Id.safeParse(req.params.id);
  if (!r.success) throw new AppError(404, 'NOT_FOUND', 'Not found.');
  return r.data;
};
const page = (req: Request) => ({ limit: 20, offset: (z.coerce.number().int().min(1).max(10000).catch(1).parse(req.query.page) - 1) * 20 });
const text = (max: number) => z.string().trim().min(1).max(max);
const tid = (req: Request) => req.user!.tenant_id!;
const missing = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found.`);
const Email = z.string().trim().toLowerCase().pipe(z.email().max(200));
const Password = z.string().min(8, 'Use at least 8 characters.').max(100);

const inOrg = allow('owner', 'builder', 'operator', 'auditor');
const canBuild = allow('owner', 'builder');
const canRun = allow('owner', 'builder', 'operator');
const canApprove = allow('owner', 'operator');
const ownerOnly = allow('owner');

// ---------- Sign in ----------
const loginLimit = rateLimit({ windowMs: 10 * 60_000, limit: process.env.NODE_ENV === 'test' ? 1000 : 30, standardHeaders: true, legacyHeaders: false, message: { error: { code: 'TOO_MANY', message: 'Too many tries. Wait 10 minutes.' } } });
const cookie = { httpOnly: true, sameSite: 'lax' as const, secure: process.env.COOKIE_SECURE === 'true', path: '/', maxAge: 8 * 3600_000 };
const DUMMY = hashPassword('nobody-has-this-password');

api.post('/auth/login', loginLimit, async (req, res) => {
  const b = z.object({ email: Email, password: z.string().max(100) }).parse(req.body);
  const u = await one('SELECT id, password_hash FROM users WHERE email = $1', [b.email]);
  const ok = await checkPassword(b.password, u?.password_hash ?? await DUMMY);
  if (!u || !ok) throw new AppError(401, 'BAD_LOGIN', 'Email or password is wrong.');
  res.cookie('as_session', await newSession(u.id), cookie).json({ ok: true });
});
api.post('/auth/register', loginLimit, async (req, res) => {
  const b = z.object({ organization: text(80), name: text(80), email: Email, password: Password }).parse(req.body);
  const hash = await hashPassword(b.password);
  const userId = await tx(async (c) => {
    const t = await one('INSERT INTO tenants (name) VALUES ($1) RETURNING id', [b.organization], c);
    const u = await one(`INSERT INTO users (tenant_id, name, email, password_hash, role) VALUES ($1,$2,$3,$4,'owner') RETURNING id`, [t.id, b.name, b.email, hash], c);
    await audit(t.id, b.name, 'organization.created', b.organization, c);
    return u.id;
  });
  res.status(201).cookie('as_session', await newSession(userId), cookie).json({ ok: true });
});
api.post('/auth/logout', async (req, res) => {
  const t = sessionToken(req);
  if (t) await one('DELETE FROM sessions WHERE token_hash = $1', [sha256(t)]);
  res.clearCookie('as_session', { path: '/' }).json({ ok: true });
});
api.get('/me', allow(), (req, res) => { res.json(req.user); });

// ---------- Dashboard ----------
api.get('/dashboard', inOrg, async (req, res) => {
  const t = tid(req);
  const counts = await one(`SELECT
    (SELECT count(*)::int FROM agents WHERE tenant_id = $1) AS agents,
    (SELECT count(*)::int FROM documents WHERE tenant_id = $1) AS documents,
    (SELECT count(*)::int FROM runs WHERE tenant_id = $1) AS runs,
    (SELECT count(*)::int FROM approvals WHERE tenant_id = $1 AND status = 'pending') AS waiting`, [t]);
  res.json({ ...counts, usage: await usage(t), recent: await many(RUN_LIST + ' ORDER BY r.id DESC LIMIT 5', [t]) });
});

// ---------- Agents and prompt versions ----------
const Agent = z.object({
  name: text(80), description: z.string().trim().max(300).default(''),
  provider: z.enum(['demo', 'demo-offline', 'openai']).default('demo'),
  max_steps: z.number().int().min(1).max(10).default(6),
  max_run_tokens: z.number().int().min(500).max(50000).default(8000),
  tools: z.array(z.enum(toolKeys as [string, ...string[]])).max(10).default([]).transform((t) => [...new Set(t)]),
});
api.get('/agents', inOrg, async (req, res) => {
  res.json(await many(`SELECT a.*, (SELECT count(*)::int FROM runs r WHERE r.agent_id = a.id) AS runs FROM agents a WHERE tenant_id = $1 ORDER BY id`, [tid(req)]));
});
api.post('/agents', canBuild, async (req, res) => {
  const b = Agent.extend({ prompt: text(4000) }).parse(req.body);
  const u = req.user!;
  res.status(201).json(await tx(async (c) => {
    const a = await one('INSERT INTO agents (tenant_id, name, description, provider, max_steps, max_run_tokens, tools) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [tid(req), b.name, b.description, b.provider, b.max_steps, b.max_run_tokens, b.tools], c);
    await one(`INSERT INTO prompt_versions (tenant_id, agent_id, version, body, note, created_by) VALUES ($1,$2,1,$3,'First version',$4)`, [tid(req), a.id, b.prompt, u.id], c);
    await audit(tid(req), u.name, 'agent.created', b.name, c);
    return a;
  }));
});
api.get('/agents/:id', inOrg, async (req, res) => {
  const a = await one('SELECT * FROM agents WHERE tenant_id = $1 AND id = $2', [tid(req), id(req)]);
  if (!a) throw missing('Agent');
  const versions = await many(`SELECT p.version, p.body, p.note, p.created_at, u.name AS created_by, q.name AS published_by FROM prompt_versions p
    JOIN users u ON u.id = p.created_by LEFT JOIN users q ON q.id = p.published_by WHERE p.agent_id = $1 ORDER BY version DESC`, [a.id]);
  res.json({ ...a, versions });
});
api.put('/agents/:id', canBuild, async (req, res) => {
  const b = Agent.parse(req.body);
  const a = await one('UPDATE agents SET name=$3, description=$4, provider=$5, max_steps=$6, max_run_tokens=$7, tools=$8 WHERE tenant_id=$1 AND id=$2 RETURNING *',
    [tid(req), id(req), b.name, b.description, b.provider, b.max_steps, b.max_run_tokens, b.tools]);
  if (!a) throw missing('Agent');
  await audit(tid(req), req.user!.name, 'agent.updated', `${b.name}, tools: ${b.tools.join(', ') || 'none'}`);
  res.json(a);
});
api.post('/agents/:id/versions', canBuild, async (req, res) => {
  const b = z.object({ body: text(4000), note: text(200) }).parse(req.body);
  const v = await tx(async (c) => {
    const a = await one('SELECT id, name FROM agents WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tid(req), id(req)], c);
    if (!a) throw missing('Agent');
    const row = await one(`INSERT INTO prompt_versions (tenant_id, agent_id, version, body, note, created_by)
      SELECT $1, $2, COALESCE(MAX(version),0)+1, $3, $4, $5 FROM prompt_versions WHERE agent_id = $2 RETURNING version`, [tid(req), a.id, b.body, b.note, req.user!.id], c);
    await audit(tid(req), req.user!.name, 'prompt.created', `${a.name} v${row.version}: ${b.note}`, c);
    return row;
  });
  res.status(201).json(v);
});
// Builders write prompts. Only the owner makes one live. Publishing an old version is a rollback.
api.post('/agents/:id/publish', ownerOnly, async (req, res) => {
  const { version } = z.object({ version: z.number().int().positive().max(100000) }).parse(req.body);
  await tx(async (c) => {
    const v = await one('UPDATE prompt_versions SET published_by = $4 WHERE tenant_id = $1 AND agent_id = $2 AND version = $3 RETURNING 1', [tid(req), id(req), version, req.user!.id], c);
    if (!v) throw missing('Prompt version');
    const a = await one('UPDATE agents SET live_version = $3 WHERE tenant_id = $1 AND id = $2 RETURNING name', [tid(req), id(req), version], c);
    await audit(tid(req), req.user!.name, 'prompt.published', `${a.name} v${version}`, c);
  });
  res.json({ ok: true });
});

// ---------- Tools ----------
api.get('/tools', inOrg, async (req, res) => { res.json(await tenantTools(tid(req))); });
api.put('/tools/:key', ownerOnly, async (req, res) => {
  const key = z.enum(toolKeys as [string, ...string[]]).parse(req.params.key);
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  await one('INSERT INTO tenant_tools VALUES ($1,$2,$3) ON CONFLICT (tenant_id, tool_key) DO UPDATE SET enabled = $3', [tid(req), key, enabled]);
  await audit(tid(req), req.user!.name, enabled ? 'tool.enabled' : 'tool.disabled', key);
  res.json({ ok: true });
});
api.get('/tool-actions', inOrg, async (req, res) => {
  res.json(await many('SELECT id, tool_key, payload, created_at FROM tool_actions WHERE tenant_id = $1 ORDER BY id DESC LIMIT 20', [tid(req)]));
});

// ---------- Knowledge ----------
export async function saveDocument(tenantId: number, name: string, d: IndexedDoc, existing?: number) {
  return tx(async (c) => {
    const flagged = d.chunks.filter((x) => x.flagged).length;
    const row = existing
      ? await one('UPDATE documents SET chunk_count=$3, flagged_count=$4, indexed_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING id', [tenantId, existing, d.chunks.length, flagged], c)
      : await one('INSERT INTO documents (tenant_id, name, body, chunk_count, flagged_count) VALUES ($1,$2,$3,$4,$5) RETURNING id', [tenantId, name, d.text, d.chunks.length, flagged], c);
    if (!row) throw missing('Document');
    await one('DELETE FROM chunks WHERE document_id = $1', [row.id], c);
    for (const [i, k] of d.chunks.entries())
      await one('INSERT INTO chunks (tenant_id, document_id, position, body, embedding, flagged) VALUES ($1,$2,$3,$4,$5,$6)', [tenantId, row.id, i, k.body, k.embedding, k.flagged], c);
    return { id: row.id as number, chunks: d.chunks.length, flagged };
  });
}
api.get('/documents', inOrg, async (req, res) => {
  res.json(await many('SELECT id, name, chunk_count, flagged_count, indexed_at, left(body, 200) AS preview FROM documents WHERE tenant_id = $1 ORDER BY id DESC', [tid(req)]));
});
api.post('/documents', canBuild, async (req, res) => {
  const b = z.object({ name: text(150), content_base64: z.base64().min(1).max(2_800_000) }).parse(req.body);
  const out = await saveDocument(tid(req), b.name, await indexFile(b.name, b.content_base64));
  await audit(tid(req), req.user!.name, 'document.added', b.name);
  res.status(201).json(out);
});
api.post('/documents/:id/reindex', canBuild, async (req, res) => {
  const d = await one('SELECT id, name, body FROM documents WHERE tenant_id = $1 AND id = $2', [tid(req), id(req)]);
  if (!d) throw missing('Document');
  res.json(await saveDocument(tid(req), d.name, await indexText(d.body), d.id));
});
api.delete('/documents/:id', canBuild, async (req, res) => {
  const d = await one('DELETE FROM documents WHERE tenant_id = $1 AND id = $2 RETURNING name', [tid(req), id(req)]);
  if (!d) throw missing('Document');
  await audit(tid(req), req.user!.name, 'document.deleted', d.name);
  res.json({ ok: true });
});

// ---------- Runs and approvals ----------
const RUN_LIST = `SELECT r.id, r.input, r.status, r.answer, r.error, r.started_by, r.prompt_version, r.created_at, r.finished_at, r.agent_id, a.name AS agent,
  (SELECT COALESCE(SUM(tokens),0)::int FROM usage_events e WHERE e.run_id = r.id) AS tokens FROM runs r JOIN agents a ON a.id = r.agent_id WHERE r.tenant_id = $1`;
async function getRun(tenantId: number, runId: number) {
  const r = await one(RUN_LIST + ' AND r.id = $2', [tenantId, runId]);
  if (!r) throw missing('Run');
  return { ...r, steps: await many(`SELECT id, kind, title, detail - 'forModel' AS detail, detail->'forModel' AS output, created_at FROM run_steps WHERE run_id = $1 ORDER BY id`, [runId]) };
}
const RunInput = z.object({ input: text(2000) });
const idemKey = (req: Request) => {
  const k = req.get('idempotency-key');
  if (k && k.length > 100) throw new AppError(400, 'BAD_KEY', 'Idempotency-Key is too long.');
  return k || null;
};
api.get('/runs', inOrg, async (req, res) => {
  const { limit, offset } = page(req);
  res.json(await many(RUN_LIST + ' ORDER BY r.id DESC LIMIT $2 OFFSET $3', [tid(req), limit, offset]));
});
api.post('/agents/:id/runs', canRun, async (req, res) => {
  const { input } = RunInput.parse(req.body);
  res.status(201).json(await getRun(tid(req), await startRun(tid(req), id(req), input, req.user!.name, idemKey(req))));
});
api.get('/runs/:id', inOrg, async (req, res) => { res.json(await getRun(tid(req), id(req))); });
api.post('/runs/:id/cancel', canRun, async (req, res) => {
  await cancel(tid(req), id(req), req.user!.name);
  res.json(await getRun(tid(req), id(req)));
});
api.get('/approvals', inOrg, async (req, res) => {
  res.json(await many(`SELECT p.id, p.run_id, p.tool_key, p.input, p.status, p.created_at, r.input AS request, a.name AS agent, u.name AS decided_by
    FROM approvals p JOIN runs r ON r.id = p.run_id JOIN agents a ON a.id = r.agent_id LEFT JOIN users u ON u.id = p.decided_by
    WHERE p.tenant_id = $1 ORDER BY (p.status = 'pending') DESC, p.id DESC LIMIT 50`, [tid(req)]));
});
api.post('/approvals/:id', canApprove, async (req, res) => {
  const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
  res.json(await getRun(tid(req), await decide(tid(req), id(req), approve, req.user!)));
});

// ---------- Usage and simulated billing ----------
async function usage(tenantId: number) {
  const t = await one('SELECT plan, spend_limit::float AS spend_limit FROM tenants WHERE id = $1', [tenantId]);
  const plan = PLANS[t.plan as keyof typeof PLANS];
  const tokens = await monthTokens(tenantId);
  return { plan: t.plan, tokens, token_limit: plan.tokens, spend: cost(tokens), spend_limit: t.spend_limit, plan_price: plan.price, bill: plan.price + cost(tokens) };
}
api.get('/usage', inOrg, async (req, res) => {
  const by_agent = await many(`SELECT a.name, SUM(e.tokens)::int AS tokens, count(DISTINCT r.id)::int AS runs FROM usage_events e JOIN runs r ON r.id = e.run_id JOIN agents a ON a.id = r.agent_id
    WHERE e.tenant_id = $1 AND e.created_at >= date_trunc('month', now()) GROUP BY a.id ORDER BY 2 DESC`, [tid(req)]);
  res.json({ ...await usage(tid(req)), by_agent, plans: PLANS });
});
api.put('/usage/settings', ownerOnly, async (req, res) => {
  const b = z.object({ plan: z.enum(['free', 'pro', 'business']), spend_limit: z.number().min(0).max(100000) }).parse(req.body);
  await one('UPDATE tenants SET plan = $2, spend_limit = $3 WHERE id = $1', [tid(req), b.plan, b.spend_limit]);
  await audit(tid(req), req.user!.name, 'plan.changed', `${b.plan}, spending limit Rs ${b.spend_limit}`);
  res.json(await usage(tid(req)));
});

// ---------- Team, secrets, API keys, audit ----------
api.get('/team', inOrg, async (req, res) => { res.json(await many('SELECT id, name, email, role FROM users WHERE tenant_id = $1 ORDER BY id', [tid(req)])); });
api.post('/team', ownerOnly, async (req, res) => {
  const b = z.object({ name: text(80), email: Email, password: Password, role: z.enum(['builder', 'operator', 'auditor']) }).parse(req.body);
  const u = await one('INSERT INTO users (tenant_id, name, email, password_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id, name, email, role', [tid(req), b.name, b.email, await hashPassword(b.password), b.role]);
  await audit(tid(req), req.user!.name, 'member.added', `${b.email} as ${b.role}`);
  res.status(201).json(u);
});
api.get('/secrets', ownerOnly, async (req, res) => { res.json(await many('SELECT name, hint, created_at FROM secrets WHERE tenant_id = $1 ORDER BY name', [tid(req)])); });
api.post('/secrets', ownerOnly, async (req, res) => {
  const b = z.object({ name: z.string().regex(/^[A-Z][A-Z0-9_]{1,49}$/, 'Use capital letters, like OPENAI_API_KEY.'), value: z.string().trim().min(8).max(500) }).parse(req.body);
  await one('INSERT INTO secrets (tenant_id, name, ciphertext, hint) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, name) DO UPDATE SET ciphertext = $3, hint = $4', [tid(req), b.name, encrypt(b.value, tid(req)), '••••' + b.value.slice(-2)]);
  await audit(tid(req), req.user!.name, 'secret.saved', b.name);
  res.status(201).json({ ok: true });
});
api.delete('/secrets/:name', ownerOnly, async (req, res) => {
  await one('DELETE FROM secrets WHERE tenant_id = $1 AND name = $2', [tid(req), req.params.name]);
  await audit(tid(req), req.user!.name, 'secret.deleted', String(req.params.name).slice(0, 50));
  res.json({ ok: true });
});
api.get('/keys', ownerOnly, async (req, res) => { res.json(await many('SELECT id, name, hint, scopes, revoked, created_at FROM api_keys WHERE tenant_id = $1 ORDER BY id DESC', [tid(req)])); });
api.post('/keys', ownerOnly, async (req, res) => {
  const b = z.object({ name: text(60), scopes: z.array(z.enum(['runs:write', 'runs:read'])).min(1).max(2) }).parse(req.body);
  const key = 'ask_' + randomBytes(24).toString('base64url');
  await one('INSERT INTO api_keys (tenant_id, name, key_hash, hint, scopes) VALUES ($1,$2,$3,$4,$5)', [tid(req), b.name, sha256(key), key.slice(0, 8) + '…', b.scopes]);
  await audit(tid(req), req.user!.name, 'key.created', b.name);
  res.status(201).json({ key });
});
api.post('/keys/:id/revoke', ownerOnly, async (req, res) => {
  const k = await one('UPDATE api_keys SET revoked = true WHERE tenant_id = $1 AND id = $2 RETURNING name', [tid(req), id(req)]);
  if (!k) throw missing('Key');
  await audit(tid(req), req.user!.name, 'key.revoked', k.name);
  res.json({ ok: true });
});
api.get('/audit', allow('owner', 'auditor'), async (req, res) => {
  const { limit, offset } = page(req);
  res.json(await many('SELECT id, actor, action, detail, created_at FROM audit_log WHERE tenant_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3', [tid(req), limit, offset]));
});

// ---------- Platform admin: sees organizations and totals, never their content ----------
const admin = allow('platform_admin');
api.get('/admin/tenants', admin, async (_req, res) => {
  res.json(await many(`SELECT t.id, t.name, t.plan, t.active, (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id) AS members, (SELECT count(*)::int FROM agents a WHERE a.tenant_id = t.id) AS agents,
    (SELECT COALESCE(SUM(tokens),0)::int FROM usage_events e WHERE e.tenant_id = t.id AND e.created_at >= date_trunc('month', now())) AS tokens FROM tenants t ORDER BY t.id`));
});
api.put('/admin/tenants/:id', admin, async (req, res) => {
  const { active } = z.object({ active: z.boolean() }).parse(req.body);
  const t = await one('UPDATE tenants SET active = $2 WHERE id = $1 RETURNING id, name', [id(req), active]);
  if (!t) throw missing('Organization');
  await audit(t.id, 'Platform admin', active ? 'organization.activated' : 'organization.suspended', t.name);
  res.json({ ok: true });
});

// ---------- For other programs: use an API key instead of signing in ----------
const withKey = (scope: string) => async (req: Request) => {
  const k = /^Bearer (ask_[\w-]+)$/.exec(req.get('authorization') ?? '')?.[1];
  const row = k && await one('SELECT k.tenant_id, k.name, k.scopes FROM api_keys k JOIN tenants t ON t.id = k.tenant_id WHERE key_hash = $1 AND NOT revoked AND t.active', [sha256(k)]);
  if (!row) throw new AppError(401, 'BAD_KEY', 'The API key is missing or not valid.');
  if (!row.scopes.includes(scope)) throw new AppError(403, 'SCOPE', `This key does not have the ${scope} permission.`);
  return row as { tenant_id: number; name: string };
};
api.post('/v1/agents/:id/runs', async (req, res) => {
  const k = await withKey('runs:write')(req);
  const { input } = RunInput.parse(req.body);
  const r = await getRun(k.tenant_id, await startRun(k.tenant_id, id(req), input, `API key: ${k.name}`, idemKey(req)));
  res.status(201).json({ id: r.id, status: r.status, answer: r.answer, error: r.error });
});
api.get('/v1/runs/:id', async (req, res) => {
  const k = await withKey('runs:read')(req);
  const r = await getRun(k.tenant_id, id(req));
  res.json({ id: r.id, status: r.status, answer: r.answer, error: r.error });
});
