import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import swagger from 'swagger-ui-express';
import { ZodError } from 'zod';
import { one } from './db.js';
import { aiHealthy } from './gateway.js';
import { api } from './routes.js';
import { AppError } from './security.js';

export const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: { directives: { 'script-src': ["'self'", "'unsafe-inline'"], 'upgrade-insecure-requests': null } } }));

app.use((req, res, next) => {
  req.id = randomUUID();
  res.setHeader('x-request-id', req.id);
  const t = Date.now();
  res.on('finish', () => {
    if (process.env.NODE_ENV !== 'test' && req.originalUrl.startsWith('/api'))
      console.log(JSON.stringify({ level: 'info', id: req.id, method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms: Date.now() - t }));
  });
  next();
});

app.get('/health', (_req, res) => { res.json({ ok: true }); });
app.get('/ready', async (_req, res) => {
  const database = await one('SELECT 1 AS ok').then(() => true, () => false);
  const ai = await aiHealthy();
  res.status(database && ai ? 200 : 503).json({ database, ai });
});

app.use('/api/documents', express.json({ limit: '3mb' }));
app.use(express.json({ limit: '50kb' }));
const spec = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'));
app.use('/api/docs', swagger.serve, swagger.setup(spec));
app.use('/api', api);
app.use('/api', () => { throw new AppError(404, 'NOT_FOUND', 'Not found.'); });

const web = fileURLToPath(new URL('../../web/out', import.meta.url));
if (existsSync(web)) app.use(express.static(web));

const DUPLICATE: Record<string, string> = {
  users_email_key: 'This email is already used.', tenants_name_key: 'This organization name is already used.', agents_tenant_id_name_key: 'You already have an agent with this name.',
};
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  let status = 500, code = 'SERVER_ERROR', message = 'Something went wrong. Please try again.';
  if (err instanceof AppError) ({ status, code, message } = err);
  else if (err instanceof ZodError) { status = 400; code = 'BAD_INPUT'; message = err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('. '); }
  else if (err?.code === '23505') { status = 409; code = 'DUPLICATE'; message = DUPLICATE[err.constraint] ?? 'This already exists.'; }
  else if (err?.type === 'entity.too.large') { status = 413; code = 'TOO_LARGE'; message = 'This is too large. The file limit is 2 MB.'; }
  else if (err?.type === 'entity.parse.failed') { status = 400; code = 'BAD_JSON'; message = 'The request is not valid JSON.'; }
  else console.error(JSON.stringify({ level: 'error', id: req.id, error: String(err?.stack ?? err) }));
  res.status(status).json({ error: { code, message, request_id: req.id } });
});
