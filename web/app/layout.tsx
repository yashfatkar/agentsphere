import type { Metadata } from 'next';
import '@fontsource-variable/public-sans';
import '@fontsource-variable/bricolage-grotesque';
import './globals.css';

export const metadata: Metadata = { title: 'AgentSphere', description: 'Build AI helpers that stay inside the rules.' };
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
