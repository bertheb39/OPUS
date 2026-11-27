import express from 'express';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { runCommands } from './mikrotik.js';

function assertGoogleUrl(value) {
  const url = new URL(String(value || ''));
  if (!/(^|\.)googleapis\.com$/i.test(url.hostname)) {
    throw new Error('Adresse Google non autorisée.');
  }
  return url.toString();
}

function publicHtmlFile(root, urlPath) {
  let requestPath = '/';
  try {
    requestPath = decodeURIComponent(urlPath || '/');
  } catch {
    return '';
  }
  const rel = requestPath === '/' ? 'index.html' : requestPath.replace(/^[/\\]+/, '');
  if (!rel.toLowerCase().endsWith('.html')) return '';
  const file = join(root, rel);
  const fromRoot = relative(root, file);
  if (!fromRoot || fromRoot.startsWith('..') || fromRoot.includes(`..${sep}`)) return '';
  return file;
}

function withWebPlatform(html) {
  let next = String(html || '');
  next = next.replace(/<html\b([^>]*)>/i, (full, attrs) => {
    if (/platform-web/.test(attrs)) return full;
    if (/\bclass="/i.test(attrs)) return full.replace(/\bclass="/i, 'class="platform-web ');
    return `<html class="platform-web"${attrs}>`;
  });
  if (!next.includes('platform.css')) {
    next = next.replace(/<head>/i, '<head>\n  <link rel="stylesheet" href="platform.css?v=2">');
  }
  return next;
}

function freePort(preferred) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => {
      const fallback = createServer();
      fallback.listen(0, '127.0.0.1', () => {
        const { port } = fallback.address();
        fallback.close(() => resolve(port));
      });
    });
    probe.listen(preferred, '127.0.0.1', () => {
      probe.close(() => resolve(preferred));
    });
  });
}

export async function startPcServer(options = {}) {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = options.root || join(here, '..', 'public');
  const port = await freePort(Number(options.port) || 4173);
  const host = options.host || '127.0.0.1';
  const token = String(options.token || '');
  const app = express();

  if (options.cors) {
    app.use((request, response, next) => {
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (request.method === 'OPTIONS') {
        response.sendStatus(204);
        return;
      }
      next();
    });
  }

  if (token) {
    app.use('/api', (request, response, next) => {
      if (request.method === 'OPTIONS') {
        next();
        return;
      }
      const url = String(request.originalUrl || request.url || '');
      const gmailRoute = request.method === 'POST' && (
        url.startsWith('/api/google/fetch')
        || url.startsWith('/api/web/gmail-bridge')
      );
      if (gmailRoute) {
        next();
        return;
      }
      const header = String(request.get('authorization') || '');
      if (header === `Bearer ${token}`) {
        next();
        return;
      }
      response.status(401).json({ error: 'Accès refusé. Ouvrez le lien affiché par le serveur web.' });
    });
  }

  app.get('/api/web/health', (_request, response) => {
    response.json({ ok: true, role: token ? 'web' : 'pc' });
  });

  app.post('/api/router', express.json({ limit: '1mb' }), async (request, response) => {
    const body = request.body || {};
    const host = String(body.host || '').trim();
    const commands = body.commands;
    if (!host || !Array.isArray(commands)) {
      response.status(400).json({ error: 'Indiquez l\'adresse du routeur.' });
      return;
    }
    try {
      const results = await runCommands({
        host,
        port: Number(body.port) || 8728,
        username: String(body.username || ''),
        password: String(body.password || ''),
      }, commands, Number(body.timeout) || 15000);
      response.json({ results });
    } catch (error) {
      response.status(502).json({ error: error.message || 'Impossible de joindre le routeur.' });
    }
  });

  app.post('/api/google/fetch', express.json({ limit: '25mb' }), async (request, response) => {
    try {
      const target = assertGoogleUrl(request.body && request.body.url);
      const method = String((request.body && request.body.method) || 'GET').toUpperCase();
      const headers = { ...((request.body && request.body.headers) || {}) };
      delete headers.host;
      delete headers.Host;
      const upstream = await fetch(target, {
        method,
        headers,
        body: request.body && request.body.body != null ? String(request.body.body) : undefined,
      });
      const buffer = Buffer.from(await upstream.arrayBuffer());
      response.status(upstream.status);
      const contentType = upstream.headers.get('content-type');
      if (contentType) response.setHeader('content-type', contentType);
      response.send(buffer);
    } catch (error) {
      response.status(502).json({ error: error.message || 'Google Drive n\'a pas répondu depuis le PC.' });
    }
  });

  if (token) {
    app.use(async (request, response, next) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        next();
        return;
      }
      const file = publicHtmlFile(root, request.path);
      if (!file) {
        next();
        return;
      }
      try {
        const html = await readFile(file, 'utf8');
        response.type('html').send(withWebPlatform(html));
      } catch (error) {
        if (error && error.code === 'ENOENT') {
          next();
          return;
        }
        next(error);
      }
    });
  }

  app.use(express.static(root));

  if (typeof options.prepare === 'function') options.prepare(app);

  const server = await new Promise((resolve, reject) => {
    const httpServer = app.listen(port, host, () => resolve(httpServer));
    httpServer.on('error', reject);
  });

  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
  };
}
