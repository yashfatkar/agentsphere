'use client';
import { useState } from 'react';
import { can, num, TOOL, useGet, useSend, when, type User } from '@/lib/api';
import { Badge, Empty, Load, Problem, Table, Title } from './ui';

const DOT: Record<string, string> = { model: 'bg-white border-teal', tool: 'bg-teal border-teal', approval: 'bg-waitbg border-wait', blocked: 'bg-stop border-stop', error: 'bg-stop border-stop' };
const Data = ({ d }: { d: any }) => d && Object.keys(d).length ? <dl className="mt-1 text-sm text-soft space-y-0.5">{Object.entries(d).map(([k, v]) =>
  <div key={k} className="flex gap-2"><dt className="shrink-0">{k}:</dt><dd className="text-ink break-words min-w-0">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>)}</dl> : null;

/** The path of one run, from the question to the answer. */
export function Trace({ id, user }: { id: number | string; user: User }) {
  const q = useGet('/runs/' + id);
  const approvals = useGet<any[]>('/approvals');
  const act = useSend();
  return <Load q={q}>{(r) => {
    const wait = approvals.data?.find((a) => a.run_id === r.id && a.status === 'pending');
    const open = ['running', 'waiting_approval'].includes(r.status);
    return <section className="card" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4"><h2 className="text-xl">Run #{r.id}</h2><Badge s={r.status} /></div>
      <ol className="border-l-2 border-line ml-1.5 space-y-5">
        <li className="relative pl-6"><span className="absolute -left-[8px] top-1 size-3.5 rounded-full bg-ink" /><strong>{r.started_by} asked</strong><p className="break-words">{r.input}</p></li>
        {r.steps.map((s: any) => <li key={s.id} className="relative pl-6"><span className={`absolute -left-[8px] top-1 size-3.5 rounded-full border-[3px] ${DOT[s.kind]}`} />
          <strong className={s.kind === 'blocked' || s.kind === 'error' ? 'text-stop' : s.kind === 'approval' ? 'text-wait' : ''}>{s.title}</strong>
          {s.kind === 'model' && <p className="text-sm text-soft">{num(s.detail.tokens)} tokens, {s.detail.provider} model{s.detail.fallback && '. The chosen model was down, so the backup answered.'}</p>}
          {s.detail.input && <Data d={s.detail.input} />}
          {s.kind === 'tool' && s.output?.results ? <ul className="mt-1 text-sm text-soft list-disc pl-5">{s.output.results.length ? s.output.results.map((x: any, i: number) => <li key={i}>{x.document} (match {Math.round(x.score * 100)}%)</li>) : <li>Nothing matched</li>}</ul>
            : s.kind === 'tool' && <Data d={s.output} />}</li>)}
      </ol>
      {wait && can(user, 'owner', 'operator') && <div className="mt-5 bg-waitbg rounded-md p-3 flex flex-wrap items-center gap-3"><span className="mr-auto font-semibold text-wait">Allow the agent to do this?</span>
        <button className="btn" disabled={act.isPending} onClick={() => act.mutate({ path: '/approvals/' + wait.id, body: { approve: true } })}>Approve</button>
        <button className="btn2" disabled={act.isPending} onClick={() => act.mutate({ path: '/approvals/' + wait.id, body: { approve: false } })}>Reject</button></div>}
      {r.answer && <div className="mt-5 bg-page rounded-md p-4"><h3 className="text-sm text-teal">Answer</h3><p className="whitespace-pre-wrap break-words">{r.answer}</p></div>}
      <div className="mt-4 flex items-center justify-between text-sm text-soft"><span>{num(r.tokens)} tokens, prompt v{r.prompt_version}, {when(r.created_at)}</span>
        {open && can(user, 'owner', 'builder', 'operator') && <button className="btn2" disabled={act.isPending} onClick={() => act.mutate({ path: `/runs/${r.id}/cancel` })}>Cancel run</button>}</div>
      <Problem error={act.error} /></section>;
  }}</Load>;
}
export const RunTable = ({ rows }: { rows: any[] }) => <Table head={['Run', 'Question', 'Agent', 'Status', 'Tokens', 'Time']}>{rows.map((r) => <tr key={r.id}>
  <td><a className="text-teal font-semibold underline" href={'#run/' + r.id}>#{r.id}</a></td><td className="min-w-52">{r.input.length > 80 ? r.input.slice(0, 80) + '…' : r.input}</td><td>{r.agent}</td><td><Badge s={r.status} /></td><td>{num(r.tokens)}</td><td className="whitespace-nowrap">{when(r.created_at)}</td></tr>)}</Table>;

export function Pager({ page, set, full }: { page: number; set: (n: number) => void; full: boolean }) {
  return page > 1 || full ? <nav aria-label="Pages" className="flex items-center gap-3 mt-4 text-sm"><button className="btn2" disabled={page === 1} onClick={() => set(page - 1)}>Newer</button>Page {page}<button className="btn2" disabled={!full} onClick={() => set(page + 1)}>Older</button></nav> : null;
}
export function Runs() {
  const [page, set] = useState(1);
  return <><Title note="Every question, and each step the agent took.">Runs</Title><Load q={useGet<any[]>('/runs?page=' + page)}>{(rows) => <>{rows.length ? <RunTable rows={rows} /> : <Empty>No runs here. Open an agent and ask it something.</Empty>}<Pager page={page} set={set} full={rows.length === 20} /></>}</Load></>;
}
export function Approvals({ user }: { user: User }) {
  const act = useSend();
  const done = useGet<any[]>('/tool-actions');
  return <><Title note="Agents must ask a person before they create a ticket or send an email.">Approvals</Title><Problem error={act.error} />
    <Load q={useGet<any[]>('/approvals')}>{(list) => list.length ? <ul className="space-y-3">{list.map((a) => <li key={a.id} className={`card flex flex-wrap items-start gap-4 ${a.status === 'pending' ? '!border-wait' : ''}`}>
      <div className="flex-1 min-w-60"><strong>{a.agent} wants to use: {TOOL[a.tool_key]}</strong><Data d={a.input} /><a className="text-sm text-teal underline" href={'#run/' + a.run_id}>See run #{a.run_id}</a></div>
      {a.status === 'pending' && can(user, 'owner', 'operator') ? <div className="flex gap-2"><button className="btn" disabled={act.isPending} onClick={() => act.mutate({ path: '/approvals/' + a.id, body: { approve: true } })}>Approve</button><button className="btn2" disabled={act.isPending} onClick={() => act.mutate({ path: '/approvals/' + a.id, body: { approve: false } })}>Reject</button></div>
        : <div className="text-right"><Badge s={a.status} />{a.decided_by && <p className="text-xs text-soft mt-1">by {a.decided_by}</p>}</div>}</li>)}</ul> : <Empty>Nothing to approve.</Empty>}</Load>
    {!!done.data?.length && <><h2 className="text-xl mt-8 mb-3">Finished actions</h2><Table head={['Number', 'Action', 'Details', 'Time']}>{done.data.map((d) => <tr key={d.id}><td>{d.id}</td><td>{TOOL[d.tool_key]}</td><td className="min-w-52">{Object.values(d.payload).join(': ')}</td><td className="whitespace-nowrap">{when(d.created_at)}</td></tr>)}</Table></>}</>;
}
