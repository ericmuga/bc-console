import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';

const app = express();
const dist = fileURLToPath(new URL('./dist/', import.meta.url));
const assets = fileURLToPath(new URL('./dist/assets/', import.meta.url));
const port = Number(process.env.CLIENT_PORT || 5187);
const apiPort = Number(process.env.API_PORT || 4017);

app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('Content-Security-Policy', "script-src 'self'; object-src 'none'; base-uri 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use('/api', (req, res) => {
  const upstream = http.request({
    hostname: '127.0.0.1',
    port: apiPort,
    method: req.method,
    path: req.originalUrl,
    headers: req.headers,
  }, response => {
    res.writeHead(response.statusCode, response.headers);
    response.on('error', error => res.destroy(error));
    response.pipe(res);
  });
  upstream.on('error', () => {
    if (res.headersSent) res.destroy();
    else res.status(502).json({ message: 'API unavailable' });
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});

app.use('/assets', express.static(assets, { immutable: true, maxAge: '1y' }));
app.use('/assets', (_req, res) => res.sendStatus(404));
app.use(express.static(dist, {
  setHeaders(res) {
    res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.get('*', (req, res, next) => {
  if (!req.accepts('html') || req.path.split('/').pop().includes('.')) return next();
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile('index.html', { root: dist });
});

app.listen(port, '127.0.0.1', () => console.log(`Client listening on 127.0.0.1:${port}`));
