import { z } from 'zod';
import type pg from 'pg';
import { audit, many, one, tx, type Db } from './db.js';
import { AppError, decrypt, redact } from './security.js';
import { generate, type Message, type ModelReply } from './gateway.js';
import { isTool, runReadTool, tenantTools, TOOLS } from './tools.js';

export const PLANS = {
  free: { tokens: 20_000, price: 0 }, pro: { tokens: 200_000, price: 999 }, business: { tokens: 1_000_000, price: 4999 },
} as const;
export const RUPEES_PER_1000_TOKENS = 0.5;
export const cost = (tokens: number) => (tokens / 1000) * RUPEES_PER_1000_TOKENS;
const MAX_OUTPUT = 400;
const RUN_SECONDS = 90;

/** The only two shapes we accept from a model. Everything else is thrown away. */
const Reply = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tool'), tool: z.string().max(60), input: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('final'), text: z.string().min(1).max(8000) }),
]);

const step = (runId: number, kind: string, title: string, detail: unknown = {}, db?: Db) =>
  one('INSERT INTO run_steps (run_id, kind, title, detail) VALUES ($1,$2,$3,$4)', [runId, kind, title, JSON.stringify(detail)], db);

export async function monthTokens(tenantId: number, db?: Db) {
  const r = await one<{ n: number }>(
    `SELECT COALESCE(SUM(tokens),0)::int AS n FROM usage_events WHERE tenant_id = $1 AND created_at >= date_trunc('month', now())`, [tenantId], db);
  return r!.n;
}

/** Takes tokens out of the budget BEFORE the model is called, one run at a time per tenant,
 *  so two runs together can never go over the limit. */
async function reserve(tenantId: number, runId: number, tokens: number, runLimit: number) {
  return tx(async (c) => {
    const t = await one('SELECT plan, spend_limit::float AS spend_limit, active FROM tenants WHERE id = $1 FOR UPDATE', [tenantId], c);
    if (!t.active) throw new AppError(403, 'SUSPENDED', 'Stopped: this organization is suspended.');
    const used = await monthTokens(tenantId, c);
    if (used + tokens > PLANS[t.plan as keyof typeof PLANS].tokens) throw new AppError(429, 'PLAN_LIMIT', 'Stopped: the monthly token limit of your plan is reached.');
    if (cost(used + tokens) > t.spend_limit) throw new AppError(429, 'SPEND_LIMIT', 'Stopped: the monthly spending limit is reached.');
    const run = await one<{ n: number }>('SELECT COALESCE(SUM(tokens),0)::int AS n FROM usage_events WHERE run_id = $1', [runId], c);
    if (run!.n + tokens > runLimit) throw new AppError(429, 'RUN_LIMIT', 'Stopped: this run reached its own token limit.');
    return (await one<{ id: number }>('INSERT INTO usage_events (tenant_id, run_id, tokens) VALUES ($1,$2,$3) RETURNING id', [tenantId, runId, tokens], c))!.id;
  });
}
const settle = (id: number, tokens: number) => one('UPDATE usage_events SET tokens = $2, settled = true WHERE id = $1', [id, tokens]);

/** Do something only if the run is still running. Locking the row makes Cancel safe. */
async function ifRunning(runId: number, fn: (c: pg.PoolClient) => Promise<void>) {
  return tx(async (c) => {
    const r = await one(`SELECT 1 FROM runs WHERE id = $1 AND status = 'running' FOR UPDATE`, [runId], c);
    if (r) await fn(c);
    return !!r;
  });
}
const fail = (runId: number, message: string) => ifRunning(runId, async (c) => {
  await step(runId, 'error', message, {}, c);
  await one(`UPDATE runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [runId, message], c);
});

export async function startRun(tenantId: number, agentId: number, input: string, startedBy: string, key: string | null) {
  const agent = await one('SELECT live_version FROM agents WHERE tenant_id = $1 AND id = $2', [tenantId, agentId]);
  if (!agent) throw new AppError(404, 'NOT_FOUND', 'Agent not found.');
  if (!agent.live_version) throw new AppError(409, 'NO_LIVE_PROMPT', 'Publish a prompt version first.');
  const run = await one<{ id: number }>(
    `INSERT INTO runs (tenant_id, agent_id, prompt_version, started_by, input, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id`, [tenantId, agentId, agent.live_version, startedBy, input, key]);
  if (!run) {
    const old = await one('SELECT id, agent_id, input FROM runs WHERE tenant_id = $1 AND idempotency_key = $2', [tenantId, key]);
    if (old.agent_id !== agentId || old.input !== input) throw new AppError(409, 'KEY_REUSED', 'This Idempotency-Key was used for a different request.');
    return old.id as number;
  }
  await audit(tenantId, startedBy, 'run.started', `Run #${run.id}`);
  await drive(run.id);
  return run.id;
}

/** The agent loop: ask the model, check its answer, use a tool, repeat. Always has a last step. */
export async function drive(runId: number) {
  try {
    await loop(runId);
  } catch (e) {
    const known = e instanceof AppError;
    if (!known) console.error(JSON.stringify({ level: 'error', msg: 'run crashed', runId, error: String(e) }));
    await fail(runId, known ? e.message : 'Stopped: something went wrong inside the app.');
  }
}

async function loop(runId: number) {
  const deadline = Date.now() + RUN_SECONDS * 1000;
  for (;;) {
    const run = await one(
      `SELECT r.*, a.provider, a.max_steps, a.max_run_tokens, a.tools, p.body AS prompt FROM runs r
       JOIN agents a ON a.id = r.agent_id JOIN prompt_versions p ON p.agent_id = r.agent_id AND p.version = r.prompt_version
       WHERE r.id = $1`, [runId]);
    if (run.status !== 'running') return;
    const steps = await many('SELECT kind, title, detail FROM run_steps WHERE run_id = $1 ORDER BY id', [runId]);
    if (steps.filter((s) => s.kind === 'model').length >= run.max_steps) return void await fail(runId, `Stopped: the agent reached its limit of ${run.max_steps} steps.`);
    if (Date.now() > deadline) return void await fail(runId, 'Stopped: the run took too long.');

    const allTools = await tenantTools(run.tenant_id);
    const allowed = allTools.filter((t) => t.enabled && run.tools.includes(t.key));
    const messages: Message[] = [{ role: 'user', content: run.input }];
    for (const s of steps) if (s.detail.forModel) messages.push({ role: 'tool', tool: s.detail.tool ?? 'system', content: JSON.stringify(s.detail.forModel) });

    const secrets = await many('SELECT name, ciphertext FROM secrets WHERE tenant_id = $1', [run.tenant_id]);
    const plain = secrets.map((s) => ({ name: s.name as string, value: decrypt(s.ciphertext, run.tenant_id) }));

    // 1. Pay from the budget first, then call the model.
    const estimate = Math.ceil(Buffer.byteLength(run.prompt + JSON.stringify(messages) + JSON.stringify(allowed)) / 3) + 200 + MAX_OUTPUT;
    const usageId = await reserve(run.tenant_id, runId, estimate, run.max_run_tokens);
    let reply: ModelReply;
    try {
      reply = await generate({
        provider: run.provider, api_key: plain.find((s) => s.name === 'OPENAI_API_KEY')?.value,
        system: run.prompt, messages, tools: allowed.map(({ key, description, input_schema }) => ({ key, description, input_schema })), max_output_tokens: MAX_OUTPUT,
      });
    } catch (e) { await settle(usageId, 0); throw e; }
    await settle(usageId, reply.tokens);

    // 2. Do not trust the answer. Check its shape.
    let parsed: z.infer<typeof Reply> | undefined;
    try { parsed = Reply.safeParse(JSON.parse(reply.output)).data; } catch { /* not JSON */ }
    const meta = { provider: reply.provider_used, fallback: reply.fallback, tokens: reply.tokens };
    if (!parsed) {
      const again = steps.some((s) => s.detail.malformed);
      await step(runId, 'model', 'The model gave an answer we cannot read', { ...meta, malformed: true, forModel: { error: 'Reply with valid JSON only.' } });
      if (again) return void await fail(runId, 'Stopped: the model gave a broken answer twice.');
      continue;
    }
    if (parsed.type === 'final') {
      const answer = redact(parsed.text, plain.map((s) => s.value));
      await ifRunning(runId, async (c) => {
        await step(runId, 'model', 'The model wrote the final answer', meta, c);
        await one(`UPDATE runs SET status = 'completed', answer = $2, finished_at = now() WHERE id = $1`, [runId, answer], c);
      });
      return;
    }

    // 3. The model wants a tool. Check permission, then the input.
    const { tool, input } = parsed;
    await step(runId, 'model', `The model asked for: ${isTool(tool) ? TOOLS[tool].name : 'an unknown tool'}`, meta);
    if (!isTool(tool) || !allowed.some((t) => t.key === tool)) {
      await step(runId, 'blocked', 'Blocked: this agent may not use that tool', { tool, forModel: { error: 'This tool is not allowed.' } });
      await audit(run.tenant_id, 'agent', 'tool.blocked', `Run #${runId}: ${tool}`);
      continue;
    }
    const checked = TOOLS[tool].input.safeParse(input);
    if (!checked.success) {
      await step(runId, 'blocked', 'Blocked: the tool input was not valid', { tool, forModel: { error: 'The input is not valid.' } });
      continue;
    }
    if (TOOLS[tool].needsApproval) {
      await ifRunning(runId, async (c) => {
        await one('INSERT INTO approvals (tenant_id, run_id, tool_key, input) VALUES ($1,$2,$3,$4)', [run.tenant_id, runId, tool, checked.data], c);
        await step(runId, 'approval', `Paused: waiting for a person to approve "${TOOLS[tool].name}"`, { input: checked.data }, c);
        await one(`UPDATE runs SET status = 'waiting_approval' WHERE id = $1`, [runId], c);
      });
      return;
    }
    const output = await runReadTool(run.tenant_id, tool, checked.data);
    await step(runId, 'tool', `Used: ${TOOLS[tool].name}`, { tool, input: checked.data, forModel: output });
  }
}

export async function decide(tenantId: number, approvalId: number, approve: boolean, user: { id: number; name: string }) {
  const tools = await tenantTools(tenantId);
  const runId = await tx(async (c) => {
    // Lock order everywhere: run first, then approval.
    const run = await one(`SELECT r.id, r.status, g.tools FROM runs r JOIN agents g ON g.id = r.agent_id
      WHERE r.tenant_id = $1 AND r.id = (SELECT run_id FROM approvals WHERE id = $2 AND tenant_id = $1) FOR UPDATE OF r`, [tenantId, approvalId], c);
    if (!run) throw new AppError(404, 'NOT_FOUND', 'Approval not found.');
    const a = await one(`UPDATE approvals SET status = $3, decided_by = $4, decided_at = now()
      WHERE id = $1 AND tenant_id = $2 AND status = 'pending' RETURNING *`, [approvalId, tenantId, approve ? 'approved' : 'rejected', user.id], c);
    if (!a || run.status !== 'waiting_approval') throw new AppError(409, 'ALREADY_DECIDED', 'This request was already decided.');
    const tool = a.tool_key as keyof typeof TOOLS;
    const name = TOOLS[tool].name;
    // Permission may have changed while we waited, so check again.
    const stillAllowed = run.tools.includes(tool) && tools.some((t) => t.key === tool && t.enabled);
    if (approve && stillAllowed) {
      const act = await one('INSERT INTO tool_actions (tenant_id, approval_id, tool_key, payload) VALUES ($1,$2,$3,$4) RETURNING id', [tenantId, a.id, tool, a.input], c);
      await step(run.id, 'tool', `Approved by ${user.name}. Used: ${name}`, { tool, input: a.input, forModel: { done: true, id: act.id } }, c);
    } else if (approve) {
      await step(run.id, 'blocked', 'Blocked: this tool was switched off while waiting', { tool, forModel: { error: 'This tool is not allowed.' } }, c);
    } else {
      await step(run.id, 'approval', `Rejected by ${user.name}: ${name}`, { tool, forModel: { error: 'A person rejected this action.' } }, c);
    }
    await one(`UPDATE runs SET status = 'running' WHERE id = $1`, [run.id], c);
    await audit(tenantId, user.name, approve ? 'approval.approved' : 'approval.rejected', `Run #${run.id}: ${name}`, c);
    return run.id as number;
  });
  await drive(runId);
  return runId;
}

export async function cancel(tenantId: number, runId: number, actor: string) {
  await tx(async (c) => {
    const r = await one('SELECT status FROM runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, runId], c);
    if (!r) throw new AppError(404, 'NOT_FOUND', 'Run not found.');
    if (!['running', 'waiting_approval'].includes(r.status)) throw new AppError(409, 'FINISHED', 'This run has already finished.');
    await one(`UPDATE runs SET status = 'cancelled', finished_at = now() WHERE id = $1`, [runId], c);
    await one(`UPDATE approvals SET status = 'cancelled' WHERE run_id = $1 AND status = 'pending'`, [runId], c);
    await audit(tenantId, actor, 'run.cancelled', `Run #${runId}`, c);
  });
}

/** If the app stopped in the middle of a run, close that run clearly instead of leaving it stuck. */
export const closeInterrupted = () =>
  one(`UPDATE runs SET status = 'failed', error = 'Stopped: the app restarted during this run.', finished_at = now() WHERE status = 'running'`);
