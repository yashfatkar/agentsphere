import pg from 'pg';
import { readFileSync } from 'node:fs';

const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/agentsphere';

// All tables live in their own schema, so this app can share a database with other projects.
export const pool = new pg.Pool({
  connectionString: url,
  options: '-c search_path=agentsphere',
  ssl: url.includes('.render.com') ? { rejectUnauthorized: false } : undefined,
  max: 8,
});
pool.on('error', (e) => console.error(JSON.stringify({ level: 'error', msg: 'db connection lost', error: e.message })));

export type Db = pg.Pool | pg.PoolClient;

export async function many<T = any>(sql: string, args: unknown[] = [], db: Db = pool): Promise<T[]> {
  return (await db.query(sql, args)).rows as T[];
}
export async function one<T = any>(sql: string, args: unknown[] = [], db: Db = pool): Promise<T | undefined> {
  return (await many<T>(sql, args, db))[0];
}

/** Runs everything inside fn as one unit: all of it is saved, or none of it. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function migrate() {
  const sql = readFileSync(new URL('../sql/schema.sql', import.meta.url), 'utf8');
  await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(909)');
    await c.query('CREATE SCHEMA IF NOT EXISTS agentsphere');
    await c.query(sql);
  });
}

export async function audit(tenantId: number | null, actor: string, action: string, detail = '', db: Db = pool) {
  await db.query('INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1,$2,$3,$4)', [tenantId, actor, action, detail]);
}
