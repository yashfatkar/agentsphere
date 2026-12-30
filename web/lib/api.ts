import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch('/api' + path, {
    method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => { throw new Error('Cannot reach the server. Check your internet.'); });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message ?? 'Something went wrong. Please try again.');
  return data;
}
export const useGet = <T = any>(path: string) => useQuery<T>({ queryKey: [path], queryFn: () => api<T>(path) });

/** Sends a change to the server, then refreshes everything on the screen. */
export function useSend<T = any>(onDone?: (r: T) => void) {
  const q = useQueryClient();
  return useMutation<T, Error, { path: string; method?: string; body?: unknown }>({
    mutationFn: ({ path, method = 'POST', body = {} }) => api<T>(path, method, method === 'DELETE' ? undefined : body),
    onSuccess: (r) => { q.invalidateQueries(); onDone?.(r); },
  });
}
export interface User { name: string; email: string; role: 'owner' | 'builder' | 'operator' | 'auditor' | 'platform_admin'; tenant_name: string | null }
export const can = (u: User, ...roles: User['role'][]) => roles.includes(u.role);
export const TOOL: Record<string, string> = { search_knowledge: 'Search knowledge', calculator: 'Calculator', create_ticket: 'Create ticket', send_email: 'Send email (simulated)' };
export const when = (d: string) => new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const num = (n: number) => n.toLocaleString('en-IN');
export const rs = (n: number) => '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
