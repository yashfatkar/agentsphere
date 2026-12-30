'use client';
import { useState, type FormEvent } from 'react';
import { can, TOOL, useGet, useSend, when, type User } from '@/lib/api';
import { Empty, Field, Load, Problem, Title } from './ui';
import { Trace } from './runs';

const values = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); return new FormData(e.currentTarget); };
const settings = (f: FormData) => ({
  name: f.get('name'), description: f.get('description'), provider: f.get('provider'),
  max_steps: Number(f.get('max_steps')), max_run_tokens: Number(f.get('max_run_tokens')), tools: f.getAll('tools'),
});
function Settings({ a }: { a?: any }) {
  return <>
    <div className="grid sm:grid-cols-2 gap-4">
      <Field label="Name"><input name="name" required maxLength={80} defaultValue={a?.name} /></Field>
      <Field label="AI model"><select name="provider" defaultValue={a?.provider ?? 'demo'}>
        <option value="demo">Demo model (free, no key)</option><option value="demo-offline">Offline model (to test the backup)</option><option value="openai">OpenAI (needs a key)</option></select></Field>
    </div>
    <Field label="What does it do?"><input name="description" maxLength={300} defaultValue={a?.description} /></Field>
    <fieldset><legend className="text-sm font-semibold mb-1">Tools it may use</legend><div className="flex flex-wrap gap-x-5 gap-y-2">
      {Object.entries(TOOL).map(([k, n]) => <label key={k} className="flex items-center gap-2 text-sm"><input type="checkbox" name="tools" value={k} defaultChecked={a?.tools.includes(k)} className="size-4 accent-teal" />{n}</label>)}</div></fieldset>
    <div className="grid sm:grid-cols-2 gap-4">
      <Field label="Most steps in one run" hint="1 to 10. Stops endless loops."><input name="max_steps" type="number" min={1} max={10} required defaultValue={a?.max_steps ?? 6} /></Field>
      <Field label="Most tokens in one run" hint="500 to 50,000. Stops high cost."><input name="max_run_tokens" type="number" min={500} max={50000} required defaultValue={a?.max_run_tokens ?? 8000} /></Field>
    </div></>;
}

export function Agents({ user, go }: { user: User; go: (h: string) => void }) {
  const q = useGet<any[]>('/agents');
  const [open, setOpen] = useState(false);
  const add = useSend<any>((a) => go('agent/' + a.id));
  return <>
    <Title note="Each agent has its own instructions, tools and limits." action={can(user, 'owner', 'builder') && <button className="btn" onClick={() => setOpen(!open)}>{open ? 'Close' : 'New agent'}</button>}>Agents</Title>
    {open && <form className="card space-y-4 mb-6" onSubmit={(e) => { const f = values(e); add.mutate({ path: '/agents', body: { ...settings(f), prompt: f.get('prompt') } }); }}>
      <Settings /><Field label="Prompt (instructions for the agent)"><textarea name="prompt" rows={3} required maxLength={4000} /></Field>
      <Problem error={add.error} /><button className="btn" disabled={add.isPending}>Create agent</button></form>}
    <Load q={q}>{(list) => list.length ? <div className="grid md:grid-cols-2 gap-4">{list.map((a) =>
      <a key={a.id} href={'#agent/' + a.id} className="card block hover:border-teal"><div className="flex justify-between gap-3"><h2 className="text-xl">{a.name}</h2><span className="text-sm text-soft whitespace-nowrap">{a.live_version ? `Prompt v${a.live_version} live` : 'Not live yet'}</span></div>
        <p className="text-soft mt-1">{a.description || 'No description.'}</p><p className="text-sm mt-3">{a.tools.map((t: string) => TOOL[t]).join(', ') || 'No tools'}</p></a>)}</div>
      : <Empty>No agents yet. Create your first one.</Empty>}</Load></>;
}

const IDEAS = ['How many days for refunds?', 'What is 499 * 3?', 'Create a ticket for my broken charger', 'Email this to someone@example.com', 'test endless loop'];
export function AgentPage({ id, user }: { id: string; user: User }) {
  const q = useGet('/agents/' + id);
  const [input, setInput] = useState('');
  const [runId, setRunId] = useState<number>();
  const ask = useSend<any>((r) => setRunId(r.id));
  const save = useSend(), version = useSend(), publish = useSend();
  const build = can(user, 'owner', 'builder'), owner = can(user, 'owner');
  return <Load q={q}>{(a) => <>
    <a href="#agents" className="text-sm text-teal font-semibold">All agents</a>
    <Title note={a.description}>{a.name}</Title>
    <div className="grid lg:grid-cols-[1.15fr_1fr] gap-6 items-start">
      <div className="space-y-6">
        {can(user, 'owner', 'builder', 'operator') && <section className="card space-y-3"><h2 className="text-xl">Ask this agent</h2>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); setRunId(undefined); ask.mutate({ path: `/agents/${id}/runs`, body: { input } }); }}>
            <Field label="Your message"><textarea rows={2} required maxLength={2000} value={input} onChange={(e) => setInput(e.target.value)} /></Field>
            <button className="btn" disabled={ask.isPending || !a.live_version}>{ask.isPending ? 'Working…' : 'Run'}</button></form>
          {!a.live_version && <p className="text-sm text-wait">The owner must publish a prompt version first.</p>}
          <div className="flex flex-wrap gap-2" aria-label="Examples">{IDEAS.map((i) => <button key={i} className="btn2 !font-normal !whitespace-normal text-left" onClick={() => setInput(i)}>{i}</button>)}</div>
          <Problem error={ask.error} /></section>}
        {runId && <Trace id={runId} user={user} />}
      </div>
      <div className="space-y-6">
        <section className="card space-y-4"><h2 className="text-xl">Prompt versions</h2>
          <ol className="space-y-3">{a.versions.map((v: any) => <li key={v.version} className={`rounded-md border p-3 ${v.version === a.live_version ? 'border-teal bg-page' : 'border-line'}`}>
            <div className="flex items-center justify-between gap-3"><strong>v{v.version}: {v.note}</strong>{v.version === a.live_version ? <span className="text-sm font-semibold text-teal">Live</span>
              : owner && <button className="btn2" disabled={publish.isPending} onClick={() => publish.mutate({ path: `/agents/${id}/publish`, body: { version: v.version } })}>Make live</button>}</div>
            <p className="text-sm mt-1 whitespace-pre-wrap break-words">{v.body}</p><p className="text-xs text-soft mt-1">{v.created_by}, {when(v.created_at)}</p></li>)}</ol>
          <Problem error={publish.error} />
          {build && <form key={a.versions.length} className="space-y-3 border-t border-line pt-4" onSubmit={(e) => { const f = values(e); version.mutate({ path: `/agents/${id}/versions`, body: { body: f.get('body'), note: f.get('note') } }); }}>
            <Field label="New version"><textarea name="body" rows={3} required maxLength={4000} defaultValue={a.versions[0].body} /></Field>
            <Field label="What changed?"><input name="note" required maxLength={200} /></Field><Problem error={version.error} /><button className="btn2" disabled={version.isPending}>Save version</button></form>}
        </section>
        {build && <form className="card space-y-4" onSubmit={(e) => save.mutate({ path: '/agents/' + id, method: 'PUT', body: settings(values(e)) })}>
          <h2 className="text-xl">Settings</h2><Settings a={a} /><Problem error={save.error} />
          <button className="btn2" disabled={save.isPending}>Save settings</button>{save.isSuccess && <span role="status" className="ml-3 text-sm text-good">Saved</span>}</form>}
      </div></div></>}</Load>;
}
