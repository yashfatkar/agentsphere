'use client';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api, can, useGet, type User } from '@/lib/api';
import { Field, Problem } from '@/components/ui';
import { AgentPage, Agents } from '@/components/agents';
import { Approvals, Runs, Trace } from '@/components/runs';
import { Admin, Audit, Dashboard, Keys, Knowledge, Team, Tools, Usage } from '@/components/org';

const DEMO = [['Owner', 'owner@quickcart.test'], ['Builder', 'builder@quickcart.test'], ['Operator', 'operator@quickcart.test'], ['Auditor', 'auditor@quickcart.test'], ['Other organization', 'owner@greentrail.test'], ['Platform admin', 'admin@agentsphere.test']];

function SignIn({ done }: { done: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [login, setLogin] = useState({ email: '', password: '' });
  const [error, setError] = useState<Error>(); const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setError(undefined);
    try { await api('/auth/' + mode, 'POST', Object.fromEntries(new FormData(e.currentTarget))); done(); } catch (x) { setError(x as Error); } finally { setBusy(false); }
  };
  return <main className="min-h-dvh grid lg:grid-cols-[1.1fr_1fr]">
    <section className="bg-pine text-white p-8 lg:p-14 flex flex-col justify-between gap-10"><p className="font-head text-xl">AgentSphere</p>
      <div><h1 className="text-4xl lg:text-6xl leading-[1.05] max-w-[13ch]">AI helpers that ask before they act.</h1>
        <ol className="mt-10 border-l-2 border-white/25 ml-1.5 space-y-5 max-lg:hidden">{[['bg-white', 'You ask a question'], ['bg-[#4cc2bd]', 'The agent reads your documents'], ['bg-[#ffbf5b]', 'A person approves the action'], ['bg-white', 'You get the answer, with every step saved']].map(([c, t]) => <li key={t} className="relative pl-6 text-lg"><span className={`absolute -left-[8px] top-1.5 size-3.5 rounded-full ${c}`} />{t}</li>)}</ol></div>
      <p className="text-white/75 text-sm">Student project. Uses made-up data only.</p></section>
    <section className="p-8 lg:p-14 flex items-center"><div className="w-full max-w-md mx-auto">
      <h2 className="text-2xl mb-5">{mode === 'login' ? 'Sign in' : 'Create your organization'}</h2>
      <form className="space-y-4" onSubmit={submit}>
        {mode === 'register' && <><Field label="Organization name"><input name="organization" required maxLength={80} /></Field><Field label="Your name"><input name="name" required maxLength={80} /></Field></>}
        <Field label="Email"><input name="email" type="email" required autoComplete="email" value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} /></Field>
        <Field label="Password"><input name="password" type="password" required minLength={mode === 'register' ? 8 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} /></Field>
        <Problem error={error} /><button className="btn w-full" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create organization'}</button></form>
      <button className="text-teal underline text-sm mt-4" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(undefined); }}>{mode === 'login' ? 'New here? Create an organization' : 'I already have an account'}</button>
      {mode === 'login' && <div className="mt-8 border-t border-line pt-5"><p className="text-sm font-semibold mb-2">Practice accounts (click to fill)</p><div className="flex flex-wrap gap-2">{DEMO.map(([n, email]) => <button key={n} className="btn2" onClick={() => setLogin({ email, password: 'Demo@1234' })}>{n}</button>)}</div></div>}
    </div></section></main>;
}

function Shell({ user }: { user: User }) {
  const [route, setRoute] = useState('');
  const q = useQueryClient();
  useEffect(() => { const f = () => { setRoute(location.hash.slice(1)); scrollTo(0, 0); }; f(); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const admin = user.role === 'platform_admin';
  const nav = admin ? [['', 'Organizations']] : [['', 'Home'], ['agents', 'Agents'], ['knowledge', 'Knowledge'], ['tools', 'Tools'], ['runs', 'Runs'], ['approvals', 'Approvals'], ['usage', 'Usage and bill'], ['team', 'Team'],
    ...(can(user, 'owner') ? [['keys', 'Keys']] : []), ...(can(user, 'owner', 'auditor') ? [['audit', 'Audit log']] : [])];
  const [name, id] = route.split('/');
  const here = ({ agent: 'agents', run: 'runs' } as Record<string, string>)[name] ?? name;
  const go = (h: string) => { location.hash = h; };
  const screen = admin ? <Admin /> : name === 'agent' && id ? <AgentPage key={id} id={id} user={user} /> : name === 'run' && id ? <div className="max-w-3xl space-y-3"><a href="#runs" className="text-sm text-teal font-semibold">All runs</a><Trace id={id} user={user} /></div>
    : ({ agents: <Agents user={user} go={go} />, knowledge: <Knowledge user={user} />, tools: <Tools user={user} />, runs: <Runs />, approvals: <Approvals user={user} />, usage: <Usage user={user} />, team: <Team user={user} />,
      ...(can(user, 'owner') && { keys: <Keys /> }), ...(can(user, 'owner', 'auditor') && { audit: <Audit /> }) } as Record<string, React.ReactNode>)[name] ?? <Dashboard user={user} />;
  return <div className="lg:grid lg:grid-cols-[220px_minmax(0,1fr)] min-h-dvh">
    <aside className="bg-pine text-white lg:sticky lg:top-0 lg:h-dvh flex flex-col p-4 gap-4"><div className="flex items-center justify-between"><p className="font-head text-xl px-2">AgentSphere</p></div>
      <nav aria-label="Main" className="flex lg:flex-col gap-1 overflow-x-auto">{nav.map(([h, t]) => <a key={h} href={'#' + h} aria-current={here === h ? 'page' : undefined} className={`px-3 py-2 rounded-md text-[15px] whitespace-nowrap ${here === h ? 'bg-white text-pine font-semibold' : 'hover:bg-white/10'}`}>{t}</a>)}</nav>
      <div className="lg:mt-auto flex lg:block items-center justify-between gap-3 px-2 text-sm"><p>{user.name}<span className="text-white/75">, {user.role.replace('_', ' ')}</span></p><button className="underline lg:mt-2" onClick={async () => { await api('/auth/logout', 'POST', {}).catch(() => {}); location.hash = ''; q.clear(); location.reload(); }}>Sign out</button></div></aside>
    <main className="p-5 lg:p-9 max-w-6xl w-full">{screen}</main></div>;
}

function Gate() {
  const me = useGet<User>('/me');
  if (me.isPending) return <p role="status" className="p-10 text-soft">Loading…</p>;
  return me.data ? <Shell user={me.data} /> : <SignIn done={() => { location.hash = ''; me.refetch(); }} />;
}
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 2000 } } });
export default function Page() { return <QueryClientProvider client={client}><Gate /></QueryClientProvider>; }
