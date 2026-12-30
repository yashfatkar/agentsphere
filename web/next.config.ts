import type { NextConfig } from 'next';
const dev = process.env.NODE_ENV === 'development';
// Built as plain files; the main app serves them. In development, calls to /api go to the main app.
const config: NextConfig = dev
  ? { rewrites: async () => [{ source: '/api/:path*', destination: 'http://localhost:4009/api/:path*' }] }
  : { output: 'export' };
export default config;
