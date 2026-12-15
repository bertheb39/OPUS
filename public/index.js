const app = document.getElementById('app');
let needsSetup = false;
let busy = false;

function renderWelcome() {
  app.innerHTML = `
    <section class="card">
      <h1>Tickets</h1>
      <button class="btn-sell btn-block" type="button" data-action="invite" ${busy ? 'disabled' : ''}>Rejoindre avec un code</button>
      <p class="help">Revendeurs : ouvrez le fichier d’invitation reçu, puis entrez votre mot de passe.</p>
      <button class="btn-quiet btn-block" type="button" data-action="nouveau" ${busy ? 'disabled' : ''}>Première installation</button>
      <p class="help">Uniquement pour créer le tout premier administrateur sur un téléphone encore vide.</p>
      ${typeof licenseAllowsDrive === 'function' && !licenseAllowsDrive() ? '' : `
      <button class="btn-quiet btn-block" type="button" data-action="restore" ${busy ? 'disabled' : ''}>Restaurer (admin / Gmail)</button>
      <p class="help">Réservé à l’administration pour récupérer une copie Drive. Ne partagez pas ce Gmail aux revendeurs.</p>`}
    </section>
  `;
}

function renderInvite() {
  app.innerHTML = `
    <section class="card card-auth">
      <h1>Invitation</h1>
      <p class="help">Sur Android, touchez simplement le fichier d’invitation reçu dans WhatsApp. Sinon, ouvrez le fichier .opusinvite reçu de l’administration.</p>
      <button class="btn-sell btn-block" type="button" data-action="invite-file" ${busy ? 'disabled' : ''}>Ouvrir le fichier reçu</button>
      <input id="invite-file" type="file" hidden>
      <form data-form="invite">
        <label for="invite-code">Ancien code collé</label>
        <textarea id="invite-code" name="token" rows="4" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Seulement si vous avez encore un code OPUS1 collé"></textarea>
        <button class="btn-quiet btn-block" type="submit" ${busy ? 'disabled' : ''}>Valider un code collé</button>
      </form>
      <button class="btn-quiet btn-block" type="button" data-action="welcome">Retour</button>
    </section>
  `;
}

function renderEnter(options = {}) {
  const setup = Boolean(options.setup);
  const reset = Boolean(options.reset);
  if (reset) {
    app.innerHTML = `
      <section class="card card-auth">
        <h1>Mot de passe oublié</h1>
        <p class="help">Contactez d’abord HORIZON TEAM. Quand la réinit est autorisée (24 h), le même nom et le même numéro qu’à l’abonnement suffisent.</p>
        <form data-form="reset-admin">
          <label>Nom et prénom</label>
          <input name="clientName" required placeholder="Nom et prénom" autocomplete="name">
          <label>Téléphone</label>
          <input name="phone" required placeholder="Téléphone" inputmode="tel" autocomplete="tel">
          <label>Nouveau mot de passe</label>
          ${passwordField({ name: 'password', autocomplete: 'new-password', required: true, minlength: 8 })}
          <label>Confirmer</label>
          ${passwordField({ name: 'confirm', autocomplete: 'new-password', required: true, minlength: 8 })}
          <button class="btn-sell btn-block" type="submit" ${busy ? 'disabled' : ''}>Enregistrer</button>
        </form>
        <button class="btn-quiet btn-block" type="button" data-action="enter" ${busy ? 'disabled' : ''}>Retour</button>
      </section>
    `;
    return;
  }
  app.innerHTML = `
    <section class="card card-auth">
      <h1>Tickets</h1>
      <p class="help">${setup
        ? 'Choisissez le mot de passe d’administration de ce téléphone (8 caractères minimum). Ne le partagez pas aux revendeurs.'
        : 'Mot de passe administration ou revendeur.'}</p>
      <form data-form="enter">
        <label for="password">${setup ? 'Nouveau mot de passe' : 'Mot de passe'}</label>
        ${passwordField({ id: 'password', name: 'password', autocomplete: setup ? 'new-password' : 'current-password', required: true, minlength: setup ? 8 : undefined })}
        ${setup ? `
        <label for="confirm">Confirmer</label>
        ${passwordField({ id: 'confirm', name: 'confirm', autocomplete: 'new-password', required: true, minlength: 8 })}` : ''}
        <button class="btn-sell btn-block" type="submit" ${busy ? 'disabled' : ''}>${setup ? 'Créer' : 'Entrer'}</button>
      </form>
      ${setup ? '' : `<button class="btn-quiet btn-block" type="button" data-action="reset-admin" ${busy ? 'disabled' : ''}>Mot de passe admin oublié</button>`}
      <button class="btn-quiet btn-block" type="button" data-action="welcome">Retour</button>
    </section>
  `;
}

function extractInviteToken(raw) {
  const text = String(raw || '');
  const match = text.match(/OPUS1(?:\.gz)?\.[A-Za-z0-9_-]+/);
  return match ? match[0] : text.trim();
}

async function acceptInviteText(raw, emptyMessage) {
  const token = extractInviteToken(raw);
  if (!/^OPUS1(?:\.gz)?\./i.test(token)) {
    throw new Error(emptyMessage || 'Ce fichier ne contient pas de code OPUS1.');
  }
  const result = await api('/api/invite/accept', { method: 'POST', body: { token } });
  needsSetup = false;
  busy = false;
  renderEnter({ setup: false });
  const lots = Number(result.assigned) || 0;
  const stock = Number(result.stock) || 0;
  const detail = lots || stock
    ? ` (${lots} lot${lots > 1 ? 's' : ''}${stock ? `, stock ${stock}` : ''})`
    : '';
  showToast(`Compte ${result.name || 'revendeur'} prêt${detail}. Entrez votre mot de passe.`, 'ok', 4500);
}

function watchOpenedInvites() {
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RouterOs;
  if (!plugin || !plugin.consumeOpenedInvite) return;
  const consume = async () => {
    if (busy) return;
    let result;
    try {
      result = await plugin.consumeOpenedInvite();
    } catch {
      return;
    }
    const text = result && result.text ? String(result.text) : '';
    if (!text) return;
    busy = true;
    renderInvite();
    try {
      await acceptInviteText(text);
    } catch (error) {
      showToast(error.message, 'err', 4500);
      busy = false;
    }
  };
  if (plugin.addListener) plugin.addListener('inviteOpened', consume);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) consume();
  });
  consume();
}
watchOpenedInvites();

async function finishRestoreAfterGoogle() {
  busy = true;
  renderWelcome();
  try {
    if (typeof adoptGoogleBackup !== 'function') throw new Error('Module Drive manquant.');
    const outcome = await adoptGoogleBackup();
    if (outcome !== 'restored') {
      showToast('Restauration incomplète. Réessayez.', 'err');
      busy = false;
      renderWelcome();
      return;
    }
    await api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
    clearActivity();
    clearOwner();
    needsSetup = false;
    busy = false;
    renderEnter({ setup: false });
    showToast('Entrez votre mot de passe (admin ou revendeur).', 'ok', 4000);
  } catch (error) {
    showToast(error.message, 'err');
    busy = false;
    renderWelcome();
  }
}

app.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button || busy) return;
  const action = button.dataset.action;
  if (action === 'welcome') {
    renderWelcome();
    return;
  }
  if (action === 'invite') {
    renderInvite();
    return;
  }
  if (action === 'invite-file') {
    document.getElementById('invite-file')?.click();
    return;
  }
  if (action === 'reset-admin') {
    renderEnter({ reset: true });
    return;
  }
  if (action === 'enter') {
    renderEnter({ setup: false });
    return;
  }
  if (action === 'nouveau') {
    const agreed = await showConfirm({
      title: 'Première installation ?',
      text: 'À utiliser seulement pour créer le premier administrateur.\n\nSi vous êtes revendeur, annulez et choisissez « Rejoindre avec un code ».',
      confirmLabel: 'Continuer',
    });
    if (!agreed) return;
    renderEnter({ setup: true });
    return;
  }
  if (action === 'restore') {
    if (typeof connectGoogle !== 'function') {
      showToast('Module Drive manquant.', 'err');
      return;
    }
    busy = true;
    renderWelcome();
    try {
      const mode = await connectGoogle({ next: 'index.html', restore: true });
      if (mode === 'redirect') return;
      await finishRestoreAfterGoogle();
    } catch (error) {
      showToast(error.message, 'err');
      busy = false;
      renderWelcome();
    }
  }
});

app.addEventListener('change', async (event) => {
  const input = event.target;
  if (!input || input.id !== 'invite-file' || !input.files || !input.files[0] || busy) return;
  const file = input.files[0];
  input.value = '';
  busy = true;
  try {
    await acceptInviteText(await file.text());
  } catch (error) {
    showToast(error.message, 'err', 4500);
    busy = false;
  }
});

app.addEventListener('submit', async (event) => {
  const form = event.target.closest('form');
  if (!form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  busy = true;
  try {
    if (form.dataset.form === 'reset-admin') {
      await api('/api/admin/password/reset', { method: 'POST', body: data });
      clearActivity();
      clearOwner();
      busy = false;
      renderEnter({ setup: false });
      showToast('Mot de passe enregistré. Connectez-vous avec le nouveau.', 'ok', 5000);
      return;
    }
    if (form.dataset.form === 'invite') {
      await acceptInviteText(data.token, 'Collez le code OPUS1, ou ouvrez le fichier reçu.');
      return;
    }
    const result = await api('/api/enter', { method: 'POST', body: data });
    markActivity();
    if (result.role === 'admin') {
      markOwner();
      location.replace('admin.html');
    } else {
      clearOwner();
      location.replace('vendeur.html');
    }
  } catch (error) {
    showToast(error.message, 'err', 4500);
    busy = false;
    if (button) button.disabled = false;
  }
});

async function boot() {
  document.body.classList.add('gate');
  if (await enforceAppUpdate()) return;

  const pendingRestore = sessionStorage.getItem('opus.google.justLinked') === '1'
    && sessionStorage.getItem('opus.restoreIntent') === '1';
  if (pendingRestore) {
    await showBrandSplash({ minMs: 900 });
    renderWelcome();
    await finishRestoreAfterGoogle();
    return;
  }

  if (activityExpired()) {
    await api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
    clearActivity();
    clearOwner();
  }

  let statusNeedsSetup = true;
  try {
    const status = await api('/api/status');
    statusNeedsSetup = Boolean(status.needsSetup);
    if (status.restored) {
      showToast('Compte et accès routeur restaurés après la mise à jour.', 'ok', 6000);
    }
  } catch {
    statusNeedsSetup = true;
  }
  needsSetup = statusNeedsSetup;

  if (!needsSetup) {
    try {
      await api('/api/admin/me');
      markOwner();
      location.replace('admin.html');
      return;
    } catch { /* session vendeur ou absente */ }
    try {
      await api('/api/vendeur/me');
      location.replace('vendeur.html');
      return;
    } catch { /* écran de mot de passe */ }
  }

  await showBrandSplash({ minMs: 900 });

  if (!needsSetup) {
    renderEnter({ setup: false });
    const notice = consumeNotice();
    if (notice) showToast(notice, 'err');
    return;
  }

  renderWelcome();
  const notice = consumeNotice();
  if (notice) showToast(notice, 'err');
}

boot();
