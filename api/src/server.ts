import { app } from './app.js';
import { migrate, pool } from './db.js';
import { closeInterrupted } from './engine.js';
import { aiHealthy } from './gateway.js';
import { seed } from './seed.js';

const retry = async (what: string, fn: () => Promise<unknown>) => {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= 30) throw e;
      console.log(JSON.stringify({ level: 'info', msg: `waiting for ${what}`, reason: (e as Error).message }));
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
};
await retry('database', migrate);
await retry('AI service', async () => { if (!await aiHealthy()) throw new Error('not ready'); });
await closeInterrupted();
if (process.env.SEED_DEMO !== 'false') await seed();

const port = Number(process.env.PORT ?? 4009);
const server = app.listen(port, () => console.log(JSON.stringify({ level: 'info', msg: `AgentSphere is ready on port ${port}` })));
const stop = () => { server.close(() => pool.end().finally(() => process.exit(0))); setTimeout(() => process.exit(1), 10_000).unref(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
