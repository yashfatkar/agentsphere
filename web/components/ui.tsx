'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { cloneElement, useId, type ReactElement, type ReactNode } from 'react';

export const Title = ({ children, note, action }: { children: ReactNode; note?: string; action?: ReactNode }) => (
  <header className="flex flex-wrap items-end justify-between gap-3 mb-6">
    <div><h1 className="text-3xl">{children}</h1>{note && <p className="text-soft mt-1 max-w-[65ch]">{note}</p>}</div>{action}
  </header>
);
export const Problem = ({ error }: { error?: Error | null }) => error ? <p role="alert" className="bg-stopbg text-stop rounded-md px-3 py-2 text-sm">{error.message}</p> : null;
export const Empty = ({ children }: { children: ReactNode }) => <p className="card text-soft">{children}</p>;

export function Load<T>({ q, children }: { q: UseQueryResult<T>; children: (d: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>;
  if (q.error) return <div className="space-y-3"><Problem error={q.error as Error} /><button className="btn2" onClick={() => q.refetch()}>Try again</button></div>;
  return <p className="text-soft" role="status">Loading…</p>;
}
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactElement<any> }) {
  const id = useId();
  return <div><label htmlFor={id} className="block text-sm font-semibold mb-1">{label}</label>
    {cloneElement(children, { id, className: 'field ' + (children.props.className ?? ''), 'aria-describedby': hint ? id + 'h' : undefined })}
    {hint && <p id={id + 'h'} className="text-xs text-soft mt-1">{hint}</p>}</div>;
}
const LOOK: Record<string, [string, string]> = {
  completed: ['Done', 'bg-goodbg text-good'], approved: ['Approved', 'bg-goodbg text-good'], waiting_approval: ['Waiting for approval', 'bg-waitbg text-wait'],
  pending: ['Waiting', 'bg-waitbg text-wait'], failed: ['Stopped', 'bg-stopbg text-stop'], rejected: ['Rejected', 'bg-stopbg text-stop'],
  cancelled: ['Cancelled', 'bg-page text-soft'], running: ['Running', 'bg-page text-teal'],
};
export const Badge = ({ s }: { s: string }) => <span className={`inline-block rounded px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${LOOK[s]?.[1] ?? 'bg-page'}`}>{LOOK[s]?.[0] ?? s}</span>;
export const Table = ({ head, children }: { head: string[]; children: ReactNode }) => (
  <div className="card !p-0 overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left text-soft border-b border-line">{head.map((h) => <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>)}</tr></thead>
    <tbody className="[&_td]:px-4 [&_td]:py-3 [&_tr]:border-b [&_tr]:border-line [&_tr:last-child]:border-0 tabular-nums">{children}</tbody></table></div>
);
export function Meter({ label, value, max, show }: { label: string; value: number; max: number; show: (n: number) => string }) {
  const p = max > 0 ? Math.min(100, (value / max) * 100) : 100;
  return <div><div className="flex justify-between gap-4 text-sm mb-1.5"><span className="font-semibold">{label}</span><span className="tabular-nums text-soft">{show(value)} of {show(max)}</span></div>
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className="h-2.5 rounded-full bg-page overflow-hidden"><div className={`h-full rounded-full ${p > 85 ? 'bg-stop' : 'bg-teal'}`} style={{ width: `${Math.max(p, value ? 1 : 0)}%` }} /></div></div>;
}
