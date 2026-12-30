'use client';
import { useState, type FormEvent } from 'react';
import { can, num, rs, useGet, useSend, when, type User } from '@/lib/api';
import { Empty, Field, Load, Meter, Problem, Table, Title } from './ui';
import { Pager, RunTable } from './runs';

const form = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>; };

export function Dashboard({ user }: { user: User }) {
  return <><Title note={user.tenant_name!}>Hello, {user.name}</Title><Load q={useGet('/dashboard')}>{(d) => <div className="space-y-6">
    {d.waiting > 0 && <a href="#approvals" className="block bg-waitbg text-wait font-semibold rounded-lg px-5 py-4 underline">{d.waiting} {d.waiting === 1 ? 'action is' : 'actions are'} waiting for approval</a>}
    <div className="grid lg:grid-cols-[1fr_1.4fr] gap-4">
      <dl className="card grid grid-cols-3 gap-4 content-center">{[['Agents', d.agents], ['Documents', d.documents], ['Runs', d.runs]].map(([l, n]) => <div key={l} className="flex flex-col-reverse"><dt className="text-sm text-soft">{l}</dt><dd className="font-head text-4xl tabular-nums">{num(n)}</dd></div>)}</dl>
      <div className="card space-y-4"><Meter label="Tokens this month" value={d.usage.tokens} max={d.usage.token_limit} show={num} /><Meter label="Spending this month" value={d.usage.spend} max={d.usage.spend_limit} show={rs} /></div></div>
    <section><h2 className="text-xl mb-3">Latest runs</h2>{d.recent.length ? <RunTable rows={d.recent} /> : <Empty>No runs yet. <a className="text-teal underline" href="#agents">Open an agent</a> and ask it something.</Empty>}</section></div>}</Load></>;
}

export function Knowledge({ user }: { user: User }) {
  const send = useSend(); const [bad, setBad] = useState<Error>();
  const edit = can(user, 'owner', 'builder');
  const upload = async (file?: File) => {
    setBad(undefined);
    if (!file) return;
    if (file.size > 2_000_000) return setBad(new Error('The file limit is 2 MB.'));
    const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = no; r.readAsDataURL(file); });
    send.mutate({ path: '/documents', body: { name: file.name, content_base64: url.split(',')[1] ?? '' } });
  };
  return <><Title note="Agents answer from these documents. Other organizations can never see them.">Knowledge</Title>
    {edit && <div className="card mb-6 space-y-3"><Field label="Add a document" hint="Text, Markdown, PDF or Word. Up to 2 MB."><input type="file" accept=".txt,.md,.pdf,.docx" disabled={send.isPending} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} /></Field>{send.isPending && <p role="status">Reading the document…</p>}<Problem error={bad ?? send.error} /></div>}
    <Load q={useGet<any[]>('/documents')}>{(list) => list.length ? <ul className="space-y-3">{list.map((d) => <li key={d.id} className="card flex flex-wrap gap-4 items-start"><div className="flex-1 min-w-60"><h2 className="text-lg break-words">{d.name}</h2><p className="text-sm text-soft break-words">{d.preview}</p>
      <p className="text-sm mt-2">{d.chunk_count} {d.chunk_count === 1 ? 'part' : 'parts'}, read {when(d.indexed_at)}</p>{d.flagged_count > 0 && <p className="text-sm text-stop font-semibold">{d.flagged_count} unsafe {d.flagged_count === 1 ? 'part is' : 'parts are'} hidden from agents</p>}</div>
      {edit && <div className="flex gap-2"><button className="btn2" disabled={send.isPending} onClick={() => send.mutate({ path: `/documents/${d.id}/reindex` })}>Read again</button><button className="btn2 text-stop" disabled={send.isPending} onClick={() => confirm(`Delete ${d.name}?`) && send.mutate({ path: '/documents/' + d.id, method: 'DELETE' })}>Delete</button></div>}</li>)}</ul> : <Empty>No documents yet.</Empty>}</Load></>;
}

export function Tools({ user }: { user: User }) {
  const send = useSend();
  return <><Title note="Agents can only use tools from this list. Switch one off to stop it for every agent.">Tools</Title><Problem error={send.error} />
    <Load q={useGet<any[]>('/tools')}>{(list) => <ul className="grid md:grid-cols-2 gap-4">{list.map((t) => <li key={t.key} className="card flex gap-4 justify-between"><div><h2 className="text-lg">{t.name}</h2><p className="text-soft text-sm">{t.description}</p></div>
      <label className="flex items-center gap-2 text-sm font-semibold h-fit"><input type="checkbox" className="size-5 accent-teal" checked={t.enabled} disabled={!can(user, 'owner') || send.isPending} onChange={(e) => send.mutate({ path: '/tools/' + t.key, method: 'PUT', body: { enabled: e.target.checked } })} /><span className="w-6">{t.enabled ? 'On' : 'Off'}</span><span className="sr-only">{t.name}</span></label></li>)}</ul>}</Load></>;
}

export function Usage({ user }: { user: User }) {
  const send = useSend();
  return <><Title note="₹0.50 for each 1,000 tokens. This is a practice bill. No real money is used.">Usage and bill</Title><Load q={useGet('/usage')}>{(u) => <div className="grid lg:grid-cols-2 gap-6 items-start">
    <div className="space-y-6"><section className="card space-y-5"><Meter label="Tokens this month" value={u.tokens} max={u.token_limit} show={num} /><Meter label="Spending this month" value={u.spend} max={u.spend_limit} show={rs} />
      <dl className="border-t border-line pt-4 space-y-1 tabular-nums">{[[`Plan (${u.plan})`, u.plan_price], ['Token use', u.spend], ['Total this month', u.bill]].map(([l, v], i) => <div key={l} className={`flex justify-between ${i === 2 ? 'font-bold text-lg' : ''}`}><dt>{l}</dt><dd>{rs(v)}</dd></div>)}</dl></section>
      {can(user, 'owner') && <form key={u.plan + u.spend_limit} className="card space-y-4" onSubmit={(e) => { const f = form(e); send.mutate({ path: '/usage/settings', method: 'PUT', body: { plan: f.plan, spend_limit: Number(f.spend_limit) } }); }}><h2 className="text-xl">Change limits</h2>
        <Field label="Plan"><select name="plan" defaultValue={u.plan}>{Object.entries<any>(u.plans).map(([k, p]) => <option key={k} value={k}>{k}: {num(p.tokens)} tokens, {rs(p.price)}</option>)}</select></Field>
        <Field label="Monthly spending limit (₹)" hint="Agents stop when they reach this."><input name="spend_limit" type="number" min={0} max={100000} step="0.01" required defaultValue={u.spend_limit} /></Field><Problem error={send.error} /><button className="btn" disabled={send.isPending}>Save</button></form>}</div>
    <section><h2 className="text-xl mb-3">By agent</h2>{u.by_agent.length ? <Table head={['Agent', 'Runs', 'Tokens']}>{u.by_agent.map((a: any) => <tr key={a.name}><td>{a.name}</td><td>{num(a.runs)}</td><td>{num(a.tokens)}</td></tr>)}</Table> : <Empty>No use this month.</Empty>}</section></div>}</Load></>;
}

export function Team({ user }: { user: User }) {
  const send = useSend();
  return <><Title>Team</Title><div className="grid lg:grid-cols-[1.4fr_1fr] gap-6 items-start"><Load q={useGet<any[]>('/team')}>{(l) => <Table head={['Name', 'Email', 'Role']}>{l.map((m) => <tr key={m.id}><td>{m.name}</td><td>{m.email}</td><td className="capitalize">{m.role}</td></tr>)}</Table>}</Load>
    {can(user, 'owner') && <form className="card space-y-4" onSubmit={(e) => { const el = e.currentTarget; send.mutate({ path: '/team', body: form(e) }, { onSuccess: () => el.reset() }); }}><h2 className="text-xl">Add a member</h2>
      <Field label="Name"><input name="name" required maxLength={80} /></Field><Field label="Email"><input name="email" type="email" required /></Field><Field label="First password" hint="At least 8 characters."><input name="password" type="password" minLength={8} required autoComplete="new-password" /></Field>
      <Field label="Role"><select name="role"><option value="builder">Builder: makes agents</option><option value="operator">Operator: runs and approves</option><option value="auditor">Auditor: only looks</option></select></Field><Problem error={send.error} /><button className="btn" disabled={send.isPending}>Add member</button></form>}</div></>;
}

export function Keys() {
  const [shown, setShown] = useState('');
  const add = useSend<any>((r) => setShown(r.key)), secret = useSend(), act = useSend();
  return <><Title>Keys</Title><div className="grid lg:grid-cols-2 gap-8 items-start">
    <section className="space-y-4"><h2 className="text-xl">API keys</h2><p className="text-soft text-sm">Let your website or another program use your agents.</p>
      <form className="card space-y-3" onSubmit={(e) => { const f = form(e); add.mutate({ path: '/keys', body: { name: f.name, scopes: f.access.split(',') } }); }}><Field label="Key name"><input name="name" required maxLength={60} /></Field>
        <Field label="Permission"><select name="access"><option value="runs:write,runs:read">Run agents and read answers</option><option value="runs:read">Only read answers</option></select></Field><Problem error={add.error} /><button className="btn" disabled={add.isPending}>Create key</button>
        {shown && <p role="status" className="bg-waitbg rounded-md p-3 text-sm">Copy it now. It is shown only once.<code className="block mt-1 break-all select-all">{shown}</code></p>}</form>
      <Load q={useGet<any[]>('/keys')}>{(l) => l.length ? <Table head={['Name', 'Key', '']}>{l.map((k) => <tr key={k.id}><td>{k.name}</td><td>{k.hint}</td><td className="text-right">{k.revoked ? 'Stopped' : <button className="btn2" onClick={() => act.mutate({ path: `/keys/${k.id}/revoke` })}>Stop</button>}</td></tr>)}</Table> : <Empty>No API keys.</Empty>}</Load></section>
    <section className="space-y-4"><h2 className="text-xl">Secrets</h2><p className="text-soft text-sm">Stored locked (encrypted). Add OPENAI_API_KEY here to use a real AI model.</p>
      <form className="card space-y-3" onSubmit={(e) => { const el = e.currentTarget; secret.mutate({ path: '/secrets', body: form(e) }, { onSuccess: () => el.reset() }); }}><Field label="Secret name"><input name="name" required defaultValue="OPENAI_API_KEY" /></Field><Field label="Value"><input name="value" type="password" required minLength={8} autoComplete="off" /></Field><Problem error={secret.error} /><button className="btn" disabled={secret.isPending}>Save secret</button></form>
      <Load q={useGet<any[]>('/secrets')}>{(l) => l.length ? <Table head={['Name', 'Value', '']}>{l.map((k) => <tr key={k.name}><td>{k.name}</td><td>{k.hint}</td><td className="text-right"><button className="btn2" onClick={() => act.mutate({ path: '/secrets/' + k.name, method: 'DELETE' })}>Delete</button></td></tr>)}</Table> : <Empty>No secrets.</Empty>}</Load><Problem error={act.error} /></section></div></>;
}

export function Audit() {
  const [page, set] = useState(1);
  return <><Title note="Who did what, and when.">Audit log</Title><Load q={useGet<any[]>('/audit?page=' + page)}>{(l) => <>{l.length ? <Table head={['Time', 'Who', 'Action', 'Details']}>{l.map((a) => <tr key={a.id}><td className="whitespace-nowrap">{when(a.created_at)}</td><td>{a.actor}</td><td>{a.action.replaceAll(/[._]/g, ' ')}</td><td className="min-w-52">{a.detail}</td></tr>)}</Table> : <Empty>Nothing here yet.</Empty>}<Pager page={page} set={set} full={l.length === 20} /></>}</Load></>;
}
export function Admin() {
  const send = useSend();
  return <><Title note="You see totals only. You cannot read an organization's documents or runs.">Organizations</Title><Problem error={send.error} /><Load q={useGet<any[]>('/admin/tenants')}>{(l) => <Table head={['Name', 'Plan', 'Members', 'Agents', 'Tokens this month', 'State', '']}>{l.map((t) => <tr key={t.id}><td>{t.name}</td><td className="capitalize">{t.plan}</td><td>{t.members}</td><td>{t.agents}</td><td>{num(t.tokens)}</td><td>{t.active ? 'Active' : <span className="text-stop font-semibold">Suspended</span>}</td>
    <td className="text-right"><button className="btn2" disabled={send.isPending} onClick={() => send.mutate({ path: '/admin/tenants/' + t.id, method: 'PUT', body: { active: !t.active } })}>{t.active ? 'Suspend' : 'Activate'}</button></td></tr>)}</Table>}</Load></>;
}
