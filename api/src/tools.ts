import { z } from 'zod';
import { many } from './db.js';
import { embed } from './gateway.js';

/** The tool registry. Nothing outside this list can ever be run. */
export const TOOLS = {
  search_knowledge: {
    name: 'Search knowledge', description: "Look for an answer in this organization's own documents.",
    needsApproval: false, input: z.object({ query: z.string().min(1).max(1000) }).strict(),
  },
  calculator: {
    name: 'Calculator', description: 'Work out a sum using + - * / and brackets.',
    needsApproval: false, input: z.object({ expression: z.string().min(1).max(200) }).strict(),
  },
  create_ticket: {
    name: 'Create ticket', description: 'Open a support ticket. A person must approve it first.',
    needsApproval: true, input: z.object({ title: z.string().min(1).max(200) }).strict(),
  },
  send_email: {
    name: 'Send email (simulated)', description: 'Save an email in the outbox. A person must approve it first.',
    needsApproval: true, input: z.object({ to: z.email().max(200), message: z.string().min(1).max(2000) }).strict(),
  },
} as const;
export type ToolKey = keyof typeof TOOLS;
export const toolKeys = Object.keys(TOOLS) as ToolKey[];
export const isTool = (k: string): k is ToolKey => Object.hasOwn(TOOLS, k);

export async function tenantTools(tenantId: number) {
  const rows = await many<{ tool_key: string; enabled: boolean }>('SELECT tool_key, enabled FROM tenant_tools WHERE tenant_id = $1', [tenantId]);
  const off = new Set(rows.filter((r) => !r.enabled).map((r) => r.tool_key));
  return toolKeys.map((key) => ({
    key, name: TOOLS[key].name, description: TOOLS[key].description, needs_approval: TOOLS[key].needsApproval,
    enabled: !off.has(key), input_schema: z.toJSONSchema(TOOLS[key].input),
  }));
}

/** A small, safe calculator. It never uses eval. */
export function calculate(src: string): number {
  const t = src.match(/\d+(?:\.\d+)?|[-+*/()]/g) ?? [];
  if (t.join('') !== src.replace(/\s/g, '')) throw new Error('Only numbers and + - * / ( ) are allowed.');
  let i = 0;
  const atom = (): number => {
    const x = t[i++];
    if (x === '-') return -atom();
    if (x === '(') { const v = sum(); if (t[i++] !== ')') throw new Error('A bracket is missing.'); return v; }
    if (x === undefined || !/^\d/.test(x)) throw new Error('This sum is not complete.');
    return Number(x);
  };
  const product = (): number => {
    let v = atom();
    while (t[i] === '*' || t[i] === '/') {
      if (t[i++] === '*') v *= atom();
      else { const d = atom(); if (d === 0) throw new Error('Cannot divide by zero.'); v /= d; }
    }
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (t[i] === '+' || t[i] === '-') v = t[i++] === '+' ? v + product() : v - product();
    return v;
  };
  const v = sum();
  if (i !== t.length) throw new Error('This sum is not complete.');
  return Number(v.toFixed(6));
}

/** Search only this tenant's chunks. Chunks that look like prompt injection are left out. */
export async function searchKnowledge(tenantId: number, query: string) {
  const q = await embed(query);
  const rows = await many<{ body: string; embedding: number[]; document: string }>(
    `SELECT c.body, c.embedding, d.name AS document FROM chunks c
     JOIN documents d ON d.id = c.document_id AND d.tenant_id = c.tenant_id
     WHERE c.tenant_id = $1 AND NOT c.flagged`, [tenantId]);
  return rows
    .map((r) => ({ document: r.document, text: r.body, score: Number(r.embedding.reduce((s, v, i) => s + v * q[i], 0).toFixed(3)) }))
    .filter((r) => r.score >= 0.08)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}

export async function runReadTool(tenantId: number, key: ToolKey, input: any): Promise<unknown> {
  if (key === 'search_knowledge') return { results: await searchKnowledge(tenantId, input.query) };
  if (key === 'calculator') {
    try { return { result: calculate(input.expression) }; } catch (e) { return { error: (e as Error).message }; }
  }
  throw new Error('This tool needs approval.');
}
