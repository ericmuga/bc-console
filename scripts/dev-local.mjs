throw new Error('SECURITY BLOCK: malicious dependency code confirmed. Do not run Node/npm on this host. Rebuild on a clean host first.');
import { fileURLToPath } from 'node:url';

// UI-only recovery testing: do not launch the API or load server/.env.
const root = fileURLToPath(new URL('../client', import.meta.url));
const outDir = fileURLToPath(new URL('../.tmp-local-preview', import.meta.url));
process.env.VITE_PORT = '5187';
process.env.VITE_API_HOST = '127.0.0.1';
process.env.VITE_API_PORT = '4017';
const { build, preview } = await import('vite');
const config = {
  root,
  configFile: fileURLToPath(new URL('../client/vite.config.js', import.meta.url)),
  envDir: root,
  build: { outDir, emptyOutDir: false },
  logLevel: 'warn',
};
await build(config);
const server = await preview({
  ...config,
  preview: {
    host: '127.0.0.1', port: 5187, strictPort: true, open: false,
    proxy: { '/api': { target: 'http://127.0.0.1:4017', changeOrigin: true } },
  },
});
console.log('Local UI test: http://127.0.0.1:5187/login');
console.log('API target: 127.0.0.1:4017 (not started). LDAP and database are not used by this launcher.');
console.log('Source changes require stopping and running this command again.');
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  await new Promise(resolve => server.httpServer.close(resolve));
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

