const app = document.getElementById('app');
const logoutButton = document.getElementById('logout');
const adminLink = document.getElementById('to-admin');

const state = {
  authed: false,
  me: null,
  screen: 'list',
  forfaits: [],
  report: null,
  salesFrom: '',
  salesTo: '',
  periodKind: 'today',
  usage: {},
  usageWarning: '',
  reportSyncing: false,
  reportProgress: null,
  actifs: null,
  actifsWarning: '',
  selected: null,
  ticket: null,
  verifyResult: null,
  lots: [],
  pending: [],
  busy: false,
  routerSync: false,
};

function renderLogin() {
  app.innerHTML = `
    <section class="card card-auth">
      <h1>Vente</h1>
      <form data-form="login">
        <label for="password">Mot de passe</label>
        ${passwordField({ id: 'password', name: 'password', autocomplete: 'current-password', required: true })}
        <button class="btn-sell btn-block" type="submit" ${state.busy ? 'disabled' : ''}>Entrer</button>
      </form>
    </section>
  `;
}

function dock(screen) {
  const items = [
    ['list', 'Vendre', '<path d="M5 7h14l-1.2 12H6.2L5 7z"/><path d="M9 7V5h6v2"/>'],
    ['actifs', 'Actifs', '<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2"/>'],
    ['history', 'Rapport', '<path d="M6 7h12M6 12h12M6 17h8"/>'],
  ];
  const buttons = items.map(([id, label, icon]) => `
        <button type="button" data-action="screen" data-screen="${id}" aria-selected="${screen === id ? 'true' : 'false'}">
          <svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>
          <span>${label}</span>
        </button>
      `).join('');
  if (!webPlatform()) {
    return `
    <nav class="dock" aria-label="Navigation">
      ${buttons}
    </nav>
  `;
  }
  const admin = typeof isOwner === 'function' && isOwner()
    ? `<div class="dock-group"><p class="dock-label">Compte</p><a class="dock-link" href="admin.html"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="8" width="16" height="10" rx="2"/><path d="M8 8V6M12 8V5M16 8V6"/></svg><span>Admin</span></a></div>`
    : '';
  return `
    <nav class="dock dock-side" aria-label="Navigation">
      <div class="dock-group"><p class="dock-label">Caisse</p>${buttons}</div>
      ${admin}
    </nav>
  `;
}

function sellRows() {
  const lotByProfile = new Map();
  (state.lots || []).forEach((lot) => {
    const key = String(lot.profile || '').trim();
    if (!key) return;
    lotByProfile.set(key, lot);
  });
  const seen = new Set();
  const rows = [];
  (state.forfaits || []).forEach((forfait) => {
    const key = String(forfait.name || '').trim();
    if (!key) return;
    seen.add(key);
    rows.push({ key, forfait, lot: lotByProfile.get(key) || null });
  });
  lotByProfile.forEach((lot, key) => {
    if (seen.has(key)) return;
    // Lots sans fiche forfait : seulement s’il reste des tickets à remettre.
    if (!(lot.remaining > 0)) return;
    rows.push({ key, forfait: null, lot });
  });
  rows.sort((a, b) => a.key.localeCompare(b.key, 'fr'));
  return rows;
}

function holdBanner() {
  if (typeof licenseBlocksLiveOps !== 'function' || !licenseBlocksLiveOps()) return '';
  if (typeof licenseHoldBannerHtml === 'function') {
    return licenseHoldBannerHtml(isOwner() ? 'owner' : 'reseller');
  }
  return '';
}

function salesFrozen() {
  if (typeof licenseBlocksLiveOps === 'function' && licenseBlocksLiveOps()) return true;
  return typeof resellerDroppedByPlan === 'function' && state.me?.id && resellerDroppedByPlan(state.me.id);
}

function showResellerCutGate() {
  const dropped = typeof resellerDroppedByPlan === 'function' && state.me?.id && resellerDroppedByPlan(state.me.id);
  if (!dropped) {
    document.getElementById('quota-gate')?.remove();
    document.body.classList.remove('quota-locked');
    return;
  }
  if (document.getElementById('quota-gate')) return;
  const overlay = document.createElement('div');
  overlay.id = 'quota-gate';
  overlay.className = 'update-gate';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = `
    <section class="quota-gate-card">
      <h1>Compte hors offre</h1>
      <p>Ce compte reste enregistré, mais il ne communique plus. La vente reprend si l’administrateur l’inclut dans une offre.</p>
    </section>
  `;
  document.body.classList.add('quota-locked');
  document.body.appendChild(overlay);
}

function renderSellCard(row) {
  const forfait = row.forfait;
  const lot = row.lot;
  const name = row.key || 'Sans forfait';
  const price = forfait && forfait.price != null ? forfait.price : (lot ? lot.price : null);
  const validity = (forfait && forfait.validity) || (lot && lot.validity) || '—';
  const limitUptime = (forfait && forfait.limitUptime) || (lot && lot.limitUptime) || '';
  const stock = forfait ? Number(forfait.remaining) || 0 : 0;
  const lotLeft = lot ? Number(lot.remaining) || 0 : 0;
  const lotPending = lot ? Number(lot.pending) || 0 : 0;
  const lotReady = Boolean(lot && lot.ready);

  // Priorité aux tickets déjà sur le routeur (lots) pour éviter les doublons.
  if (lotLeft > 0) {
    return `
      <article class="card">
        <div class="profile-head">
          <h2>${esc(name)}</h2>
          <div class="price">${price == null ? '—' : esc(money(price))}</div>
        </div>
        <p class="meta">Valable ${esc(validity)} · ${esc(limitUptime)}</p>
        <p class="meta">Déjà sur le routeur · ${esc(lotLeft)} à remettre${lotPending ? ` · ${esc(lotPending)} en attente` : ''}${stock > 0 ? ` · Stock app ${esc(stock)}` : ''}</p>
        <button
          class="btn-sell btn-block"
          type="button"
          data-action="sell-lot"
          data-profile="${esc(name)}"
          ${!lotReady || state.busy || salesFrozen() ? 'disabled' : ''}
        >${salesFrozen() ? 'Vente coupée' : (lotReady ? 'Remettre' : 'Prix manquant')}</button>
      </article>
    `;
  }

  if (!forfait) return '';

  return `
    <article class="card">
      <div class="profile-head">
        <h2>${esc(name)}</h2>
        <div class="price">${price == null ? '—' : esc(money(price))}</div>
      </div>
      <p class="meta">Valable ${esc(validity)} · ${esc(limitUptime)}</p>
      <p class="meta">Stock ${esc(stock)}</p>
      <button
        class="btn-sell btn-block"
        type="button"
        data-action="choose"
        data-id="${forfait.id}"
        ${stock < 1 || state.busy || salesFrozen() ? 'disabled' : ''}
      >${salesFrozen() ? 'Vente coupée' : (stock < 1 ? 'Stock épuisé' : 'Remettre')}</button>
    </article>
  `;
}

function renderList() {
  const cards = sellRows().map(renderSellCard).filter(Boolean).join('');
  const pendingCards = (state.pending || []).map((item) => `
    <article class="sale-card">
      <div class="sale-top">
        <strong>${esc(item.code)}</strong>
        <span class="badge badge-price">${item.price == null ? '—' : esc(money(item.price))}</span>
      </div>
      <div class="sale-status">
        <span class="badge badge-wait">En attente</span>
        ${item.channel === 'AP' ? sourceBadge('AP') : '<span class="badge badge-hap">LOT</span>'}
      </div>
      <div class="meta">${esc(item.profile || '—')} · ${esc(item.when || '')}</div>
      <button type="button" class="btn-danger" data-action="cancel-pending" data-code="${esc(item.code)}" ${state.busy ? 'disabled' : ''}>Annuler</button>
    </article>
  `).join('');
  app.innerHTML = `
    <div class="sheet" data-screen="list">
      ${holdBanner()}
      <p class="meta">${esc(state.me.name)} · ${esc(state.me.routerName)}</p>
      <section class="card">
        <h2>Retrouver un ticket</h2>
        <form data-form="verifier" class="field-row">
          <input id="verify-code" name="code" required autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" inputmode="text" placeholder="Code" aria-label="Code">
          <button type="submit" ${state.busy || salesFrozen() ? 'disabled' : ''}>OK</button>
        </form>
      </section>
      ${pendingCards ? `
        <section class="card">
          <h2>Remis en attente</h2>
          ${pendingCards}
        </section>
      ` : ''}
      ${cards || `<section class="card"><p class="meta">${state.routerSync ? 'Lecture des tickets sur le routeur…' : 'Aucun forfait.'}</p></section>`}
    </div>
  `;
}

function renderTicket() {
  const ticket = state.ticket;
  const svg = typeof qrSvg === 'function' ? qrSvg(ticket.loginUrl || ticket.code) : '';
  const reused = Boolean(ticket.reused);
  app.innerHTML = `
    <div class="sheet" data-screen="ticket">
    <section class="card">
      <h1>${reused ? 'Ticket trouvé' : 'Code du client'}</h1>
      ${reused ? '<p class="meta">Pas encore connecté — photo, scan ou relevez le code.</p>' : ''}
      <div class="qr-wrap">${svg}</div>
      <div class="ticket-code" id="ticket-code">${esc(ticket.code)}</div>
      <p class="meta">${esc(ticket.profile)} · ${esc(money(ticket.price))} · ${esc(ticket.limitUptime)}</p>
      <div class="actions">
        <button class="btn-quiet" type="button" data-action="copy">Copier</button>
        <button class="btn-sell" type="button" data-action="share-ticket" ${state.busy ? 'disabled' : ''}>Partager</button>
      </div>
      <div class="actions">
        <button class="btn-danger" type="button" data-action="cancel-remise" ${state.busy ? 'disabled' : ''}>Annuler</button>
        <button class="btn-quiet" type="button" data-action="close-ticket">Fermer</button>
      </div>
    </section>
    </div>
  `;
}

function renderVerifySold() {
  const result = state.verifyResult || {};
  app.innerHTML = `
    <div class="sheet" data-screen="verify">
      <section class="card">
        <h1>Résultat</h1>
        <p class="verify-sold">${esc(result.message || 'Ce ticket a déjà été vendu.')}</p>
        ${result.code ? `<div class="ticket-code ticket-code-sm">${esc(result.code)}</div>` : ''}
        <p class="meta">Ne remettez rien : le paiement est déjà soldé.</p>
        <button class="btn-block" type="button" data-action="close-ticket">Fermer</button>
      </section>
    </div>
  `;
}

function renderHistory() {
  const report = state.report;
  const kind = state.periodKind || (
    report && state.salesFrom === report.todayDate && state.salesTo === report.todayDate
      ? 'today'
      : (report && state.salesFrom === report.monthFrom && state.salesTo === report.todayDate ? 'month' : '')
  );
  const list = report?.sales || [];
  const pending = report?.pending;
  const settlement = report?.settlement;
  const periodLabel = report?.period
    ? (report.period.from === report.period.to
      ? report.period.from
      : `${report.period.from} → ${report.period.to}`)
    : '';
  const items = list.map((sale) => `
    <article class="sale-card">
      <div class="sale-top">
        <strong>${esc(sale.code)}</strong>
        <span class="badge badge-price">${esc(money(sale.price))}</span>
      </div>
      <div class="sale-status">
        ${sourceBadge(sale.source)}
        ${usageBadge(state.usage[sale.id])}
      </div>
      <div class="meta">${esc(sale.comment || sale.keyword || '—')} · ${esc(sale.when)}${sale.profile ? ` · ${esc(sale.profile)}` : ''}</div>
    </article>
  `).join('');
  const rateLabel = settlement?.rate == null ? '' : `${settlement.rate} %`;
  const resellerName = settlement?.resellerName || state.me?.name || '';
  const networkName = settlement?.networkName || state.me?.routerName || '';
  const resellerPartLabel = resellerName
    ? `Part de <strong>${esc(resellerName)}</strong>`
    : 'Votre part';
  const networkPartLabel = networkName
    ? `À reverser à <strong>${esc(networkName)}</strong>`
    : 'À reverser';
  app.innerHTML = `
    <div class="sheet" data-screen="history">
    ${state.reportSyncing ? moneyLoadMarkup(state.reportProgress, 'Lecture du routeur') : ''}
    ${holdBanner()}
    <div class="stat-grid">
      ${statCard("Aujourd'hui", report ? report.today.count : null, report ? report.today.amount : null, { period: 'today', selected: kind === 'today' })}
      ${statCard('Ce mois', report ? report.month.count : null, report ? report.month.amount : null, { period: 'month', selected: kind === 'month' })}
    </div>
    <section class="card">
      <h2>Période</h2>
      <div class="presets">
        <button type="button" data-action="period" data-period="today" aria-selected="${kind === 'today' ? 'true' : 'false'}">Aujourd'hui</button>
        <button type="button" data-action="period" data-period="month" aria-selected="${kind === 'month' ? 'true' : 'false'}">Ce mois</button>
      </div>
      <form data-form="report-filter" class="stack">
        <div class="date-pair">
          <div>
            <label>Du</label>
            <input name="from" type="date" value="${esc(state.salesFrom || report?.period.from || '')}" required>
          </div>
          <div>
            <label>Au</label>
            <input name="to" type="date" value="${esc(state.salesTo || report?.period.to || '')}" required>
          </div>
        </div>
        <button type="submit">Afficher</button>
      </form>
      ${report ? `
        <div class="report-line"><span>Comptabilisé${periodLabel ? ` (${esc(periodLabel)})` : ''}<span class="report-tickets">${esc(report.period.count)} ticket${report.period.count === 1 ? '' : 's'}</span></span><strong>${esc(money(report.period.amount))}</strong></div>
        ${settlement?.rate != null ? `<div class="report-line"><span>Taux à reverser</span><strong>${esc(rateLabel)}</strong></div>` : ''}
        ${settlement?.resellerShare != null ? `<div class="report-line report-line-ok"><span>${resellerPartLabel}</span><strong>${esc(money(settlement.resellerShare))}</strong></div>` : ''}
        ${settlement?.networkShare != null ? `<div class="report-line report-line-due"><span>${networkPartLabel}</span><strong>${esc(money(settlement.networkShare))}</strong></div>` : ''}
        <div class="report-line"><span>Remis en attente<span class="report-tickets">${esc(pending?.count || 0)} ticket${(pending?.count || 0) === 1 ? '' : 's'}</span></span><strong>${esc(money(pending?.amount || 0))}</strong></div>
      ` : ''}
      ${report?.syncWarning ? `<p class="meta">${esc(report.syncWarning)}</p>` : ''}
      ${state.busy && !report ? '<p class="meta">Chargement…</p>' : (items || '<p class="meta">Aucune connexion sur cette période.</p>')}
    </section>
    </div>
  `;
}

function renderActifs() {
  const list = state.actifs?.sessions || [];
  const clock = state.actifs?.at ? formatClock(state.actifs.at) : '';
  app.innerHTML = `
    <div class="sheet" data-screen="actifs">
    ${holdBanner()}
    <section class="card">
      <div class="actifs-head">
        <h2>Actifs</h2>
        <span class="actifs-live" title="Sessions en ligne">
          <span class="actifs-live-count">${esc(list.length)} en ligne</span>
          ${clock ? `<span class="actifs-live-clock">${esc(clock)}</span>` : ''}
        </span>
      </div>
      ${state.actifsWarning ? `<p class="meta" data-actifs-warning>${esc(state.actifsWarning)}</p>` : '<p class="meta" data-actifs-warning hidden></p>'}
      <div data-actifs-body>${state.busy && !state.actifs ? '<p class="meta">Chargement…</p>' : actifsTableHtml(list, { admin: false })}</div>
    </section>
    </div>
  `;
}

function render(options = {}) {
  const paint = () => {
    document.body.classList.toggle('gate', !state.authed);
    document.body.classList.toggle('has-dock', state.authed);
    logoutButton.hidden = !state.authed;
    if (adminLink) adminLink.hidden = !isOwner();
    if (webPlatform() && state.authed) {
      const title = document.querySelector('header strong');
      const names = { list: 'Vendre', actifs: 'Actifs', history: 'Rapport', ticket: 'Ticket', verify: 'Ticket' };
      if (title && names[state.screen || 'list']) title.textContent = names[state.screen || 'list'];
    }
    if (!state.authed) {
      renderLogin();
      if (typeof placeAppDock === 'function') placeAppDock('');
      return;
    }
    let screen = 'list';
    if (state.screen === 'verify' && state.verifyResult) renderVerifySold();
    else if (state.screen === 'ticket' && state.ticket) renderTicket();
    else if (state.screen === 'history') {
      screen = 'history';
      renderHistory();
    } else if (state.screen === 'actifs') {
      screen = 'actifs';
      renderActifs();
    } else renderList();
    if (typeof placeAppDock === 'function') placeAppDock(dock(screen));
    showResellerCutGate();
  };
  if (state.authed && typeof preserveSheetScroll === 'function') {
    preserveSheetScroll(paint, Boolean(options.resetScroll));
    return;
  }
  paint();
}

let forfaitStamp = 0;

async function loadForfaits(options = {}) {
  const stamp = Number(options.stamp) || 0;
  const localOnly = options.sync === false;
  const params = new URLSearchParams();
  if (localOnly) params.set('sync', '0');
  if (options.fresh) params.set('fresh', '1');
  const data = await api(`/api/vendeur/forfaits${params.toString() ? `?${params}` : ''}`);
  if (stamp && stamp !== forfaitStamp) return;
  if (localOnly && loadForfaits.liveStamp === stamp) return;
  if (!localOnly && stamp) loadForfaits.liveStamp = stamp;
  state.lots = data.lots || [];
  state.forfaits = data.forfaits;
  state.pending = data.pending || [];
}

function refreshForfaitsSoon() {
  loadForfaits({ sync: false }).then(() => {
    if (state.authed && state.screen === 'list' && !state.ticket && !state.busy) render();
  }).catch(() => {});
}

function refreshForfaitsFromRouter(options = {}) {
  const stamp = ++forfaitStamp;
  state.routerSync = true;
  loadForfaits({ stamp, fresh: Boolean(options.fresh) }).then(() => {
    if (stamp !== forfaitStamp) return;
    state.routerSync = false;
    if (state.authed && state.screen === 'list' && !state.ticket && !state.busy) render();
  }).catch(() => {
    if (stamp !== forfaitStamp) return;
    state.routerSync = false;
    if (state.authed && state.screen === 'list' && !state.ticket && !state.busy) render();
  });
}

function showForfaits() {
  const stamp = ++forfaitStamp;
  state.routerSync = true;
  render({ resetScroll: true });
  loadForfaits({ sync: false, stamp }).then(() => {
    if (stamp === forfaitStamp && state.screen === 'list' && !state.ticket && !state.busy) render();
  }).catch(() => {});
  loadForfaits({ stamp }).then(() => {
    if (stamp !== forfaitStamp) return;
    state.routerSync = false;
    if (state.screen === 'list' && !state.ticket && !state.busy) render();
  }).catch(() => {
    if (stamp !== forfaitStamp) return;
    state.routerSync = false;
    if (state.screen === 'list' && !state.ticket && !state.busy) render();
  });
}

let salesViewStamp = 0;

async function loadSales(options = {}) {
  const stamp = Number(options.stamp) || 0;
  const localOnly = options.sync === false;
  const params = new URLSearchParams();
  if (state.salesFrom) params.set('from', state.salesFrom);
  if (state.salesTo) params.set('to', state.salesTo);
  if (localOnly) params.set('sync', '0');
  const data = await api(`/api/vendeur/ventes?${params.toString()}`);
  if (stamp && stamp !== salesViewStamp) return;
  if (localOnly && loadSales.liveStamp === stamp) return;
  if (!localOnly && stamp) loadSales.liveStamp = stamp;
  state.report = data;
  state.salesFrom = data.period.from;
  state.salesTo = data.period.to;
  state.usage = {};
  state.usageWarning = '';
  if (!localOnly) loadUsage();
}

let reportSyncToken = 0;

function setReportProgress(pct, label) {
  const next = {
    pct: Math.max(0, Math.min(100, Math.round(pct))),
    label,
  };
  state.reportProgress = next;
  paintMoneyLoad(next.pct, label);
}

function refreshSalesView(options = {}) {
  const token = ++reportSyncToken;
  const stamp = ++salesViewStamp;
  let done = false;
  state.reportSyncing = true;
  state.reportProgress = { pct: 10, label: 'Préparation' };
  render(options.resetScroll ? { resetScroll: true } : {});
  loadSales({ sync: false, stamp })
    .then(() => {
      if (token !== reportSyncToken || state.screen !== 'history') return null;
      setReportProgress(36, 'Données locales');
      render();
      setReportProgress(55, 'Lecture du routeur');
      runMoneyCreep(
        () => token === reportSyncToken && state.screen === 'history',
        55,
        92,
        (pct) => setReportProgress(pct, state.reportProgress?.label || 'Lecture du routeur'),
      );
      return loadSales({ stamp });
    })
    .then(() => {
      if (token !== reportSyncToken || state.screen !== 'history') return;
      stopMoneyCreep();
      setReportProgress(100, 'Rapport prêt');
      done = true;
    })
    .catch((error) => {
      if (token === reportSyncToken) showToast(error.message, 'err');
    })
    .finally(() => {
      stopMoneyCreep();
      const hide = () => {
        if (token !== reportSyncToken) return;
        state.reportSyncing = false;
        state.reportProgress = null;
        if (state.screen === 'history') render();
      };
      if (done) setTimeout(hide, 360);
      else hide();
    });
}

let usageToken = 0;
async function loadUsage() {
  const token = ++usageToken;
  const params = new URLSearchParams();
  if (state.salesFrom) params.set('from', state.salesFrom);
  if (state.salesTo) params.set('to', state.salesTo);
  try {
    const usage = await api(`/api/vendeur/usage?${params.toString()}`);
    if (token !== usageToken) return;
    state.usage = usage.statuses || {};
    state.usageWarning = usage.warning || '';
  } catch (error) {
    if (token !== usageToken) return;
    state.usageWarning = error.message;
  }
  const active = document.activeElement;
  const typing = active && (active.tagName === 'INPUT' || active.tagName === 'SELECT');
  if (state.screen === 'history' && state.authed && !typing) render();
}

let actifsToken = 0;
let actifsTimer = 0;
function stopActifsPoll() {
  clearTimeout(actifsTimer);
  actifsTimer = 0;
}

async function loadActifs() {
  const token = ++actifsToken;
  try {
    const data = await api('/api/vendeur/actifs');
    if (token !== actifsToken) return;
    const previous = state.actifs?.sessions || [];
    if (data.warning && !(data.sessions || []).length && previous.length) {
      state.actifsWarning = data.warning;
      state.actifs = { ...state.actifs, warning: data.warning };
    } else {
      state.actifs = data;
      state.actifsWarning = data.warning || '';
    }
  } catch (error) {
    if (token !== actifsToken) return;
    state.actifsWarning = error.message;
  }
  const active = document.activeElement;
  const typing = active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA');
  if (state.screen === 'actifs' && state.authed && !typing) {
    const list = state.actifs?.sessions || [];
    const clock = state.actifs?.at ? formatClock(state.actifs.at) : '';
    const live = document.querySelector('.actifs-live');
    const body = document.querySelector('[data-actifs-body]');
    if (live && body) {
      live.innerHTML = `<span class="actifs-live-count">${esc(list.length)} en ligne</span>${clock ? `<span class="actifs-live-clock">${esc(clock)}</span>` : ''}`;
      body.innerHTML = actifsTableHtml(list, { admin: false });
      const warn = document.querySelector('[data-actifs-warning]');
      if (warn) {
        warn.hidden = !state.actifsWarning;
        warn.textContent = state.actifsWarning || '';
      }
    } else {
      render();
    }
  }
  stopActifsPoll();
  if (state.screen === 'actifs' && state.authed) {
    actifsTimer = setTimeout(() => { loadActifs(); }, 20000);
  }
}

app.addEventListener('submit', async (event) => {
  const form = event.target.closest('form');
  if (!form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  if (form.dataset.form === 'report-filter') {
    state.salesFrom = data.from;
    state.salesTo = data.to;
    state.periodKind = '';
    refreshSalesView();
    return;
  }
  if (form.dataset.form === 'verifier') {
    await runBusyRender(render, async () => {
      try {
        const result = await api('/api/vendeur/verifier', {
          method: 'POST',
          body: { code: data.code },
        });
        if (result.status === 'sold') {
          state.verifyResult = result;
          state.ticket = null;
          state.screen = 'verify';
          return;
        }
        state.verifyResult = null;
        state.ticket = result;
        state.screen = 'ticket';
        refreshForfaitsSoon();
      } catch (error) {
        showToast(error.message, 'err');
      }
    }, {
      resetScroll: true,
      busyLabel: 'Vérification du ticket…',
      before: () => { state.busy = true; },
      after: () => { state.busy = false; },
    });
    return;
  }
  if (form.dataset.form !== 'login') return;
  state.busy = true;
  showAppBusy('Connexion…');
  render();
  try {
    await api('/api/vendeur/login', { method: 'POST', body: data });
    state.me = await api('/api/vendeur/me');
    await loadForfaits({ sync: false });
    state.authed = true;
    state.screen = 'list';
    markActivity();
    idleLogout.done = false;
    refreshForfaitsFromRouter({ fresh: true });
  } catch (error) {
    showToast(error.message, 'err');
  } finally {
    state.busy = false;
    hideAppBusy();
    render({ resetScroll: true });
  }
});

async function onVendeurClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button || state.busy) return;
  const action = button.dataset.action;
  if (action === 'close-ticket') {
    state.ticket = null;
    state.verifyResult = null;
    state.screen = 'list';
    showForfaits();
    return;
  }
  if (action === 'screen') {
    state.screen = button.dataset.screen;
    if (state.screen === 'list') {
      state.ticket = null;
      state.verifyResult = null;
    }
    if (state.screen !== 'actifs') stopActifsPoll();
    if (state.screen === 'actifs') {
      const quiet = Boolean(state.actifs);
      await runBusyRender(render, async () => {
        try { await loadActifs(); } catch (error) { showToast(error.message, 'err'); }
      }, {
        resetScroll: true,
        quiet,
        busyLabel: 'Lecture des sessions…',
        before: () => { state.busy = true; },
        after: () => { state.busy = false; },
      });
      return;
    }
    if (state.screen === 'history') {
      refreshSalesView({ resetScroll: true });
      return;
    }
    showForfaits();
    return;
  }
  if (action === 'choose') {
    if (salesFrozen()) {
      showToast(typeof licenseLiveOpsMessage === 'function' ? licenseLiveOpsMessage() : 'Vente coupée.', 'err');
      return;
    }
    const forfait = state.forfaits.find((item) => item.id === Number(button.dataset.id));
    if (!forfait) return;
    const agreed = await showConfirm({
      title: 'Remettre ce ticket ?',
      text: `${forfait.name} · ${money(forfait.price)}\nDurée ${forfait.limitUptime}, valable ${forfait.validity || '—'}.\nStock : ${forfait.remaining}\nCompté seulement quand le client se connecte.`,
      confirmLabel: 'Remettre',
    });
    if (!agreed) return;
    state.selected = forfait;
    await runBusyRender(render, async () => {
      try {
        state.ticket = await api('/api/vendeur/vendre', {
          method: 'POST',
          body: { profileId: forfait.id },
        });
        state.screen = 'ticket';
        if (forfait.remaining > 0) forfait.remaining -= 1;
        refreshForfaitsSoon();
        showToast('Ticket remis (pas encore compté).', 'ok');
      } catch (error) {
        showToast(error.message, 'err');
      }
    }, {
      resetScroll: true,
      busyLabel: 'Remise du ticket…',
      before: () => { state.busy = true; },
      after: () => { state.busy = false; },
    });
    return;
  }
  if (action === 'sell-lot') {
    if (salesFrozen()) {
      showToast(typeof licenseLiveOpsMessage === 'function' ? licenseLiveOpsMessage() : 'Vente coupée.', 'err');
      return;
    }
    const lot = state.lots.find((item) => item.profile === button.dataset.profile);
    if (!lot || !lot.ready) return;
    const agreed = await showConfirm({
      title: 'Remettre ce ticket ?',
      text: `${lot.profile} · ${money(lot.price)}\nTicket déjà présent sur le routeur.\nÀ remettre : ${lot.remaining}\nCompté seulement à la connexion.`,
      confirmLabel: 'Remettre',
    });
    if (!agreed) return;
    await runBusyRender(render, async () => {
      try {
        state.ticket = await api('/api/vendeur/vendre-lot', {
          method: 'POST',
          body: { profile: lot.profile },
        });
        state.screen = 'ticket';
        if (lot.remaining > 0) lot.remaining -= 1;
        refreshForfaitsSoon();
        showToast('Ticket remis (pas encore compté).', 'ok');
      } catch (error) {
        showToast(error.message, 'err');
      }
    }, {
      resetScroll: true,
      busyLabel: 'Remise du ticket…',
      before: () => { state.busy = true; },
      after: () => { state.busy = false; },
    });
    return;
  }
  if (action === 'period') {
    if (!state.report) return;
    state.periodKind = button.dataset.period === 'month' ? 'month' : 'today';
    if (state.periodKind === 'today') {
      state.salesFrom = state.report.todayDate;
      state.salesTo = state.report.todayDate;
    } else {
      state.salesFrom = state.report.monthFrom;
      state.salesTo = state.report.todayDate;
    }
    refreshSalesView();
    return;
  }
  if (action === 'qr') {
    const sale = (state.report?.sales || []).find((item) => item.id === Number(button.dataset.id));
    if (sale) showQr(sale.code, sale.loginUrl);
    return;
  }
  if (action === 'copy') {
    const code = state.ticket?.code || '';
    try {
      await navigator.clipboard.writeText(code);
      showToast('Code copié.', 'ok');
    } catch {
      showToast('Sélectionnez le code pour le copier.', 'err');
    }
    return;
  }
  if (action === 'share-ticket') {
    if (!state.ticket || state.busy) return;
    state.busy = true;
    try {
      const mode = await shareTicketQr(state.ticket);
      showToast(mode === 'copied' ? 'Lien du ticket copié.' : 'Ticket prêt à envoyer.', 'ok');
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      showToast(error.message || 'Partage impossible.', 'err');
    } finally {
      state.busy = false;
      render();
    }
    return;
  }
  if (action === 'cancel-remise' || action === 'cancel-pending') {
    const code = action === 'cancel-pending'
      ? String(button.dataset.code || '').trim()
      : (state.ticket?.code || '');
    if (!code) return;
    const agreed = await showConfirm({
      title: 'Annuler cette remise ?',
      text: `Code ${code}\nPossible seulement si le client ne s'est pas encore connecté.`,
      confirmLabel: 'Annuler la remise',
      danger: true,
    });
    if (!agreed) return;
    await runBusyRender(render, async () => {
      try {
        const result = await api('/api/vendeur/annuler-remise', {
          method: 'POST',
          body: { code },
        });
        if (state.ticket?.code === code) state.ticket = null;
        state.screen = 'list';
        await loadForfaits();
        showToast(
          result.stockRestored
            ? 'Remise annulée. Ticket retiré et stock remis.'
            : 'Remise annulée. Le ticket est de nouveau disponible.',
          'ok',
        );
      } catch (error) {
        showToast(error.message, 'err');
      }
    }, {
      resetScroll: true,
      busyLabel: 'Annulation de la remise…',
      before: () => { state.busy = true; },
      after: () => { state.busy = false; },
    });
  }
}

app.addEventListener('click', onVendeurClick);
document.addEventListener('click', (event) => {
  if (event.target.closest('#app-dock')) onVendeurClick(event);
});

logoutButton.addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
  clearActivity();
  clearOwner();
  location.replace('index.html');
});

async function idleLogout() {
  if (!state.authed || idleLogout.done) return;
  idleLogout.done = true;
  await api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
  clearActivity();
  clearOwner();
  sessionStorage.setItem('opus.notice', 'Session fermée après 15 minutes sans utilisation.');
  location.replace('index.html');
}

async function boot() {
  watchIdle(idleLogout);
  if (await enforceAppUpdate()) return;
  try {
    await api('/api/status');
  } catch { /* la restauration a déjà eu sa chance */ }
  if (typeof hydrateWorkspaceLicense === 'function') {
    hydrateWorkspaceLicense().then(() => {
      if (state.authed) render();
    }).catch(() => {});
  }
  render();
  try {
    if (activityExpired()) {
      await api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
      clearActivity();
      clearOwner();
      sessionStorage.setItem('opus.notice', 'Session fermée après 15 minutes sans utilisation.');
      location.replace('index.html');
      return;
    }
    state.busy = true;
    showAppBusy('Ouverture…');
    render();
    state.me = await api('/api/vendeur/me');
    state.authed = true;
    const dropped = typeof resellerDroppedByPlan === 'function' && resellerDroppedByPlan(state.me.id);
    if (!dropped) {
      state.routerSync = true;
      await loadForfaits({ sync: false });
    }
    markActivity();
    idleLogout.done = false;
  } catch (error) {
    state.authed = false;
    // Pas de connexion au démarrage : l’écran de connexion suffit, pas de message.
    const notLogged = /Connexion requise/i.test(error?.message || '');
    if (error?.message && !notLogged && !/Failed to fetch|NetworkError/i.test(error.message)) {
      showToast(error.message, 'err', 4000);
    }
  } finally {
    state.busy = false;
    hideAppBusy();
  }
  render({ resetScroll: true });
  if (state.authed && state.me && !(typeof resellerDroppedByPlan === 'function' && resellerDroppedByPlan(state.me.id))) {
    refreshForfaitsFromRouter({ fresh: true });
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (!state.authed || state.busy || state.screen !== 'list' || state.ticket) return;
  refreshForfaitsFromRouter({ fresh: true });
});

boot();
