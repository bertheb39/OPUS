function webPlatform() {
  return document.documentElement.classList.contains('platform-web');
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function passwordField(options = {}) {
  const {
    id = '',
    name = 'password',
    autocomplete = 'current-password',
    required = false,
    minlength = '',
    placeholder = '',
    value = '',
  } = options;
  const attrs = [
    id ? `id="${esc(id)}"` : '',
    `name="${esc(name)}"`,
    'type="password"',
    `autocomplete="${esc(autocomplete)}"`,
    required ? 'required' : '',
    minlength !== '' && minlength != null ? `minlength="${esc(String(minlength))}"` : '',
    placeholder ? `placeholder="${esc(placeholder)}"` : '',
    value !== '' && value != null ? `value="${esc(value)}"` : '',
  ].filter(Boolean).join(' ');
  return `<div class="password-field">
    <input ${attrs}>
    <button type="button" class="password-toggle" data-toggle-password aria-label="Afficher le mot de passe" title="Afficher le mot de passe">
      <svg class="password-icon-show" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>
      <svg class="password-icon-hide" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 10.6a2 2 0 102.8 2.8"/><path d="M9.9 5.1A10.5 10.5 0 0112 5c6.5 0 10 7 10 7a18.5 18.5 0 01-2.2 3.2"/><path d="M6.1 6.1C3.1 8.2 2 12 2 12s3.5 7 10 7a10.8 10.8 0 004.2-.8"/></svg>
    </button>
  </div>`;
}

if (!window.__opusPasswordToggleBound) {
  window.__opusPasswordToggleBound = true;
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-toggle-password]');
    if (!button) return;
    event.preventDefault();
    const wrap = button.closest('.password-field');
    const input = wrap && wrap.querySelector('input');
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.classList.toggle('is-visible', show);
    const label = show ? 'Masquer le mot de passe' : 'Afficher le mot de passe';
    button.setAttribute('aria-label', label);
    button.title = label;
  });
}

let sheetScrollToken = 0;

function restoreSheetScroll(top) {
  const token = ++sheetScrollToken;
  const apply = () => {
    if (token !== sheetScrollToken) return;
    const sheet = document.querySelector('.sheet');
    if (sheet) sheet.scrollTop = top;
  };
  apply();
  requestAnimationFrame(() => {
    apply();
    requestAnimationFrame(apply);
  });
  setTimeout(apply, 0);
  setTimeout(apply, 80);
  setTimeout(apply, 160);
}

function preserveSheetScroll(run, resetScroll = false) {
  const root = document.querySelector('.sheet');
  const top = resetScroll ? 0 : (root ? root.scrollTop : 0);
  run();
  restoreSheetScroll(top);
}

function rememberSheetScroll() {
  const root = document.querySelector('.sheet');
  return root ? root.scrollTop : 0;
}

function placeAppDock(html) {
  const current = document.getElementById('app-dock');
  if (!html) {
    if (current) current.remove();
    return;
  }
  const box = document.createElement('div');
  box.innerHTML = String(html).trim();
  const next = box.firstElementChild;
  if (!next) {
    if (current) current.remove();
    return;
  }
  next.id = 'app-dock';
  if (current) current.replaceWith(next);
  else document.body.appendChild(next);
}

let appBusyDepth = 0;

function showAppBusy(message = 'Chargement…') {
  appBusyDepth += 1;
  let root = document.getElementById('app-busy');
  if (!root) {
    root = document.createElement('div');
    root.id = 'app-busy';
    root.className = 'app-busy';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.innerHTML = `
      <div class="app-busy-card">
        <div class="app-busy-stage" aria-hidden="true">
          <span class="app-busy-ring"></span>
        </div>
        <p class="app-busy-label" data-app-busy-label></p>
      </div>
    `;
    document.body.appendChild(root);
    root.classList.add('is-on');
  } else {
    root.classList.add('is-on');
  }
  const label = root.querySelector('[data-app-busy-label]');
  if (label) label.textContent = message || 'Chargement…';
  root.setAttribute('aria-busy', 'true');
}

function hideAppBusy(force = false) {
  appBusyDepth = force ? 0 : Math.max(0, appBusyDepth - 1);
  if (appBusyDepth > 0) return;
  const root = document.getElementById('app-busy');
  if (!root) return;
  root.classList.remove('is-on');
  root.setAttribute('aria-busy', 'false');
  root.remove();
}

async function runBusyRender(renderFn, task, options = {}) {
  const reset = Boolean(options.resetScroll);
  const top = reset ? 0 : rememberSheetScroll();
  const busyLabel = options.quiet ? '' : (options.busyLabel || options.message || '');
  if (busyLabel) showAppBusy(busyLabel);
  if (typeof options.before === 'function') options.before();
  renderFn(reset ? { resetScroll: true } : {});
  if (!reset) restoreSheetScroll(top);
  try {
    return await task();
  } finally {
    if (typeof options.after === 'function') options.after();
    renderFn(reset ? { resetScroll: true } : {});
    if (!reset) restoreSheetScroll(top);
    if (busyLabel) hideAppBusy();
  }
}

function dismissBrandSplash() {
  const root = document.getElementById('brand-splash');
  if (!root) return Promise.resolve();
  return new Promise((resolve) => {
    root.classList.add('is-leaving');
    const finish = () => {
      root.remove();
      resolve();
    };
    root.addEventListener('transitionend', finish, { once: true });
    setTimeout(finish, 500);
  });
}

function showBrandSplash({ minMs = 2600 } = {}) {
  if (sessionStorage.getItem('opus.brandSplashSeen') === '1') {
    const existing = document.getElementById('brand-splash');
    if (existing) existing.remove();
    return Promise.resolve();
  }
  sessionStorage.setItem('opus.brandSplashSeen', '1');

  let root = document.getElementById('brand-splash');
  if (!root) {
    root = document.createElement('div');
    root.id = 'brand-splash';
    root.className = 'brand-splash';
    root.setAttribute('role', 'img');
    root.setAttribute('aria-label', 'Outil de gestion du hotspot');
    root.innerHTML = `
      <div class="brand-splash-stage">
        <span class="brand-splash-ring brand-splash-ring-a" aria-hidden="true"></span>
        <span class="brand-splash-ring brand-splash-ring-b" aria-hidden="true"></span>
        <span class="brand-splash-glow" aria-hidden="true"></span>
        <img class="brand-splash-logo" src="app-icon.png?v=1" alt="" width="168" height="168" decoding="async">
      </div>
      <p class="brand-splash-copy">Outil de gestion du hotspot</p>
    `;
    document.body.appendChild(root);
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = reduced ? 400 : minMs;
  return new Promise((resolve) => {
    setTimeout(async () => {
      await dismissBrandSplash();
      resolve();
    }, wait);
  });
}

// Détails techniques (réseau, Google, Firebase, code HTTP, pile d’exécution…) :
// ils ne doivent jamais s’afficher à l’écran. Ils restent dans la console.
const technicalErrorPattern = /https?:\/\/|\bHTTP\b|(?:status|code|erreur|error)\s*:?\s*[1-5]\d\d\b|failed to fetch|networkerror|load failed|typeerror|rangeerror|syntaxerror|referenceerror|domexception|indexeddb|unexpected token|\bjson\b|econn|etimedout|enotfound|timeout|timed out|gzip|\bstack\b|\bundefined\b|\bnull\b|\bNaN\b|\bError\b|exception|\[object|redirect_uri|oauth|firebase|firestore|auth\/|permission_denied|\b[A-Z]{3,}(?:_[A-Z]{2,})+\b|[{}]/i;

function isTechnicalError(text) {
  return technicalErrorPattern.test(String(text || ''));
}

function friendlyError(error, fallback = 'Une erreur est survenue. Réessayez.') {
  const raw = String((error && error.message) || error || '').trim();
  if (raw && typeof console !== 'undefined') console.error('[Tickets]', error);
  if (!raw || isTechnicalError(raw)) return fallback;
  return raw;
}

function showToast(message, kind = 'ok', durationMs = 2200) {
  let text = message instanceof Error ? message.message : String(message ?? '');
  if (kind === 'err' && isTechnicalError(text)) {
    if (typeof console !== 'undefined') console.error('[Tickets]', text);
    text = 'Une erreur est survenue. Réessayez.';
  }
  let root = document.getElementById('toast-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'toast-root';
    document.body.appendChild(root);
  }
  root.replaceChildren();
  const toast = document.createElement('div');
  toast.className = `toast toast-${kind}`;
  toast.textContent = text;
  root.appendChild(toast);
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toast.classList.add('toast-out');
    setTimeout(() => {
      if (toast.isConnected) toast.remove();
    }, 240);
  }, durationMs);
}

function showConfirm({ title, text, confirmLabel = 'Confirmer', danger = false, passwordPrompt = '', hideCancel = false }) {
  return new Promise((resolve) => {
    const askPassword = Boolean(passwordPrompt);
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <section class="modal ${askPassword ? 'modal-form' : ''}" role="dialog" aria-modal="true">
        <h2>${esc(title)}</h2>
        <p>${esc(text)}</p>
        ${askPassword ? `
          <label for="confirm-factory-password">${esc(passwordPrompt)}</label>
          ${typeof passwordField === 'function'
            ? passwordField({ id: 'confirm-factory-password', name: 'factoryPassword', autocomplete: 'current-password', required: true })
            : `<input id="confirm-factory-password" name="factoryPassword" type="password" autocomplete="current-password" required>`}
        ` : ''}
        <div class="modal-actions${hideCancel ? ' is-single' : ''}">
          ${hideCancel ? '' : '<button type="button" class="btn-quiet" data-cancel>Annuler</button>'}
          <button type="button" class="${danger ? 'btn-danger' : 'btn-sell'}" data-ok>${esc(confirmLabel)}</button>
        </div>
      </section>
    `;
    const close = (value) => {
      overlay.remove();
      resolve(value);
    };
    overlay.querySelector('[data-cancel]')?.addEventListener('click', () => close(askPassword ? null : false));
    overlay.querySelector('[data-ok]').addEventListener('click', () => {
      if (!askPassword) {
        close(true);
        return;
      }
      const input = overlay.querySelector('#confirm-factory-password');
      const value = input ? String(input.value || '') : '';
      if (!value.trim()) {
        if (input) input.focus();
        return;
      }
      close(value);
    });
    const input = overlay.querySelector('#confirm-factory-password');
    if (input) {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          overlay.querySelector('[data-ok]').click();
        }
      });
    }
    document.body.appendChild(overlay);
    if (input) setTimeout(() => input.focus(), 40);
  });
}

async function api(url, options = {}) {
  if (typeof localApi !== 'function') throw new Error('Application incomplète.');
  return localApi(url, options);
}

const APP_VERSION = '2.8.15';
const UPDATE_REPO = 'bertheb39/OPUS';
const activityKey = 'opus.activity';
const currencyKey = 'opus.currency';
const ownerKey = 'opus.owner';
const noticeKey = 'opus.notice';
const IDLE_LIMIT = 15 * 60 * 1000;
const CURRENCIES = [
  ['XOF', 'FCFA'],
  ['CDF', 'Franc congolais'],
  ['EUR', 'Euro'],
  ['USD', 'Dollar'],
];

function markActivity() {
  localStorage.setItem(activityKey, String(Date.now()));
}

function clearActivity() {
  localStorage.removeItem(activityKey);
}

function activityExpired() {
  let session = null;
  try { session = JSON.parse(localStorage.getItem('opus.session') || 'null'); } catch { session = null; }
  const stamp = Number(localStorage.getItem(activityKey) || 0);
  if (!session) return false;
  if (!stamp) return true;
  return Date.now() - stamp >= IDLE_LIMIT;
}

function watchIdle(onIdle) {
  watchIdle.handler = onIdle;
  if (watchIdle.started) return;
  watchIdle.started = true;
  const poke = () => {
    if (activityExpired()) {
      if (watchIdle.handler) watchIdle.handler();
      return;
    }
    markActivity();
  };
  ['pointerdown', 'keydown'].forEach((name) => {
    document.addEventListener(name, poke, { passive: true });
  });
  setInterval(() => {
    if (activityExpired() && watchIdle.handler) watchIdle.handler();
  }, 15000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && activityExpired() && watchIdle.handler) watchIdle.handler();
  });
}

function versionFromReleaseName(name) {
  const match = String(name || '').match(/(\d+\.\d+(?:\.\d+)?)(?=\.(?:apk|exe)\b)/i);
  return match ? match[1] : '';
}

function versionFromApkUrl(url) {
  return versionFromReleaseName(url);
}

function isAndroidApp() {
  return Boolean(window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RouterOs);
}

function pickReleaseAsset(assets) {
  const list = Array.isArray(assets) ? assets : [];
  if (isAndroidApp()) {
    return list.find((item) => /Tickets-.*\.apk$/i.test(item.name || ''))
      || list.find((item) => /\.apk$/i.test(item.name || ''))
      || null;
  }
  return list.find((item) => /Tickets-.*\.exe$/i.test(item.name || ''))
    || list.find((item) => /\.exe$/i.test(item.name || ''))
    || list.find((item) => /Tickets-.*\.apk$/i.test(item.name || ''))
    || null;
}

async function resolveLatestReleaseUpdate() {
  const response = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error('Impossible de vérifier la mise à jour.');
  }
  const release = await response.json();
  const asset = pickReleaseAsset(release.assets);
  if (!asset || !asset.browser_download_url) return null;
  const version = versionFromReleaseName(asset.name)
    || String(release.tag_name || '').replace(/^v/i, '').trim();
  if (!version) return null;
  return {
    version,
    downloadUrl: asset.browser_download_url,
    fileName: asset.name || '',
    notes: String(release.body || ''),
    repo: UPDATE_REPO,
  };
}

function inlineReleaseNote(value) {
  return esc(value)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function releaseNoteLines(block) {
  const lines = [];
  String(block || '').split('\n').forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const fresh = /^[-*]\s+/.test(trimmed) || /^#{1,3}\s+/.test(trimmed);
    if (fresh || !lines.length) lines.push(trimmed);
    else lines[lines.length - 1] += ` ${trimmed}`;
  });
  return lines;
}

function releaseNoteBlockHtml(lines) {
  if (!lines.length) return '';
  const bullets = lines.every((line) => /^[-*]\s+/.test(line));
  if (bullets) {
    return `<ul>${lines.map((line) => `<li><span>${inlineReleaseNote(line.replace(/^[-*]\s+/, ''))}</span></li>`).join('')}</ul>`;
  }
  return `<p>${lines.map(inlineReleaseNote).join('<br>')}</p>`;
}

function releaseNotesHtml(body) {
  const text = String(body || '').replace(/\r\n/g, '\n').trim();
  if (!text) {
    return '<p class="update-note-empty">Les corrections de cette version ne sont pas encore rédigées.</p>';
  }
  const cards = [];
  let current = null;
  const push = () => {
    if (current) cards.push(current);
  };
  text.split(/\n{2,}/).forEach((block) => {
    const lines = releaseNoteLines(block);
    if (!lines.length) return;
    const heading = lines[0].match(/^#{1,3}\s+(.*)$/);
    if (heading && lines.length === 1) {
      push();
      current = { title: heading[1], blocks: [] };
      return;
    }
    if (heading) {
      push();
      current = { title: heading[1], blocks: [lines.slice(1)] };
      return;
    }
    if (!current) current = { title: '', blocks: [] };
    current.blocks.push(lines);
  });
  push();
  return cards.map((card) => {
    const title = card.title ? `<h2>${inlineReleaseNote(card.title)}</h2>` : '';
    const bodyHtml = card.blocks.map(releaseNoteBlockHtml).join('');
    return `<section class="update-note">${title}${bodyHtml}</section>`;
  }).join('');
}

function formatUpdateSize(bytes) {
  const size = Math.max(0, Number(bytes) || 0);
  if (size < 1024) return `${Math.round(size)} o`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} Ko`;
  return `${(size / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`;
}

function paintUpdateProgress(overlay, received, total, status) {
  const fill = overlay.querySelector('[data-update-fill]');
  const label = overlay.querySelector('[data-update-label]');
  const pctNode = overlay.querySelector('[data-update-pct]');
  const track = overlay.querySelector('[data-update-track]');
  const known = total > 0;
  const pct = known ? Math.max(0, Math.min(100, Math.round((received / total) * 100))) : 0;
  if (fill) {
    fill.classList.toggle('is-unknown', !known);
    fill.style.width = known ? `${pct}%` : '';
  }
  if (track) track.setAttribute('aria-valuenow', String(pct));
  if (pctNode) pctNode.textContent = known ? `${pct} %` : '…';
  if (!label) return;
  if (status) label.textContent = status;
  else if (known) label.textContent = `${formatUpdateSize(received)} sur ${formatUpdateSize(total)}`;
  else label.textContent = formatUpdateSize(received);
}

function saveUpdateBlob(blob, fileName) {
  const link = document.createElement('a');
  const objectUrl = URL.createObjectURL(blob);
  link.href = objectUrl;
  link.download = fileName || 'Tickets-mise-a-jour';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
}

async function streamUpdateDownload(url, onProgress) {
  const response = await fetch(`/api/update-file?url=${encodeURIComponent(url)}`);
  if (!response.ok || !response.body) {
    let message = 'Téléchargement impossible.';
    try {
      const payload = await response.json();
      if (payload && payload.error) message = payload.error;
    } catch { /* le corps n'est pas du JSON */ }
    throw new Error(message);
  }
  const total = Number(response.headers.get('content-length')) || 0;
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  onProgress(0, total);
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    chunks.push(step.value);
    received += step.value.length;
    onProgress(received, total);
  }
  return new Blob(chunks, { type: 'application/octet-stream' });
}

async function runAppUpdate(target, overlay) {
  const button = overlay.querySelector('[data-update-download]');
  const box = overlay.querySelector('[data-update-download-box]');
  if (button) button.hidden = true;
  if (box) box.hidden = false;
  const paint = (received, total, status) => paintUpdateProgress(overlay, received, total, status);
  paint(0, 0, 'Préparation…');
  try {
    const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RouterOs;
    if (plugin && typeof plugin.downloadUpdate === 'function' && isAndroidApp() && /\.apk$/i.test(target.fileName || target.downloadUrl || '')) {
      const listener = await plugin.addListener('updateProgress', (event) => {
        paint(Number(event && event.received) || 0, Number(event && event.total) || 0);
      });
      try {
        await plugin.downloadUpdate({
          url: target.downloadUrl,
          fileName: target.fileName || '',
        });
      } finally {
        listener.remove();
      }
      paint(1, 1, 'Confirmez l’installation, puis ouvrez la nouvelle version.');
      return;
    }
    const blob = await streamUpdateDownload(target.downloadUrl, (received, total) => paint(received, total));
    const fallbackName = `Tickets-${target.version || 'mise-a-jour'}${isAndroidApp() ? '.apk' : '.exe'}`;
    saveUpdateBlob(blob, target.fileName || fallbackName);
    paint(1, 1, 'Fichier enregistré. Ouvrez-le pour installer, puis relancez Tickets.');
  } catch (error) {
    if (button) button.hidden = false;
    if (box) box.hidden = true;
    showToast(error.message || 'Téléchargement impossible.', 'err');
  }
}

function showMandatoryUpdate(target) {
  let overlay = document.getElementById('update-gate');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'update-gate';
    overlay.className = 'update-gate';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    document.body.appendChild(overlay);
  }
  document.body.classList.add('update-locked');
  overlay.innerHTML = `
    <section class="update-gate-card">
      <h1>Mise à jour</h1>
      <p class="update-version">Version ${esc(target.version)}</p>
      <p class="meta">Version installée : ${esc(APP_VERSION)}</p>
      <div class="update-notes">${releaseNotesHtml(target.notes)}</div>
      <div class="update-download" data-update-download-box hidden>
        <strong data-update-pct>0 %</strong>
        <div class="update-download-track" data-update-track role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="update-download-fill" data-update-fill></div>
        </div>
        <p data-update-label>Préparation…</p>
      </div>
      <button type="button" class="btn-sell btn-block" data-update-download>Mettre à jour</button>
    </section>
  `;
  const button = overlay.querySelector('[data-update-download]');
  button.addEventListener('click', () => {
    runAppUpdate(target, overlay);
  });
}

function clearMandatoryUpdate() {
  const overlay = document.getElementById('update-gate');
  if (overlay) overlay.remove();
  document.body.classList.remove('update-locked');
  enforceAppUpdate.locked = false;
}

function applyUpdateTarget(target) {
  if (!target || !target.version || !target.downloadUrl || !versionIsNewer(target.version, APP_VERSION)) {
    if (!enforceAppUpdate.locked) clearMandatoryUpdate();
    return false;
  }
  enforceAppUpdate.locked = true;
  showMandatoryUpdate(target);
  return true;
}

async function enforceAppUpdate() {
  const pending = resolveLatestReleaseUpdate().catch(() => null);
  let timedOut = false;
  const target = await Promise.race([
    pending,
    new Promise((resolve) => {
      setTimeout(() => {
        timedOut = true;
        resolve('timeout');
      }, 2500);
    }),
  ]);
  if (timedOut) {
    pending.then((found) => { applyUpdateTarget(found); }).catch(() => {});
    return Boolean(enforceAppUpdate.locked);
  }
  return applyUpdateTarget(target);
}

async function checkForUpdate() {
  return enforceAppUpdate();
}

if (!window.__opusUpdateWatchBound) {
  window.__opusUpdateWatchBound = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') enforceAppUpdate();
  });
}

function readCurrency() {
  const value = localStorage.getItem(currencyKey) || 'XOF';
  return CURRENCIES.some(([code]) => code === value) ? value : 'XOF';
}

function saveCurrency(code) {
  if (CURRENCIES.some(([item]) => item === code)) localStorage.setItem(currencyKey, code);
}

function money(value) {
  const amount = Number(value) || 0;
  const digits = readCurrency() === 'XOF' || readCurrency() === 'CDF' ? 0 : 2;
  try {
    return new Intl.NumberFormat('fr-FR', {
      style: 'currency',
      currency: readCurrency(),
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${amount} ${readCurrency()}`;
  }
}

function statCard(label, count, amount, options = {}) {
  const known = count !== null && count !== undefined && count !== '';
  const total = Number(count);
  const tickets = known && Number.isFinite(total)
    ? `${total} ticket${total > 1 ? 's' : ''}`
    : '—';
  const cash = known && amount != null && amount !== '' ? money(amount) : '—';
  const action = options.period
    ? ` role="button" tabindex="0" data-action="period" data-period="${esc(options.period)}" aria-selected="${options.selected ? 'true' : 'false'}"`
    : '';
  return `
    <article class="stat"${action}>
      <span>${esc(label)}</span>
      <strong>${esc(cash)}</strong>
      <em>${esc(tickets)}</em>
    </article>
  `;
}

function markOwner() {
  sessionStorage.setItem(ownerKey, '1');
}

function clearOwner() {
  sessionStorage.removeItem(ownerKey);
}

function isOwner() {
  return sessionStorage.getItem(ownerKey) === '1';
}

function consumeNotice() {
  const message = sessionStorage.getItem(noticeKey) || '';
  if (message) sessionStorage.removeItem(noticeKey);
  return message;
}

function versionIsNewer(remote, local) {
  const left = String(remote || '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = String(local || '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index] || 0;
    const b = right[index] || 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return false;
}

async function openExternal(url) {
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RouterOs;
  if (plugin && plugin.openExternal) {
    await plugin.openExternal({ url });
    return;
  }
  window.open(url, '_blank');
}

function showQr(code, url) {
  const svg = typeof qrSvg === 'function' ? qrSvg(url || code) : '';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <section class="modal" role="dialog" aria-modal="true">
      <h2>Connexion</h2>
      <div class="qr-wrap">${svg}</div>
      <div class="qr-code">${esc(code)}</div>
      <p>Le client scanne pour ouvrir la page du hotspot.</p>
      <button type="button" class="btn-block" data-ok>Fermer</button>
    </section>
  `;
  overlay.querySelector('[data-ok]').addEventListener('click', () => overlay.remove());
  document.body.appendChild(overlay);
}

function inviteFileName(name) {
  const safe = String(name || 'revendeur').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').slice(0, 40);
  return `invitation-${safe || 'revendeur'}.opusinvite`;
}

async function downloadTextFile(text, fileName) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function shareInviteFile(token, name) {
  const payload = String(token || '');
  if (!payload) throw new Error('Invitation vide.');
  const fileName = inviteFileName(name);
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RouterOs;
  if (plugin && plugin.shareTextFile) {
    const chunk = 180000;
    for (let index = 0; index < payload.length; index += chunk) {
      const last = index + chunk >= payload.length;
      await plugin.shareTextFile({
        text: payload.slice(index, index + chunk),
        name: fileName,
        append: index > 0,
        finish: last,
      });
    }
    return 'shared';
  }
  const file = new File([payload], fileName, { type: 'text/plain' });
  if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
    try {
      await navigator.share({ files: [file], title: fileName });
      return 'shared';
    } catch (error) {
      if (error && error.name === 'AbortError') {
        const abort = new Error('Partage annulé.');
        abort.name = 'AbortError';
        throw abort;
      }
    }
  }
  await downloadTextFile(payload, fileName);
  return 'downloaded';
}

async function copyPlainText(text) {
  const payload = String(text || '');
  if (!payload) throw new Error('Rien à copier.');
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RouterOs;
  if (plugin && plugin.copyText) {
    await plugin.copyText({ text: payload });
    return;
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(payload);
      return;
    }
  } catch {
    // Le presse-papiers du navigateur refuse souvent un long code OPUS1.
  }
  const area = document.createElement('textarea');
  area.value = payload;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.left = '0';
  area.style.top = '0';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.focus();
  area.select();
  const copied = document.execCommand('copy');
  area.remove();
  if (!copied) throw new Error('Copie impossible.');
}

async function showResellerInvite(invite) {
  const token = String((invite && invite.token) || '').trim();
  const name = String((invite && invite.name) || 'revendeur');
  const meta = invite && invite.meta ? invite.meta : null;
  const lots = meta ? Number(meta.assigned) || 0 : null;
  const stockTotal = meta ? Number(meta.stockTotal) || 0 : null;
  const pending = meta ? Number(meta.pending) || 0 : null;
  const profiles = meta ? Number(meta.profiles) || 0 : null;
  const summary = meta
    ? `Ce code emporte : ${profiles} forfait${profiles > 1 ? 's' : ''} · ${lots} lot${lots > 1 ? 's' : ''}${pending ? ` (${pending} en cours)` : ''} · stock app ${stockTotal}.`
    : '';
  if (!token) throw new Error('Invitation vide.');
  const fileName = inviteFileName(name);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <section class="modal modal-form" role="dialog" aria-modal="true">
      <h2>Inviter ${esc(name)}</h2>
      ${summary ? `<p class="meta">${esc(summary)}</p>` : ''}
      ${meta && lots === 0 && stockTotal === 0 ? '<p class="meta">Aucun lot ni stock dans ce code : attribuez d’abord des lots (ou ajoutez du stock), puis renvoyez l’invitation.</p>' : ''}
      <p class="meta">Fichier ${esc(fileName)}, ${token.length.toLocaleString('fr-FR')} caractères.</p>
      ${invite.sharedCreds ? '<p class="meta">Compte routeur partagé — compte vendeur dédié non créé (identifiants proprio non saisis ou routeur injoignable). Relancez l’invitation pour réessayer.</p>' : '<p class="meta">Compte routeur dédié vendeur-* inclus.</p>'}
      <div class="modal-actions">
        <button type="button" class="btn-sell" data-share-file>Inviter</button>
        <button type="button" class="btn-quiet" data-ok>Fermer</button>
      </div>
    </section>
  `;
  const close = () => overlay.remove();
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelector('[data-ok]').addEventListener('click', close);
  overlay.querySelector('[data-share-file]').addEventListener('click', async () => {
    const button = overlay.querySelector('[data-share-file]');
    button.disabled = true;
    try {
      await shareInviteFile(token, name);
      await showConfirm({
        title: 'Invitation',
        text: 'Un seul fichier à envoyer dans le chat. Le revendeur l’ouvre dans Tickets avec « Rejoindre avec un code », puis « Ouvrir le fichier reçu ».',
        confirmLabel: 'Compris',
        hideCancel: true,
      });
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      showToast(error.message || 'Fichier impossible à partager.', 'err');
    } finally {
      button.disabled = false;
    }
  });
  document.body.appendChild(overlay);
}

async function shareTicketQr(ticket) {
  if (!ticket) throw new Error('Aucun ticket à partager.');
  const payload = ticket.loginUrl || ticket.code || '';
  if (!payload) throw new Error('Lien du ticket manquant.');
  if (typeof qrPngDataUrl !== 'function') throw new Error('Module QR manquant.');
  const dataUrl = qrPngDataUrl(payload, 10);
  if (!dataUrl) throw new Error('Impossible de créer le QR.');
  const fileName = `ticket-${String(ticket.code || 'wifi').replace(/[^\w.-]+/g, '_')}.png`;
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RouterOs;
  if (plugin && plugin.shareImage) {
    await plugin.shareImage({ base64: dataUrl, text: payload, name: fileName });
    return 'shared';
  }
  const blob = await (await fetch(dataUrl)).blob();
  const file = new File([blob], fileName, { type: 'image/png' });
  if (navigator.share) {
    const shareData = { title: `Ticket ${ticket.code || ''}`.trim(), text: payload, files: [file] };
    if (!navigator.canShare || navigator.canShare({ files: [file] })) {
      await navigator.share(shareData);
      return 'shared';
    }
    await navigator.share({ title: shareData.title, text: payload });
    return 'shared';
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(payload);
    return 'copied';
  }
  throw new Error('Partage indisponible sur cet appareil.');
}

function usageBadge(status) {
  if (status === 'connecte') return '<span class="badge badge-ok">Vendu</span>';
  if (status === 'attente') return '<span class="badge badge-wait">Non connecté</span>';
  if (status === 'absent') return '<span class="badge badge-miss">Introuvable</span>';
  if (status === 'inconnu') return '<span class="badge badge-unk">Non vérifié</span>';
  return '<span class="badge badge-unk">Vérification…</span>';
}

function sourceBadge(source) {
  if (source === 'HAP') return '<span class="badge badge-hap" title="Hors application">HAP</span>';
  if (source === 'AP') return '<span class="badge badge-ap" title="Application">AP</span>';
  return '<span class="badge badge-unk">—</span>';
}

function formatBytes(value) {
  const n = Number(value) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MiB`;
  return `${(n / 1073741824).toFixed(2)} GiB`;
}

function formatClock(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function actifsTableHtml(sessions, { admin = false } = {}) {
  const rows = (sessions || []).map((session, index) => {
    const tag = session.comment || session.keyword || session.reseller || '—';
    return `
    <tr style="--i:${index}">
      <td class="col-user"><span class="user-dot" aria-hidden="true"></span><strong>${esc(session.code)}</strong></td>
      <td class="col-comment">${esc(tag)}</td>
      <td>${esc(session.profile || '—')}</td>
      <td class="mono">${esc(session.uptime || '—')}</td>
      <td class="mono">${esc(session.address || '—')}</td>
    </tr>`;
  }).join('');
  return `
    <div class="actifs-wrap">
      <table class="actifs-table actifs-table-compact">
        <thead>
          <tr>
            <th>User</th>
            <th>Commentaire</th>
            <th>Profil</th>
            <th>Uptime</th>
            <th>IP</th>
          </tr>
        </thead>
        <tbody>
          ${rows || '<tr><td colspan="5" class="empty-row">Aucun client payé connecté pour le moment.</td></tr>'}
        </tbody>
      </table>
    </div>
  `;
}

function aboutInfoButtonHtml() {
  return `<button type="button" class="about-info" data-about-open aria-label="À propos de nous"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11.2v5"/><circle cx="12" cy="8" r="0.9" fill="currentColor" stroke="none"/></svg></button>`;
}

function installAboutEntry() {
  if (document.body.classList.contains('page-admin') || document.querySelector('header [data-about-open]')) return;
  const header = document.querySelector('header');
  if (!header) return;
  let actions = header.querySelector('.header-actions');
  if (!actions) {
    actions = document.createElement('div');
    actions.className = 'header-actions';
    header.appendChild(actions);
  }
  actions.insertAdjacentHTML('afterbegin', aboutInfoButtonHtml());
}

function tutorialHref(value) {
  let raw = String(value || '').trim();
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return url.href;
  } catch {
    return '';
  }
}

function openContactLink(url) {
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RouterOs;
  if (url.startsWith('tel:') && plugin && plugin.openExternal) {
    plugin.openExternal({ url }).catch(() => { window.location.href = url; });
    return;
  }
  if (typeof openExternal === 'function' && url.startsWith('https://')) {
    openExternal(url).catch(() => window.open(url, '_blank'));
    return;
  }
  if (url.startsWith('tel:')) window.location.href = url;
  else window.open(url, '_blank');
}

async function openAboutSheet() {
  document.getElementById('about-sheet')?.remove();
  const root = document.createElement('div');
  root.id = 'about-sheet';
  root.className = 'modal-overlay';
  root.innerHTML = `
    <section class="modal about-card" role="dialog" aria-modal="true" aria-labelledby="about-title">
      <img class="about-logo" src="Logo.png?v=1" alt="" width="112" height="112">
      <p class="about-name" id="about-title">HORIZON&nbsp;TEAM</p>
      <p class="about-line">Cette application est conçue par <strong>HORIZON&nbsp;TEAM</strong></p>
      <p class="about-version">Version ${esc(APP_VERSION)}</p>
      <div class="about-contacts">
        <button type="button" class="about-wa" data-about-wa disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2A8.7 8.7 0 0 0 4.6 16.3L3.4 20.6l4.4-1.2A8.8 8.8 0 1 0 12 3.2zm4.9 12.3c-.2.6-1.2 1.1-1.7 1.2-.4.1-1 .1-1.6-.1-.4-.1-.8-.3-1.4-.5-2.5-1.1-4.1-3.6-4.2-3.7-.1-.2-1-1.3-1-2.5s.6-1.8.9-2c.2-.2.5-.3.9-.3h.3c.2 0 .4 0 .6.4.2.5.7 1.7.8 1.8.1.1.1.3 0 .4-.1.2-.1.3-.2.4l-.4.4c-.1.1-.2.2-.1.5.1.2.6 1 1.3 1.6.9.8 1.6 1 1.9 1.2.2.1.4.1.5-.1.2-.2.6-.7.7-.9.2-.2.3-.2.5-.1.2.1 1.4.6 1.6.8.2.1.4.2.5.3.1.2.1.6-.1 1.1z"/></svg>
          WhatsApp
        </button>
        <button type="button" class="about-call" data-about-call disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11.2a12 12 0 0 0 5.8 5.8l1.8-1.8c.2-.2.6-.3.9-.2 1 .3 2 .5 3.1.5.5 0 .9.4.9.9v2.7c0 .5-.4.9-.9.9C10.2 20 4 13.8 4 6.4c0-.5.4-.9.9-.9H7.6c.5 0 .9.4.9.9 0 1.1.2 2.1.5 3.1.1.3 0 .7-.2.9L7 11.2z"/></svg>
          Appel
        </button>
      </div>
      <button type="button" class="about-tuto" data-about-tuto hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10.2 8.6v6.8l5.6-3.4z"/></svg>
        Tuto
      </button>
      <button type="button" class="btn-block btn-quiet" data-close-about>Fermer</button>
    </section>
  `;
  document.body.appendChild(root);
  const close = () => root.remove();
  root.querySelector('[data-close-about]').addEventListener('click', close);
  root.addEventListener('click', (event) => {
    if (event.target === root) close();
  });
  let phone = '';
  let whatsapp = '';
  let tutorial = '';
  try {
    if (typeof loadPublicContact === 'function') {
      const contact = await loadPublicContact();
      phone = String(contact?.contactPhone || '').trim();
      whatsapp = String(contact?.contactWhatsapp || '').trim() || phone;
      tutorial = tutorialHref(contact?.tutorialUrl);
    }
  } catch { phone = ''; }
  if (!root.isConnected) return;
  const wa = root.querySelector('[data-about-wa]');
  const call = root.querySelector('[data-about-call]');
  const tuto = root.querySelector('[data-about-tuto]');
  if (whatsapp) {
    const digits = String(whatsapp).replace(/\D/g, '').replace(/^00/, '');
    wa.disabled = false;
    wa.addEventListener('click', () => openContactLink(`https://wa.me/${digits}`));
  }
  if (phone) {
    const tel = `tel:${phone.replace(/\s/g, '')}`;
    call.disabled = false;
    call.addEventListener('click', () => openContactLink(tel));
  }
  const founder = typeof isFounderLicense === 'function' && isFounderLicense();
  const canSaveTutorial = founder && typeof saveTutorialLink === 'function';
  if (tutorial) {
    tuto.hidden = false;
    tuto.addEventListener('click', () => openContactLink(tutorial));
  }
  if (canSaveTutorial) {
    const field = document.createElement('div');
    field.className = 'about-tuto-field';
    field.innerHTML = `
      <label>Lien de la playlist</label>
      <input data-about-tuto-url type="url" inputmode="url" placeholder="https://youtube.com/playlist?list=…" autocomplete="off" value="${esc(tutorial)}">
      <button type="button" class="btn-block btn-quiet" data-about-tuto-save>Enregistrer le lien</button>
    `;
    tuto.insertAdjacentElement('afterend', field);
    field.querySelector('[data-about-tuto-save]').addEventListener('click', async () => {
      const input = field.querySelector('[data-about-tuto-url]');
      const button = field.querySelector('[data-about-tuto-save]');
      const next = tutorialHref(input.value);
      if (String(input.value || '').trim() && !next) {
        showToast('Le lien du tuto doit être une adresse http ou https.', 'err');
        return;
      }
      if (typeof readOperatorAuth === 'function' && !readOperatorAuth()) {
        showToast('Connectez l’opérateur dans Clients, puis enregistrez le lien.', 'err', 5000);
        return;
      }
      button.disabled = true;
      try {
        await saveTutorialLink(next);
        if (typeof clearPublicContactCache === 'function') clearPublicContactCache();
        showToast(next ? 'Lien du tuto enregistré.' : 'Lien du tuto retiré.', 'ok');
        close();
        openAboutSheet();
      } catch (error) {
        showToast(error.message, 'err', 5000);
        button.disabled = false;
      }
    });
  }
}

document.addEventListener('click', (event) => {
  if (!event.target.closest('[data-about-open]')) return;
  event.preventDefault();
  event.stopPropagation();
  openAboutSheet();
});

const moneyRingLength = 2 * Math.PI * 46;
let moneyCreepTimer = 0;

function moneyLoadMarkup(progress, fallback) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(progress?.pct) || 0)));
  const label = progress?.label || fallback || 'Préparation';
  const offset = (moneyRingLength * (1 - pct / 100)).toFixed(1);
  return `
    <div class="money-load" role="status" aria-live="polite">
      <div class="money-load-card">
        <div class="money-ring-wrap">
          <svg class="money-ring" viewBox="0 0 120 120" aria-hidden="true">
            <circle class="money-ring-track" cx="60" cy="60" r="46"></circle>
            <circle class="money-ring-value" cx="60" cy="60" r="46" transform="rotate(-90 60 60)" stroke-dasharray="${moneyRingLength.toFixed(1)}" stroke-dashoffset="${offset}"></circle>
          </svg>
          <strong data-money-pct>${pct} %</strong>
        </div>
        <p data-money-level>${esc(label)}</p>
      </div>
    </div>
  `;
}

function paintMoneyLoad(pct, label) {
  const root = document.querySelector('.money-load');
  if (!root) return;
  const next = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  const num = root.querySelector('[data-money-pct]');
  const name = root.querySelector('[data-money-level]');
  const ring = root.querySelector('.money-ring-value');
  if (num) num.textContent = `${next} %`;
  if (name && label) name.textContent = label;
  if (ring) ring.style.strokeDashoffset = (moneyRingLength * (1 - next / 100)).toFixed(1);
}

function stopMoneyCreep() {
  clearInterval(moneyCreepTimer);
  moneyCreepTimer = 0;
}

function runMoneyCreep(isCurrent, from, to, onTick) {
  stopMoneyCreep();
  let pct = from;
  moneyCreepTimer = setInterval(() => {
    if (!isCurrent() || pct >= to) {
      if (!isCurrent()) stopMoneyCreep();
      return;
    }
    pct += 1;
    onTick(pct);
  }, 320);
}

document.addEventListener('DOMContentLoaded', installAboutEntry);
