import { one, tx } from './db.js';
import { hashPassword } from './security.js';
import { indexText } from './gateway.js';
import { saveDocument } from './routes.js';

const ORGS = [
  {
    name: 'QuickCart Store', slug: 'quickcart', agent: 'Support Helper',
    prompt: 'You help customers of QuickCart Store. Answer only from the documents. Be short and polite.',
    docs: [
      ['Refund policy.txt', 'QuickCart refunds are paid within 5 working days after we receive the returned item. Items can be returned within 30 days of delivery.\n\nItems must be unused and in the original box. Gift cards cannot be refunded.'],
      ['Delivery guide.txt', 'Standard delivery takes 3 to 5 days and costs 49 rupees. Delivery is free for orders above 499 rupees.\n\nExpress delivery takes 1 day and costs 149 rupees. We do not deliver on public holidays.'],
    ],
  },
  {
    name: 'GreenTrail Travels', slug: 'greentrail', agent: 'Trip Helper',
    prompt: 'You help travellers of GreenTrail Travels. Answer only from the documents.',
    docs: [['Trip rules.txt', 'GreenTrail refunds are paid within 15 working days after a trip is cancelled. The private partner code for hotels is TRAIL-77.\n\nEvery traveller must carry a photo ID. Trekking shoes are required for mountain trips.']],
  },
];

/** Adds two practice organizations the first time the app starts. */
export async function seed() {
  if (await one('SELECT 1 FROM tenants LIMIT 1')) return;
  const docs = await Promise.all(ORGS.map((o) => Promise.all(o.docs.map(([, body]) => indexText(body)))));
  const hash = await hashPassword('Demo@1234');
  const ids = await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(910)');
    if (await one('SELECT 1 FROM tenants LIMIT 1', [], c)) return [];
    await one(`INSERT INTO users (name, email, password_hash, role) VALUES ('Platform Admin','admin@agentsphere.test',$1,'platform_admin')`, [hash], c);
    const out: number[] = [];
    for (const o of ORGS) {
      const t = await one('INSERT INTO tenants (name) VALUES ($1) RETURNING id', [o.name], c);
      const people = [['Asha', 'owner'], ['Rohan', 'builder'], ['Meera', 'operator'], ['Kabir', 'auditor']];
      let owner = 0;
      for (const [name, role] of people) {
        const u = await one('INSERT INTO users (tenant_id, name, email, password_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id', [t.id, name, `${role}@${o.slug}.test`, hash, role], c);
        owner ||= u.id;
      }
      // send_email is left out on purpose, to show a blocked tool.
      const a = await one(`INSERT INTO agents (tenant_id, name, description, tools, live_version) VALUES ($1,$2,'Answers questions from our documents and opens tickets.','{search_knowledge,calculator,create_ticket}',1) RETURNING id`, [t.id, o.agent], c);
      await one(`INSERT INTO prompt_versions (tenant_id, agent_id, version, body, note, created_by, published_by) VALUES ($1,$2,1,$3,'First version',$4,$4)`, [t.id, a.id, o.prompt, owner], c);
      out.push(t.id);
    }
    return out;
  });
  for (const [i, t] of ids.entries()) for (const [j, [name]] of ORGS[i].docs.entries()) await saveDocument(t, name, docs[i][j]);
}
