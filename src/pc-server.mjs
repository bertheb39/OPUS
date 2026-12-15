import express from 'express';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { runCommands } from './mikrotik.js';

const RELEASE_FILE_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

export function assertReleaseDownloadUrl(value) {
  const url = new URL(String(value || ''));
  const host = url.hostname.toLowerCase();
  const pathOk = /^\/bertheb39\/OPUS\/releases\/download\/v\d+\.\d+(?:\.\d+)?\/Tickets-[A-Za-z0-9._-]+\.(apk|exe)$/i.test(url.pathname);
  if (url.protocol !== 'https:' || host !== 'github.com' || !pathOk) {
    throw new Error('Adresse de mise à jour invalide.');
  }
  return url.toString();
}

function releaseFileHostOk(value) {
  try {
    return RELEASE_FILE_HOSTS.has(new URL(value).hostname.toLowerCase());
  } catch {
    return false;
  }
}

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
      const updateRoute = request.method === 'GET' && url.startsWith('/api/update-file');
      if (gmailRoute || updateRoute) {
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

  app.get('/api/update-file', async (request, response) => {
    let target = '';
    try {
      target = assertReleaseDownloadUrl(request.query.url);
    } catch (error) {
      response.status(400).json({ error: error.message || 'Adresse de mise à jour invalide.' });
      return;
    }
    try {
      const upstream = await fetch(target, {
        redirect: 'follow',
        headers: { 'User-Agent': 'Tickets', Accept: 'application/octet-stream' },
      });
      if (!releaseFileHostOk(upstream.url)) {
        response.status(400).json({ error: 'Adresse de mise à jour invalide.' });
        return;
      }
      if (!upstream.ok || !upstream.body) {
        response.status(502).json({ error: 'Le fichier de mise à jour est indisponible.' });
        return;
      }
      const length = upstream.headers.get('content-length');
      if (length) response.setHeader('Content-Length', length);
      const name = decodeURIComponent(new URL(target).pathname.split('/').pop() || 'Tickets-mise-a-jour');
      response.setHeader('Content-Type', 'application/octet-stream');
      response.setHeader('Content-Disposition', `attachment; filename="${name.replace(/"/g, '')}"`);
      const reader = upstream.body.getReader();
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        if (!response.write(Buffer.from(step.value))) {
          await new Promise((resolve) => response.once('drain', resolve));
        }
      }
      response.end();
    } catch (error) {
      if (!response.headersSent) {
        response.status(502).json({ error: error.message || 'Téléchargement impossible.' });
      } else {
        response.destroy();
      }
    }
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
