import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPcServer } from './pc-server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tokenPath = join(root, 'data', 'web-access.txt');

async function readOrCreateToken() {
  const fromEnv = String(process.env.TICKETS_WEB_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const existing = (await readFile(tokenPath, 'utf8')).trim();
    if (existing) return existing;
  } catch {
    // Première ouverture : la clé est créée ci-dessous.
  }
  const token = randomBytes(18).toString('hex');
  await mkdir(dirname(tokenPath), { recursive: true });
  await writeFile(tokenPath, `${token}\n`);
  return token;
}

function shopLinks(port, token) {
  const links = [`http://127.0.0.1:${port}/?acces=${token}`];
  const nets = networkInterfaces();
  Object.values(nets).forEach((list) => {
    (list || []).forEach((item) => {
      if (item.internal || item.family !== 'IPv4') return;
      links.push(`http://${item.address}:${port}/?acces=${token}`);
    });
  });
  return links;
}

const token = await readOrCreateToken();
const port = Number(process.env.TICKETS_WEB_PORT) || 8787;
const host = process.env.TICKETS_WEB_HOST || '0.0.0.0';
const publicRoot = join(root, 'public');
let gmailBridge = null;
let gmailBridgeTimer = null;

function publicFile(urlPath) {
  let requestPath = '/';
  try {
    requestPath = decodeURIComponent(urlPath || '/');
  } catch {
    return '';
  }
  const rel = requestPath.replace(/^[/\\]+/, '');
  if (!rel || rel.includes('\0')) return '';
  const file = normalize(join(publicRoot, rel));
  const fromRoot = relative(publicRoot, file);
  if (!fromRoot || fromRoot.startsWith('..') || fromRoot.includes(`..${sep}`)) return '';
  return file;
}

function closeGmailBridge() {
  clearTimeout(gmailBridgeTimer);
  gmailBridgeTimer = null;
  const current = gmailBridge;
  gmailBridge = null;
  if (!current) return;
  current.close();
}

function openGmailBridge() {
  if (gmailBridge) {
    clearTimeout(gmailBridgeTimer);
    gmailBridgeTimer = setTimeout(closeGmailBridge, 3 * 60 * 1000);
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const bridge = createServer((request, response) => {
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      response.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      if (request.method === 'OPTIONS') {
        response.writeHead(204);
        response.end();
        return;
      }
      const url = new URL(request.url || '/', 'http://127.0.0.1:4173');
      if (url.pathname === '/api/web/health') {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ ok: true, role: 'web-oauth' }));
        return;
      }
      const file = publicFile(url.pathname);
      if (!file || !existsSync(file)) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200);
      createReadStream(file).pipe(response);
    });
    const giveUp = () => {
      fetch('http://127.0.0.1:4173/oauth.html')
        .then((probe) => resolve(probe.ok))
        .catch(() => resolve(false));
    };
    bridge.once('error', giveUp);
    bridge.listen(4173, '127.0.0.1', () => {
      gmailBridge = bridge;
      clearTimeout(gmailBridgeTimer);
      gmailBridgeTimer = setTimeout(closeGmailBridge, 3 * 60 * 1000);
      resolve(true);
    });
  });
}

const started = await startPcServer({
  port,
  host,
  token,
  cors: true,
  prepare(app) {
    app.post('/api/web/gmail-bridge', (_request, response) => {
      openGmailBridge().then((ok) => {
        response.status(ok ? 200 : 409).json({ ok });
      });
    });
    app.post('/api/web/gmail-bridge/close', (_request, response) => {
      closeGmailBridge();
      response.json({ ok: true });
    });
  },
});
const actualPort = started.port;
console.log('Tickets web');
shopLinks(actualPort, token).forEach((link) => console.log(link));
console.log('Même Tickets que le téléphone. Le .exe reste séparé.');
