import { AppError } from './security.js';

const AI_URL = process.env.AI_URL ?? 'http://127.0.0.1:8000';

export interface Message { role: 'user' | 'tool'; tool?: string; content: string }
export interface ModelReply { output: string; tokens: number; provider_used: string; fallback: boolean; attempts: number }
export interface IndexedDoc { text: string; chunks: { body: string; embedding: number[]; flagged: boolean }[] }

async function call<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
  let res: Response;
  try {
    res = await fetch(AI_URL + path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new AppError(503, 'AI_UNAVAILABLE', 'The AI service is not reachable. Please try again.');
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = typeof data.detail === 'string' ? data.detail : 'The AI service refused this request.';
    throw new AppError(res.status >= 500 ? 503 : 422, 'AI_ERROR', msg);
  }
  return data as T;
}

export const generate = (b: { provider: string; api_key?: string; system: string; messages: Message[]; tools: unknown[]; max_output_tokens: number }) =>
  call<ModelReply>('/generate', b, 50_000);
export const indexFile = (name: string, content_base64: string) => call<IndexedDoc>('/documents/file', { name, content_base64 }, 30_000);
export const indexText = (text: string) => call<IndexedDoc>('/documents/text', { text }, 30_000);
export const embed = async (text: string) => (await call<{ embedding: number[] }>('/embed', { text }, 5_000)).embedding;
export const aiHealthy = async () => (await fetch(AI_URL + '/health', { signal: AbortSignal.timeout(3000) }).catch(() => null))?.ok ?? false;
