const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const sessionKey = 'opus.session';
const loginAttempts = new Map();

function fail(status, error) {
  return { status, error };
}

function ok(data) {
  return { status: 200, data };
}

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(sessionKey) || 'null');
  } catch {
    return null;
  }
}

function writeSession(session) {
  if (!session) localStorage.removeItem(sessionKey);
  else localStorage.setItem(sessionKey, JSON.stringify(session));
  if (typeof scheduleDeviceVault === 'function') scheduleDeviceVault();
}

function requireSession(type) {
  const session = readSession();
  if (!session || session.type !== type) return null;
  return session;
}

function tooManyAttempts(key) {
  const entry = loginAttempts.get(key);
  return entry && entry.count >= 8 && entry.until > Date.now();
}

function markAttempt(key, success) {
  if (success) {
    loginAttempts.delete(key);
    return;
  }
  const entry = loginAttempts.get(key) || { count: 0, until: 0 };
  entry.count += 1;
  entry.until = Date.now() + 60 * 1000;
  loginAttempts.set(key, entry);
}

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeResellerName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

function validateResellerName(name) {
  if (!/^[A-Z0-9]+(?: [A-Z0-9]+)*$/.test(name) || name.length > 40) {
    return 'Le nom sur le ticket accepte lettres, chiffres et espaces, comme HORIZON TEAM.';
  }
  return '';
}

function validatePassword(password, min) {
  if (String(password || '').length < min) return `Le mot de passe doit contenir au moins ${min} caractères.`;
  return '';
}

function cleanHost(value) {
  return String(value || '').trim().replace(/^https?:\/\//i, '').split('/')[0].trim();
}

function hostEndpoint(host, port) {
  const raw = String(host || '').trim();
  const fallback = Number(port) || 8728;
  const bracket = raw.match(/^\[([^\]]+)\]:(\d+)$/);
  const plain = raw.match(/^([^:\s]+):(\d+)$/);
  const match = bracket || plain;
  if (match) {
    const parsed = Number(match[2]);
    if (parsed >= 1 && parsed <= 65535) return { host: match[1], port: parsed };
  }
  return { host: raw, port: fallback };
}

function randomBelow(max) {
  const values = crypto.getRandomValues(new Uint32Array(1));
  return values[0] % max;
}

function generateResellerCode(usedCodes) {
  const used = new Set((usedCodes || []).map((code) => String(code)));
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const code = String(100 + randomBelow(900));
    if (!used.has(code)) return code;
  }
  let code = 1000;
  while (used.has(String(code))) code += 1;
  return String(code);
}

function monthCodesMap(reseller, month) {
  const root = reseller && reseller.hmp_codes && typeof reseller.hmp_codes === 'object'
    ? reseller.hmp_codes
    : {};
  const entry = root[month];
  if (typeof entry === 'string') return { '*': entry };
  if (entry && typeof entry === 'object') return { ...entry };
  return {};
}

async function usedCodesForMonth(month) {
  const used = [];
  const current = currentMonthKey();
  for (const reseller of await getAll('resellers')) {
    const map = monthCodesMap(reseller, month);
    Object.values(map).forEach((code) => {
      if (code) used.push(String(code));
    });
    if (!Object.keys(map).length && reseller.hmp_code && month === current) {
      used.push(String(reseller.hmp_code));
    }
  }
  return used;
}

async function ensureResellerMonthCodes(resellerId, ctx = null) {
  let reseller = ctx?.reseller || await getOne('resellers', resellerId);
  if (!reseller) return [];
  const month = currentMonthKey();
  const profiles = (ctx?.profiles || await getAll('profiles'))
    .filter((profile) => profile.router_id === reseller.router_id && profile.active === 1 && profileSellable(profile))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const root = { ...(reseller.hmp_codes && typeof reseller.hmp_codes === 'object' ? reseller.hmp_codes : {}) };
  let monthMap = monthCodesMap(reseller, month);
  if (!Object.keys(monthMap).length && reseller.hmp_code) {
    monthMap['*'] = String(reseller.hmp_code);
  }
  const used = ctx?.used ? ctx.used : await usedCodesForMonth(month);
  Object.values(monthMap).forEach((code) => used.push(String(code)));
  let changed = false;
  const list = [];
  for (const profile of profiles) {
    const key = String(profile.id);
    if (!monthMap[key]) {
      const code = generateResellerCode(used);
      monthMap[key] = code;
      used.push(code);
      changed = true;
    }
    list.push({ profileId: profile.id, profile: profile.name, code: monthMap[key] });
  }
  if (changed || !root[month]) {
    root[month] = monthMap;
    reseller.hmp_codes = root;
    reseller.hmp_code = list[0] ? list[0].code : (monthMap['*'] || reseller.hmp_code || '');
    await putOne('resellers', reseller);
  }
  return list;
}

async function saleCommentCode(reseller, profileId) {
  const month = currentMonthKey();
  const list = await ensureResellerMonthCodes(reseller.id);
  const found = list.find((item) => Number(item.profileId) === Number(profileId));
  if (found) return found.code;
  const fresh = await getOne('resellers', reseller.id);
  const map = monthCodesMap(fresh, month);
  if (map[String(profileId)]) return map[String(profileId)];
  if (map['*']) return map['*'];
  return String(fresh.hmp_code || '');
}

function parseProfileScript(script) {
  const text = String(script || '');
  let price = null;
  let validity = null;
  let uptimeHint = null;
  const journal = text.match(/\|-(\d+)-\|-\$address-\|-\$mac-\|-([^|]+)-\|-([^|]+)-\|-\$comment/);
  if (journal) {
    price = Number(journal[1]);
    validity = journal[2];
    uptimeHint = journal[3];
  }
  const put = text.match(/:put\s*\(\s*",([^"]*)"\s*\)/);
  if (put) {
    const parts = put[1].split(',');
    if (price == null && /^\d+$/.test(parts[2] || '')) price = Number(parts[2]);
    if (!validity && parts[3]) validity = parts[3];
  }
  return {
    price: Number.isFinite(price) ? price : null,
    validity: validity || null,
    uptimeHint: uptimeHint || null,
  };
}

function isLimitUptime(value) {
  return /^(\d+[smhdw])+$/i.test(String(value || '').trim());
}

function formatSaleComment({ code, name, date = new Date() }) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type).value;
  return `vc-${code}-${value('day')}.${value('month')}.${value('year')}-${name}`;
}

/** Nettoyage si une ancienne version a préfixé AP> (l’app ne modifie plus les commentaires). */
function stripAppCommentMark(comment) {
  return String(comment || '').trim().replace(/^AP>/i, '');
}

const SALE_MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};
const SALE_MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function saleIsoDate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || m < 1 || m > 12 || d < 1 || d > 31) return '';
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return '';
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Mêmes dates que Hotspot Manager Pro : ISO, dec/14/2026, 14/12/2026, 14.12.2026.
function normalizeSaleScriptDate(value) {
  const raw = String(value || '').trim().split(/[\sT]/)[0].replace(/[.,;]+$/, '');
  if (!raw) return '';
  const named = raw.match(/^([a-z]{3})\/(\d{1,2})\/(\d{2}|\d{4})$/i);
  if (named) {
    const month = SALE_MONTHS[named[1].toLowerCase()];
    if (!month) return '';
    let year = Number(named[3]);
    if (year < 100) year += 2000;
    return saleIsoDate(year, Number(month), named[2]);
  }
  let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return saleIsoDate(match[1], match[2], match[3]);
  match = raw.match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/);
  if (match) return saleIsoDate(match[1], match[2], match[3]);
  match = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (!match) return '';
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  return saleIsoDate(year, match[2], match[1]);
}

function parseSaleScriptName(name) {
  const raw = String(name || '');
  let parts = raw.split('-|-');
  if (parts.length < 4) parts = raw.split('|--|');
  if (parts.length < 4) return null;
  const date = normalizeSaleScriptDate(parts[0]);
  const time = parts[1];
  const code = String(parts[2] || '').trim();
  const priceRaw = String(parts[3] || '').trim().replace(/\s/g, '').replace(',', '.');
  const address = parts[4];
  const mac = parts[5];
  const validity = parts[6];
  const uptimeHint = parts[7];
  const comment = parts.length > 8 ? parts.slice(8).join('-|-') : '';
  if (!date) return null;
  const price = priceRaw === '' ? null : Number(priceRaw);
  return {
    date,
    time,
    code,
    price: Number.isFinite(price) ? price : null,
    address: address || '',
    mac: mac || '',
    validity: validity || '',
    uptimeHint: uptimeHint || '',
    comment: comment || '',
    scriptName: raw,
  };
}

// Prix du script s'il est renseigné, sinon celui du forfait.
function scriptSalePrice(entry, profile) {
  const fromScript = Number(entry && entry.price);
  if (Number.isFinite(fromScript) && fromScript > 0) return fromScript;
  const fromProfile = Number(profile && profile.price);
  if (Number.isFinite(fromProfile) && fromProfile > 0) return fromProfile;
  return Number.isFinite(fromScript) ? fromScript : 0;
}

function scriptConnectedAt(entry) {
  const stamp = `${entry.date}T${entry.time || '00:00:00'}`;
  const parsed = new Date(stamp);
  if (!Number.isNaN(parsed.getTime())) return parsed;
  return new Date(`${entry.date}T00:00:00`);
}

function resellerNameFromComment(comment) {
  const text = stripAppCommentMark(comment);
  if (!text) return '';
  const shaped = text.match(/^vc-[^-]+-\d{2}\.\d{2}\.\d{2}-(.+)$/i);
  if (shaped) return String(shaped[1] || '').trim();
  const idx = text.lastIndexOf('-');
  return idx >= 0 ? text.slice(idx + 1).trim() : text;
}

function scriptOwnersBetween(from, to) {
  const start = String(from || '').slice(0, 7);
  const end = String(to || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(start) || !/^\d{4}-\d{2}$/.test(end)) return [];
  let year = Number(start.slice(0, 4));
  let month = Number(start.slice(5, 7));
  const endYear = Number(end.slice(0, 4));
  const endMonth = Number(end.slice(5, 7));
  const owners = [];
  while (year < endYear || (year === endYear && month <= endMonth)) {
    owners.push(`${String(month).padStart(2, '0')}${year}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return owners;
}

// Bornes de nom pour lire les scripts du mois même si l'owner n'est pas MMYYYY.
// 2026-12-14-|-… est > « 2026-12- » et < « 2027-01- ».
function scriptNameBounds(from, to) {
  const start = String(from || '').slice(0, 7);
  const end = String(to || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(start) || !/^\d{4}-\d{2}$/.test(end)) return [];
  let year = Number(start.slice(0, 4));
  let month = Number(start.slice(5, 7));
  const endYear = Number(end.slice(0, 4));
  const endMonth = Number(end.slice(5, 7));
  const bounds = [];
  while (year < endYear || (year === endYear && month <= endMonth)) {
    const gt = `${year}-${String(month).padStart(2, '0')}-`;
    let nextYear = year;
    let nextMonth = month + 1;
    if (nextMonth > 12) {
      nextMonth = 1;
      nextYear += 1;
    }
    bounds.push({ gt, lt: `${nextYear}-${String(nextMonth).padStart(2, '0')}-` });
    bounds.push({
      gt: `${SALE_MONTH_NAMES[month - 1]}/01/${year}`,
      lt: `${SALE_MONTH_NAMES[nextMonth - 1]}/01/${nextYear}`,
    });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return bounds;
}

function parseSaleKeywords(value) {
  return [...new Set(
    String(value || '')
      .split(/[,;\n]+/)
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .map((item) => item.replace(/\s+/g, ' '))
      .filter((item) => item.length <= 40)
  )];
}

function parseRatePercent(value) {
  if (value === '' || value == null) return null;
  const n = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 100) / 100;
}

function shareFromAmount(amount, ratePercent) {
  const total = Number(amount) || 0;
  const rate = parseRatePercent(ratePercent);
  if (rate == null) {
    return { rate: null, resellerShare: null, networkShare: null };
  }
  // Le taux = % à reverser au réseau. Le reste = part du revendeur.
  const networkShare = Math.round((total * rate) / 100);
  return {
    rate,
    networkShare,
    resellerShare: total - networkShare,
  };
}

function settlementFromSales(sales, resellers, routers = []) {
  const total = sumPrices(sales);
  const map = new Map(resellers.map((item) => [Number(item.id), item]));
  const routerMap = new Map(routers.map((item) => [Number(item.id), item]));
  const groups = new Map();
  sales.forEach((sale) => {
    const id = Number(sale.reseller_id) || 0;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(sale);
  });
  let resellerShare = 0;
  let networkShare = 0;
  let missingRate = 0;
  let singleRate = null;
  let sameRate = true;
  const networkNames = new Set();
  const resellerNames = new Set();
  for (const [id, rows] of groups) {
    const amount = sumPrices(rows);
    const reseller = map.get(id);
    const stamped = rows.find((row) => row.rate_percent != null && row.rate_percent !== '');
    const share = shareFromAmount(amount, reseller ? reseller.rate_percent : (stamped ? stamped.rate_percent : null));
    const routerId = reseller
      ? Number(reseller.router_id)
      : Number(rows[0]?.router_id) || 0;
    const router = routerMap.get(routerId);
    if (router && router.name) networkNames.add(router.name);
    if (reseller && reseller.hmp_name) resellerNames.add(reseller.hmp_name);
    else if (rows[0]?.reseller_name) resellerNames.add(rows[0].reseller_name);
    if (share.rate == null) {
      missingRate += 1;
      sameRate = false;
      continue;
    }
    resellerShare += share.resellerShare;
    networkShare += share.networkShare;
    if (singleRate == null) singleRate = share.rate;
    else if (singleRate !== share.rate) sameRate = false;
  }
  const networkList = [...networkNames];
  const resellerList = [...resellerNames];
  return {
    total,
    rate: sameRate ? singleRate : null,
    resellerShare: missingRate ? null : resellerShare,
    networkShare: missingRate ? null : networkShare,
    missingRate,
    networkName: networkList.length === 1 ? networkList[0] : '',
    resellerName: resellerList.length === 1 ? resellerList[0] : '',
  };
}

/** Récap recettes : totaux + détail par revendeur et par forfait (parts selon le taux de chaque vendeur). */
function recettesReport(sales, resellers, routers = []) {
  const map = new Map(resellers.map((item) => [Number(item.id), item]));
  const routerMap = new Map(routers.map((item) => [Number(item.id), item]));
  const byReseller = new Map();
  const byProfile = new Map();
  let count = 0;
  let total = 0;
  let resellerShare = 0;
  let networkShare = 0;
  let missingRate = 0;
  let missingAmount = 0;

  for (const sale of sales || []) {
    const amount = Number(sale.price) || 0;
    count += 1;
    total += amount;
    const resellerId = Number(sale.reseller_id) || 0;
    const reseller = map.get(resellerId);
    const share = shareFromAmount(
      amount,
      reseller ? reseller.rate_percent : (sale.rate_percent != null && sale.rate_percent !== '' ? sale.rate_percent : null),
    );
    const resellerName = (reseller && reseller.hmp_name)
      || sale.reseller_name
      || 'Sans revendeur';
    const routerId = reseller
      ? Number(reseller.router_id)
      : Number(sale.router_id) || 0;
    const router = routerMap.get(routerId);
    const routerName = (router && router.name) || '';
    const profile = String(sale.profile_name || sale.profile || '—').trim() || '—';

    if (!byReseller.has(resellerId)) {
      byReseller.set(resellerId, {
        id: resellerId,
        name: resellerName,
        routerName,
        rate: share.rate,
        count: 0,
        amount: 0,
        resellerShare: 0,
        networkShare: 0,
        missingRate: 0,
        profiles: new Map(),
      });
    }
    const resellerRow = byReseller.get(resellerId);
    resellerRow.count += 1;
    resellerRow.amount += amount;
    if (share.rate == null) {
      resellerRow.missingRate += 1;
      missingRate += 1;
      missingAmount += amount;
    } else {
      resellerRow.rate = share.rate;
      resellerRow.resellerShare += share.resellerShare;
      resellerRow.networkShare += share.networkShare;
      resellerShare += share.resellerShare;
      networkShare += share.networkShare;
    }
    if (!resellerRow.profiles.has(profile)) {
      resellerRow.profiles.set(profile, {
        profile,
        count: 0,
        amount: 0,
        resellerShare: 0,
        networkShare: 0,
      });
    }
    const resellerProfile = resellerRow.profiles.get(profile);
    resellerProfile.count += 1;
    resellerProfile.amount += amount;
    if (share.rate != null) {
      resellerProfile.resellerShare += share.resellerShare;
      resellerProfile.networkShare += share.networkShare;
    }

    if (!byProfile.has(profile)) {
      byProfile.set(profile, {
        profile,
        count: 0,
        amount: 0,
        resellerShare: 0,
        networkShare: 0,
        missingRate: 0,
      });
    }
    const profileRow = byProfile.get(profile);
    profileRow.count += 1;
    profileRow.amount += amount;
    if (share.rate == null) {
      profileRow.missingRate += 1;
    } else {
      profileRow.resellerShare += share.resellerShare;
      profileRow.networkShare += share.networkShare;
    }
  }

  const resellersList = [...byReseller.values()]
    .map((row) => ({
      ...row,
      profiles: [...row.profiles.values()].sort((a, b) => (
        b.amount - a.amount || a.profile.localeCompare(b.profile, 'fr')
      )),
    }))
    .sort((a, b) => (
      b.amount - a.amount || a.name.localeCompare(b.name, 'fr')
    ));
  const profilesList = [...byProfile.values()].sort((a, b) => (
    b.amount - a.amount || a.profile.localeCompare(b.profile, 'fr')
  ));

  return {
    count,
    total,
    resellerShare,
    networkShare,
    missingRate,
    missingAmount,
    byReseller: resellersList,
    byProfile: profilesList,
  };
}

function resellerSaleLabels(reseller) {
  const labels = [reseller.hmp_name, ...(Array.isArray(reseller.sale_keywords) ? reseller.sale_keywords : [])];
  return [...new Set(labels.map((item) => String(item || '').trim()).filter(Boolean))];
}

// Score de correspondance commentaire ↔ revendeur : l'étiquette extraite du
// commentaire (tip) fait foi, puis le commentaire entier, puis le suffixe ; à
// type égal la clé la plus longue gagne (« ISSOUF KABORE » bat « KABORE »).
function resellerCommentScore(reseller, comment, label = '') {
  const text = commentKey(stripAppCommentMark(comment));
  const tip = commentKey(label || resellerNameFromComment(comment));
  let best = 0;
  resellerSaleLabels(reseller).forEach((name) => {
    const key = commentKey(name);
    if (!key) return;
    if (tip === key) best = Math.max(best, 10000 + key.length);
    else if (text === key) best = Math.max(best, 8000 + key.length);
    else if (commentMatchesName(comment, name)) best = Math.max(best, key.length);
  });
  return best;
}

// Vrai si la vente appartient au revendeur : tampon DB, ou match le plus
// spécifique du commentaire. Le suffixe seul ne suffit plus à réclamer
// la vente d'un autre (vendeur « KM » vs commentaire « -A-KM »).
function saleOwnedByReseller(sale, reseller, resellers, routerId) {
  if (!sale || !reseller) return false;
  if (Number(sale.reseller_id) === Number(reseller.id)) return true;
  const owner = matchResellerForScript(
    { comment: sale.comment, resellerLabel: sale.reseller_name || '' },
    resellers,
    routerId,
  );
  return !!owner && Number(owner.id) === Number(reseller.id);
}

// Choisit le revendeur le PLUS SPÉCIFIQUE parmi les correspondances — jamais un
// choix arbitraire quand un commentaire en désigne plusieurs.
function matchResellerForScript(entry, resellers, routerId) {
  const label = entry.resellerLabel || resellerNameFromComment(entry.comment);
  let winner = null;
  let best = 0;
  for (const item of resellers) {
    if (Number(item.router_id) !== Number(routerId)) continue;
    const score = resellerCommentScore(item, entry.comment, label);
    if (!score) continue;
    const upgrade = score > best
      || (score === best && winner && winner.active !== 1 && item.active === 1);
    if (upgrade) {
      winner = item;
      best = score;
    }
  }
  return winner;
}

async function rematchOrphanScriptSales() {
  const [sales, resellers] = await Promise.all([getAll('sales'), getAll('resellers')]);
  const orphans = sales.filter((sale) => sale.script_key && !Number(sale.reseller_id));
  if (!orphans.length) return 0;
  let updated = 0;
  for (const sale of orphans) {
    const owner = matchResellerForScript({
      comment: sale.comment,
      resellerLabel: sale.reseller_name || resellerNameFromComment(sale.comment),
    }, resellers, sale.router_id);
    if (!owner) continue;
    sale.reseller_id = owner.id;
    sale.reseller_name = owner.hmp_name;
    await putOne('sales', sale);
    updated += 1;
  }
  return updated;
}

/** Recalcule le propriétaire de chaque vente script (ex. après renommage / mots-clés). */
let scriptSalesRematchBusy = null;
async function rematchAllScriptSales() {
  if (scriptSalesRematchBusy) return scriptSalesRematchBusy;
  scriptSalesRematchBusy = (async () => {
    const [sales, resellers] = await Promise.all([getAll('sales'), getAll('resellers')]);
    const changed = [];
    for (const sale of sales) {
      if (!sale.script_key) continue;
      const owner = matchResellerForScript({
        comment: sale.comment,
        resellerLabel: resellerNameFromComment(sale.comment) || sale.reseller_name,
      }, resellers, sale.router_id);
      const nextId = owner ? Number(owner.id) : 0;
      const nextName = owner ? owner.hmp_name : (resellerNameFromComment(sale.comment) || '');
      if (Number(sale.reseller_id || 0) === nextId && String(sale.reseller_name || '') === String(nextName || '')) {
        continue;
      }
      sale.reseller_id = nextId;
      sale.reseller_name = nextName;
      changed.push(sale);
    }
    if (!changed.length) return 0;
    const db = await openDatabase();
    const tx = db.transaction(['sales'], 'readwrite');
    const store = tx.objectStore('sales');
    changed.forEach((sale) => { store.put(sale); });
    await transactionDone(tx);
    return changed.length;
  })();
  try {
    return await scriptSalesRematchBusy;
  } finally {
    scriptSalesRematchBusy = null;
  }
}

let scriptSalesRematchSession = false;
async function rematchAllScriptSalesOnce() {
  if (scriptSalesRematchSession) return 0;
  scriptSalesRematchSession = true;
  return rematchAllScriptSales();
}

function matchProfileForScript(entry, profiles, routerId) {
  const list = profiles.filter((item) => Number(item.router_id) === Number(routerId) && item.price != null);
  const byPriceValidity = list.find((item) => (
    Number(item.price) === Number(entry.price)
    && String(item.validity || '') === String(entry.validity || '')
  ));
  if (byPriceValidity) return byPriceValidity;
  return list.find((item) => Number(item.price) === Number(entry.price)) || null;
}

function localDateISO(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function currentMonthKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year').value;
  const month = parts.find((part) => part.type === 'month').value;
  return `${year}-${month}`;
}

function previousMonthKey(date = new Date()) {
  const current = currentMonthKey(date);
  let year = Number(current.slice(0, 4));
  let month = Number(current.slice(5, 7)) - 1;
  if (month < 1) {
    month = 12;
    year -= 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

const scriptListCache = new Map();
const SCRIPT_LIST_TTL_MS = 180000;
const syncSalesCache = new Map();
const SYNC_SALES_TTL_MS = 120000;
const assignedSyncCache = new Map();
const ASSIGNED_SYNC_TTL_MS = 120000;
let salesPurgeClean = false;

function scriptListCacheKey(router, owners, bounds) {
  const host = cleanHost(router && router.host);
  const ownerKey = Array.isArray(owners) && owners.length ? owners.join(',') : '*';
  const boundKey = Array.isArray(bounds) && bounds.length
    ? bounds.map((item) => `${item.gt}..${item.lt}`).join(',')
    : '';
  return `${Number(router && router.id) || 0}|${host}|${ownerKey}|${boundKey}`;
}

function scriptCacheStorageKey(cacheKey) {
  return `opus.scripts.${cacheKey}`;
}

function readPersistedScriptList(cacheKey) {
  try {
    const raw = sessionStorage.getItem(scriptCacheStorageKey(cacheKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.entries) || Number(parsed.expires) <= Date.now()) {
      sessionStorage.removeItem(scriptCacheStorageKey(cacheKey));
      return null;
    }
    parsed.entries.complete = parsed.complete !== false;
    scriptListCache.set(cacheKey, { entries: parsed.entries, expires: Number(parsed.expires) });
    return parsed.entries;
  } catch {
    return null;
  }
}

function writePersistedScriptList(cacheKey, entries) {
  const expires = Date.now() + SCRIPT_LIST_TTL_MS;
  scriptListCache.set(cacheKey, { entries, expires });
  try {
    sessionStorage.setItem(scriptCacheStorageKey(cacheKey), JSON.stringify({
      entries,
      expires,
      complete: entries.complete !== false,
    }));
  } catch {
    // Quota du navigateur : le cache mémoire suffit pour cette page.
  }
}

function invalidateScriptListCache(routerId = 0) {
  const dropStorage = (key) => {
    try { sessionStorage.removeItem(scriptCacheStorageKey(key)); } catch { /* ignore */ }
  };
  if (!routerId) {
    for (const key of [...scriptListCache.keys()]) dropStorage(key);
    scriptListCache.clear();
    return;
  }
  const prefix = `${Number(routerId)}|`;
  for (const key of [...scriptListCache.keys()]) {
    if (!key.startsWith(prefix)) continue;
    scriptListCache.delete(key);
    dropStorage(key);
  }
}

function syncSalesCacheKey({ resellerId = 0, routerId = 0, from = '', to = '' } = {}) {
  return `${Number(resellerId) || 0}|${Number(routerId) || 0}|${from || ''}|${to || ''}`;
}

function monthRange(monthKey) {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey || '');
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const start = `${match[1]}-${match[2]}-01`;
  const next = month === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  return { start, next };
}

function formatDateTime(iso) {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(iso));
}

const LETTERS = 'abcdefghjkmnpqrstuvwxyz';
const DIGITS = '23456789';

function generateTicketCode() {
  let code = '';
  for (let i = 0; i < 3; i += 1) code += LETTERS[randomBelow(LETTERS.length)];
  for (let i = 0; i < 3; i += 1) code += DIGITS[randomBelow(DIGITS.length)];
  return code;
}

function bytesToHex(bytes) {
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

async function createFirstAdmin(password, confirm) {
  const next = String(password || '');
  const passwordError = validatePassword(next, 8);
  if (passwordError) return { error: passwordError };
  if (next !== String(confirm || '')) return { error: 'Les deux mots de passe ne correspondent pas.' };
  const id = await putOne('admins', {
    username: 'admin',
    password_hash: await hashPassword(next),
    created_at: new Date().toISOString(),
  });
  writeSession({ type: 'admin', id });
  return { id };
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt,
    iterations: 120000,
    hash: 'SHA-256',
  }, key, 256);
  return `pbkdf2$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`;
}

async function verifyPassword(password, stored) {
  const [kind, saltHex, hashHex] = String(stored || '').split('$');
  if (kind !== 'pbkdf2' || !saltHex || !hashHex) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt: hexToBytes(saltHex),
    iterations: 120000,
    hash: 'SHA-256',
  }, key, 256);
  const actual = bytesToHex(new Uint8Array(bits));
  if (actual.length !== hashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= actual.charCodeAt(i) ^ hashHex.charCodeAt(i);
  return diff === 0;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('Opération annulée.'));
    tx.onerror = () => reject(tx.error);
  });
}

function openDatabase() {
  if (!openDatabase.promise) {
    openDatabase.promise = new Promise((resolve, reject) => {
      // v4 : store « settings » (prévu pour licences). Ne jamais redescendre sous la version déjà ouverte sur l’appareil.
      const request = indexedDB.open('opus', 4);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('admins')) {
          const admins = db.createObjectStore('admins', { keyPath: 'id', autoIncrement: true });
          admins.createIndex('username', 'username', { unique: true });
        }
        if (!db.objectStoreNames.contains('routers')) {
          db.createObjectStore('routers', { keyPath: 'id', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('profiles')) {
          const profiles = db.createObjectStore('profiles', { keyPath: 'id', autoIncrement: true });
          profiles.createIndex('router', 'router_id');
        }
        if (!db.objectStoreNames.contains('resellers')) {
          const resellers = db.createObjectStore('resellers', { keyPath: 'id', autoIncrement: true });
          resellers.createIndex('username', 'username', { unique: true });
        }
        if (!db.objectStoreNames.contains('stock')) db.createObjectStore('stock', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('sales')) {
          const sales = db.createObjectStore('sales', { keyPath: 'id', autoIncrement: true });
          sales.createIndex('reseller', 'reseller_id');
        }
        if (!db.objectStoreNames.contains('assigned')) {
          db.createObjectStore('assigned', { keyPath: 'id' });
        }
        // Mémoire des remises faites via « Vendre » (AP), même après import du script.
        if (!db.objectStoreNames.contains('app_marks')) {
          db.createObjectStore('app_marks', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return openDatabase.promise;
}

async function getAll(storeName) {
  const db = await openDatabase();
  if (!db.objectStoreNames.contains(storeName)) return [];
  return requestToPromise(db.transaction(storeName, 'readonly').objectStore(storeName).getAll());
}

async function getOne(storeName, key) {
  const db = await openDatabase();
  if (!db.objectStoreNames.contains(storeName)) return undefined;
  return requestToPromise(db.transaction(storeName, 'readonly').objectStore(storeName).get(key));
}

async function getByIndex(storeName, indexName, value) {
  const db = await openDatabase();
  const store = db.transaction(storeName, 'readonly').objectStore(storeName);
  return requestToPromise(store.index(indexName).get(value));
}

async function putOne(storeName, value) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  const key = await requestToPromise(tx.objectStore(storeName).put(value));
  await transactionDone(tx);
  return key;
}

async function deleteOne(storeName, key) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(key);
  await transactionDone(tx);
}

async function putMany(storeName, values) {
  if (!values.length) return;
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  values.forEach((value) => store.put(value));
  await transactionDone(tx);
}

async function deleteMany(storeName, keys) {
  if (!keys.length) return;
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  keys.forEach((key) => store.delete(key));
  await transactionDone(tx);
}

const backupStores = ['admins', 'routers', 'profiles', 'resellers', 'stock', 'sales', 'assigned', 'app_marks', 'settings'];

async function replaceDatabase(snapshot) {
  const db = await openDatabase();
  const tx = db.transaction(backupStores, 'readwrite');
  backupStores.forEach((name) => {
    const store = tx.objectStore(name);
    store.clear();
    (Array.isArray(snapshot[name]) ? snapshot[name] : []).forEach((row) => {
      if (row && typeof row === 'object') store.put(row);
    });
  });
  await transactionDone(tx);
}

function readStoredJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

function licenseRowFromSnapshot(snapshot) {
  if (snapshot?.license?.code) return snapshot.license;
  const rows = Array.isArray(snapshot?.settings) ? snapshot.settings : [];
  const row = rows.find((item) => item && item.id === 'workspace-license' && item.code);
  return row || null;
}

function applySnapshotLicense(snapshot) {
  const license = licenseRowFromSnapshot(snapshot);
  const shared = snapshot?.workspaceLicense?.code ? snapshot.workspaceLicense : license;
  const deviceId = String(snapshot?.deviceId || license?.deviceId || '');
  const workspaceId = String(
    license?.workspaceId || snapshot?.workspaceId || shared?.workspaceId || '',
  );
  if (deviceId) localStorage.setItem('opus.deviceId', deviceId);
  if (workspaceId) localStorage.setItem('opus.workspaceId', workspaceId);
  if (shared?.code) {
    localStorage.setItem('opus.workspaceLicense', JSON.stringify({
      code: shared.code,
      clientName: shared.clientName || '',
      plan: shared.plan || '',
      status: shared.status || '',
      endsAt: shared.endsAt || '',
      workspaceId,
      checkedAt: Date.now(),
      quotaKeep: shared.quotaKeep || '',
    }));
  }
  if (license?.code) {
    localStorage.setItem('opus.license', JSON.stringify({
      ...license,
      workspaceId: workspaceId || license.workspaceId || '',
      checkedAt: Date.now(),
    }));
    if (!license.deviceId && !snapshot?.deviceId) {
      localStorage.setItem('opus.adoptBoundDevice', String(license.code));
    }
  }
}

async function exportSnapshot() {
  const snapshot = { opus: 1, savedAt: new Date().toISOString() };
  snapshot.currency = localStorage.getItem('opus.currency') || 'XOF';
  snapshot.license = readStoredJson('opus.license');
  snapshot.workspaceLicense = readStoredJson('opus.workspaceLicense');
  snapshot.deviceId = localStorage.getItem('opus.deviceId') || '';
  snapshot.workspaceId = localStorage.getItem('opus.workspaceId') || '';
  for (const name of backupStores) snapshot[name] = await getAll(name);
  return snapshot;
}

async function importSnapshot(snapshot) {
  if (!snapshot || snapshot.opus !== 1 || !Array.isArray(snapshot.admins) || snapshot.admins.length === 0) {
    throw new Error('Cette copie est inutilisable.');
  }
  const required = backupStores.filter((name) => (
    name !== 'assigned' && name !== 'app_marks' && name !== 'settings'
  ));
  if (!required.every((name) => Array.isArray(snapshot[name]))) {
    throw new Error('Cette copie est inutilisable.');
  }
  await replaceDatabase({
    ...snapshot,
    assigned: Array.isArray(snapshot.assigned) ? snapshot.assigned : [],
    app_marks: Array.isArray(snapshot.app_marks) ? snapshot.app_marks : [],
    settings: Array.isArray(snapshot.settings) ? snapshot.settings : [],
  });
  const currency = String(snapshot.currency || '');
  if (['XOF', 'CDF', 'EUR', 'USD'].includes(currency)) localStorage.setItem('opus.currency', currency);
  applySnapshotLicense(snapshot);
  writeSession({ type: 'admin', id: snapshot.admins[0].id });
  scheduleDeviceVault();
}

// Copie Android hors WebView (fichier privé de l'app). Une mise à jour qui
// vide IndexedDB ou localStorage retrouve le compte, le routeur et l'appareil
// licence sans nouvelle invitation. Les ventes ne sont pas copiées : elles
// se relisent depuis les scripts du routeur.
function deviceVaultShouldRestore(adminCount, resellerCount, vault) {
  if (adminCount || resellerCount) return false;
  if (!vault || vault.opusVault !== 1) return false;
  const admins = Array.isArray(vault.admins) ? vault.admins.length : 0;
  const resellers = Array.isArray(vault.resellers) ? vault.resellers.length : 0;
  return admins + resellers > 0;
}

function deviceVaultShouldRestoreIdentity(vault) {
  if (!vault || vault.opusVault !== 1 || !vault.deviceId) return false;
  try {
    return !localStorage.getItem('opus.deviceId');
  } catch {
    return false;
  }
}

function collectRouterOwners() {
  const owners = {};
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith('opus.router-owner.')) continue;
      const data = JSON.parse(localStorage.getItem(key) || 'null');
      if (data && data.username && data.password) owners[key] = data;
    }
  } catch {
    // Pas de parcours possible : la copie gardera les autres champs.
  }
  return owners;
}

function applyRouterOwners(owners) {
  if (!owners || typeof owners !== 'object') return;
  Object.keys(owners).forEach((key) => {
    const data = owners[key];
    if (!key.startsWith('opus.router-owner.') || !data || !data.username || !data.password) return;
    try {
      localStorage.setItem(key, JSON.stringify({
        username: data.username,
        password: data.password,
      }));
    } catch {
      // Stockage indisponible.
    }
  });
}

async function buildDeviceVault() {
  const names = backupStores.filter((name) => name !== 'sales');
  const vault = {
    opusVault: 1,
    savedAt: new Date().toISOString(),
    currency: '',
    license: readStoredJson('opus.license'),
    workspaceLicense: readStoredJson('opus.workspaceLicense'),
    deviceId: '',
    workspaceId: '',
    session: readSession(),
    routerOwners: collectRouterOwners(),
  };
  try {
    vault.currency = localStorage.getItem('opus.currency') || 'XOF';
    vault.deviceId = localStorage.getItem('opus.deviceId') || '';
    vault.workspaceId = localStorage.getItem('opus.workspaceId') || '';
  } catch {
    vault.currency = 'XOF';
  }
  for (const name of names) vault[name] = await getAll(name);
  return vault;
}

async function readDeviceVault() {
  const plugin = routerPlugin();
  if (!plugin || typeof plugin.vaultRead !== 'function') return null;
  try {
    const result = await plugin.vaultRead();
    const text = result && result.text;
    if (!text) return null;
    const vault = JSON.parse(text);
    if (!vault || vault.opusVault !== 1) return null;
    return vault;
  } catch {
    return null;
  }
}

async function applyDeviceVault(vault) {
  await replaceDatabase({
    admins: Array.isArray(vault.admins) ? vault.admins : [],
    routers: Array.isArray(vault.routers) ? vault.routers : [],
    profiles: Array.isArray(vault.profiles) ? vault.profiles : [],
    resellers: Array.isArray(vault.resellers) ? vault.resellers : [],
    stock: Array.isArray(vault.stock) ? vault.stock : [],
    sales: [],
    assigned: Array.isArray(vault.assigned) ? vault.assigned : [],
    app_marks: Array.isArray(vault.app_marks) ? vault.app_marks : [],
    settings: Array.isArray(vault.settings) ? vault.settings : [],
  });
  const currency = String(vault.currency || '');
  if (['XOF', 'CDF', 'EUR', 'USD'].includes(currency)) localStorage.setItem('opus.currency', currency);
  applySnapshotLicense(vault);
  applyRouterOwners(vault.routerOwners);
}

let deviceVaultTimer = 0;
let deviceVaultReady = false;
let deviceVaultReadyResult = { restored: false };
function scheduleDeviceVault() {
  if (deviceVaultTimer) clearTimeout(deviceVaultTimer);
  deviceVaultTimer = setTimeout(() => {
    deviceVaultTimer = 0;
    persistDeviceVault().catch(() => {});
  }, 1200);
}

async function persistDeviceVault() {
  const plugin = routerPlugin();
  if (!plugin || typeof plugin.vaultWrite !== 'function') return;
  const [admins, resellers] = await Promise.all([getAll('admins'), getAll('resellers')]);
  if (!admins.length && !resellers.length) return;
  const vault = await buildDeviceVault();
  await plugin.vaultWrite({ text: JSON.stringify(vault) });
}

function mergeRestoredRouter(local, saved) {
  if (!saved || !saved.password) return local || null;
  if (!local) return { ...saved };
  if (local.password && local.username) return local;
  return {
    ...local,
    username: local.username || saved.username || '',
    password: local.password || saved.password,
  };
}

function mergeRestoredResellerPass(local, saved) {
  if (!local || !saved || !saved.router_pass || local.router_pass) return local;
  return {
    ...local,
    router_pass: saved.router_pass,
    router_user: local.router_user || saved.router_user || '',
  };
}

function vaultSessionToRestore(current, session, admins, resellers) {
  if (current && current.type && current.id) return null;
  if (!session || (session.type !== 'admin' && session.type !== 'reseller') || !session.id) return null;
  const id = Number(session.id);
  if (session.type === 'admin' && (admins || []).some((item) => Number(item.id) === id)) {
    return { type: 'admin', id };
  }
  if (session.type === 'reseller' && (resellers || []).some((item) => Number(item.id) === id && item.active !== 0)) {
    return { type: 'reseller', id };
  }
  return null;
}

async function repairAccessFromVault(vault) {
  if (!vault || vault.opusVault !== 1) return false;
  let changed = false;
  const routers = await getAll('routers');
  for (const saved of Array.isArray(vault.routers) ? vault.routers : []) {
    const local = routers.find((item) => Number(item.id) === Number(saved && saved.id));
    const merged = mergeRestoredRouter(local, saved);
    if (!merged || merged === local) continue;
    await putOne('routers', merged);
    changed = true;
  }
  const resellers = await getAll('resellers');
  for (const saved of Array.isArray(vault.resellers) ? vault.resellers : []) {
    const local = resellers.find((item) => Number(item.id) === Number(saved && saved.id));
    const merged = mergeRestoredResellerPass(local, saved);
    if (!merged || merged === local) continue;
    await putOne('resellers', merged);
    changed = true;
  }
  return changed;
}

async function restoreVaultSession(vault) {
  const [admins, resellers] = await Promise.all([getAll('admins'), getAll('resellers')]);
  const next = vaultSessionToRestore(readSession(), vault && vault.session, admins, resellers);
  if (!next) return false;
  writeSession(next);
  try { localStorage.setItem('opus.activity', String(Date.now())); } catch { /* horodatage indisponible */ }
  if (next.type === 'admin') {
    try { sessionStorage.setItem('opus.owner', '1'); } catch { /* session web indisponible */ }
  }
  return true;
}

async function ensureDeviceVault() {
  if (deviceVaultReady) return deviceVaultReadyResult;
  if (ensureDeviceVault.promise) return ensureDeviceVault.promise;
  ensureDeviceVault.promise = (async () => {
    const vault = await readDeviceVault();
    const [admins, resellers] = await Promise.all([getAll('admins'), getAll('resellers')]);
    let restored = false;
    if (deviceVaultShouldRestore(admins.length, resellers.length, vault)) {
      await applyDeviceVault(vault);
      restored = true;
    } else if (deviceVaultShouldRestoreIdentity(vault)) {
      applySnapshotLicense(vault);
      applyRouterOwners(vault.routerOwners);
    }
    if (await repairAccessFromVault(vault)) restored = true;
    if (await restoreVaultSession(vault)) restored = true;
    const [adminsAfter, resellersAfter] = await Promise.all([getAll('admins'), getAll('resellers')]);
    if (adminsAfter.length || resellersAfter.length || restored) scheduleDeviceVault();
    deviceVaultReady = true;
    deviceVaultReadyResult = { restored };
    return deviceVaultReadyResult;
  })();
  try {
    return await ensureDeviceVault.promise;
  } catch (error) {
    ensureDeviceVault.promise = null;
    throw error;
  }
}

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(text) {
  const raw = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = raw + '==='.slice((raw.length + 3) % 4);
  const binary = atob(pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function readStreamBytes(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  chunks.forEach((chunk) => {
    out.set(chunk, offset);
    offset += chunk.length;
  });
  return out;
}

/** Évite Blob.stream()/Response — source fréquente de « Failed to fetch » sur WebView. */
async function transformBytes(bytes, TransformStreamCtor, format) {
  const transform = new TransformStreamCtor(format);
  const writer = transform.writable.getWriter();
  await writer.write(bytes);
  await writer.close();
  return readStreamBytes(transform.readable);
}

async function encodeInviteToken(pack) {
  const json = new TextEncoder().encode(JSON.stringify(pack));
  // Gzip seulement si ça réduit vraiment — via WritableStream (pas Blob.stream).
  // Un CompressionStream bloqué (WebView) faisait tourner « Inviter » sans fin.
  if (typeof CompressionStream === 'function' && json.length > 1500) {
    try {
      const budget = Math.min(12000, 2000 + Math.floor(json.length / 400));
      const compressed = await Promise.race([
        transformBytes(json, CompressionStream, 'gzip'),
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error('gzip-timeout')), budget);
        }),
      ]);
      if (compressed.length + 20 < json.length) {
        return `OPUS1.gz.${bytesToBase64Url(compressed)}`;
      }
    } catch {
      // repli plain
    }
  }
  return `OPUS1.${bytesToBase64Url(json)}`;
}

async function decodeInviteToken(token) {
  const text = String(token || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/\s+/g, '');
  const gzipMatch = text.match(/OPUS1\.gz\.([A-Za-z0-9_-]+)/i);
  const plainMatch = !gzipMatch && text.match(/OPUS1\.([A-Za-z0-9_-]+)/i);
  if (!gzipMatch && !plainMatch) {
    throw new Error('Code d’invitation invalide. Collez uniquement le code (message OPUS1…).');
  }
  let bytes;
  try {
    bytes = base64UrlToBytes((gzipMatch || plainMatch)[1]);
  } catch {
    throw new Error('Code d’invitation illisible.');
  }
  if (gzipMatch) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Cet appareil ne peut pas lire cette invitation. Mettez à jour l’application.');
    }
    try {
      bytes = await transformBytes(bytes, DecompressionStream, 'gzip');
    } catch (error) {
      const msg = String((error && error.message) || '');
      if (/failed to fetch|networkerror|load failed/i.test(msg)) {
        throw new Error('Code d’invitation illisible sur cet appareil. Demandez un nouveau code (app à jour).');
      }
      throw new Error('Code d’invitation illisible ou incomplet.');
    }
  }
  let pack;
  try {
    pack = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('Code d’invitation illisible.');
  }
  if (!pack || pack.opusInvite !== 1 || !pack.reseller || !pack.router) {
    throw new Error('Cette invitation est inutilisable.');
  }
  return pack;
}

async function buildResellerInvite(resellerId, ownerOverride) {
  const reseller = await getOne('resellers', Number(resellerId));
  if (!reseller) throw new Error('Revendeur introuvable.');
  if (reseller.active !== 1) throw new Error('Réactivez ce revendeur avant de l’inviter.');
  const router = await getOne('routers', Number(reseller.router_id));
  if (!router) throw new Error('Routeur du revendeur introuvable.');

  // Compte routeur dédié « vendeur-* » quand les identifiants proprio sont
  // utilisables (stockés, ou fournis par l'admin à cette invitation — auto-
  // guérison si les identifiants stockés ont été changés sur le routeur).
  // Sinon repli sur le compte partagé — l'invitation reste valide, needOwner
  // invite l'admin à saisir les identifiants proprio.
  const owner = (ownerOverride && ownerOverride.username && ownerOverride.password)
    ? { username: String(ownerOverride.username), password: String(ownerOverride.password) }
    : readRouterOwner(router.id);
  let vendeurCreds = null;
  if (owner) {
    try {
      vendeurCreds = await ensureResellerRouterUser(router, reseller, owner);
    } catch {
      vendeurCreds = null;
    }
    if (!vendeurCreds && ownerOverride) {
      throw new Error('Identifiants proprio refusés par le routeur (ou routeur injoignable).');
    }
  }
  const login = inviteRouterLogin(router, reseller, vendeurCreds);
  if (login.blocked) {
    throw new Error('Le compte MikroTik de ce revendeur existe déjà. Son mot de passe n’est plus sur ce téléphone : il n’a pas été changé, pour ne pas couper les téléphones déjà invités. Ces téléphones gardent l’accès après la mise à jour.');
  }
  if (vendeurCreds && vendeurCreds.username && vendeurCreds.password
    && (reseller.router_user !== vendeurCreds.username
      || reseller.router_pass !== vendeurCreds.password)) {
    reseller.router_user = vendeurCreds.username;
    reseller.router_pass = vendeurCreds.password;
    await putOne('resellers', reseller);
  }

  // Tous les forfaits du routeur (actifs ou non) : prix des lots + codes du mois.
  const profiles = (await getAll('profiles'))
    .filter((item) => Number(item.router_id) === Number(router.id))
    .map((item) => ({
      id: item.id,
      router_id: item.router_id,
      name: item.name,
      price: item.price,
      validity: item.validity,
      uptime_hint: item.uptime_hint,
      limit_uptime: item.limit_uptime,
      rate_limit: item.rate_limit || '',
      active: item.active,
      sellable: item.sellable,
    }));

  const stock = (await getAll('stock'))
    .filter((item) => Number(item.reseller_id) === Number(reseller.id))
    .map((item) => ({
      id: item.id,
      reseller_id: item.reseller_id,
      profile_id: item.profile_id,
      remaining: Number(item.remaining) || 0,
    }));

  // Lots attribués + remises en cours : indispensables (IndexedDB séparée de l’admin).
  const assigned = (await getAll('assigned'))
    .filter((item) => Number(item.reseller_id) === Number(reseller.id))
    .map((item) => ({
      id: item.id,
      router_id: item.router_id,
      reseller_id: item.reseller_id,
      name: item.name,
      password: item.password || item.name,
      profile: item.profile || '',
      profile_id: item.profile_id,
      comment: item.comment || '',
      assigned_at: item.assigned_at || new Date().toISOString(),
      handed_at: item.handed_at || null,
      channel: item.channel || null,
    }));

  const appMarks = (await getAll('app_marks'))
    .filter((item) => Number(item.reseller_id) === Number(reseller.id) || !item.reseller_id)
    .filter((item) => Number(item.router_id) === Number(router.id))
    .map((item) => ({
      id: item.id,
      router_id: item.router_id,
      code: item.code,
      reseller_id: Number(reseller.id),
      at: item.at || new Date().toISOString(),
    }));

  // Compte revendeur + routeur : copie intégrale des champs connus (évite d’oublier un attribut).
  const pack = {
    opusInvite: 1,
    createdAt: new Date().toISOString(),
    currency: localStorage.getItem('opus.currency') || 'XOF',
    reseller: { ...reseller },
    router: {
      ...router,
      admin_host: router.admin_host || '',
      host: router.host || '',
      port: Number(router.port) || 8728,
      username: login.username,
      password: login.password,
    },
    profiles,
    stock,
    assigned,
    app_marks: appMarks,
    // Volontairement absents du code WhatsApp :
    // - admins / autres revendeurs (sécurité)
    // - sales (historique) : trop volumineux ; resynchronisé depuis le routeur (scripts HAP)
    license: (() => {
      const snap = (typeof workspaceLicenseSnapshot === 'function' && workspaceLicenseSnapshot())
        || null;
      const workspaceId = (snap && snap.workspaceId)
        || (typeof licenseWorkspaceId === 'function' && licenseWorkspaceId())
        || '';
      return { ...(snap || {}), workspaceId };
    })(),
  };

  const token = await encodeInviteToken(pack);
  try {
    await enqueueAssignmentPublish(reseller.id);
  } catch {
    // Le fichier reste la copie du moment. La liste sur le routeur partira au prochain enregistrement.
  }
  const guideText = [
    `Tickets — invitation pour ${reseller.hmp_name}`,
    '',
    'Message 1 / 2 — à lire avant le code.',
    '',
    '1) Ouvrez Tickets sur ce téléphone.',
    '2) Touchez « Rejoindre avec un code ».',
    '3) Collez uniquement le message suivant (il commence par OPUS1).',
    '4) Validez, puis entrez le mot de passe revendeur.',
    '',
    'N’utilisez pas « Première installation ».',
  ].join('\n');
  return {
    token,
    name: reseller.hmp_name,
    guideText,
    shareText: guideText,
    sharedCreds: login.shared,
    needOwner: login.shared,
    meta: {
      profiles: profiles.length,
      stockRows: stock.length,
      stockTotal: stock.reduce((sum, row) => sum + (Number(row.remaining) || 0), 0),
      assigned: assigned.length,
      pending: assigned.filter((item) => item.handed_at).length,
    },
  };
}

async function importResellerInvite(token) {
  const pack = await decodeInviteToken(token);
  const admins = await getAll('admins');
  if (admins.length) {
    throw new Error('Cet appareil est déjà configuré en administration. Utilisez un téléphone vide pour le revendeur.');
  }
  const existing = await getAll('resellers');
  if (existing.some((item) => Number(item.id) !== Number(pack.reseller.id))) {
    throw new Error('Cet appareil a déjà un autre compte revendeur. Désinstallez l’app ou effacez ses données, puis réessayez.');
  }
  if (!pack.router || !pack.router.id || !pack.reseller || !pack.reseller.id) {
    throw new Error('Cette invitation est inutilisable.');
  }
  const routerId = Number(pack.router.id);
  const resellerId = Number(pack.reseller.id);
  const previousRouter = await getOne('routers', routerId);
  const incomingRouter = {
    ...pack.router,
    id: routerId,
    admin_host: pack.router.admin_host || '',
    port: Number(pack.router.port) || 8728,
  };
  await putOne('routers', mergeRestoredRouter(incomingRouter, previousRouter) || incomingRouter);
  const oldProfiles = (await getAll('profiles')).filter((item) => Number(item.router_id) === routerId);
  for (const profile of oldProfiles) await deleteOne('profiles', profile.id);
  for (const profile of pack.profiles || []) {
    if (profile && typeof profile === 'object' && profile.id != null) {
      await putOne('profiles', { ...profile, router_id: routerId });
    }
  }
  await putOne('resellers', {
    ...pack.reseller,
    id: resellerId,
    router_id: Number(pack.reseller.router_id) || routerId,
    active: pack.reseller.active === 0 ? 0 : 1,
  });
  const oldStock = (await getAll('stock')).filter((item) => Number(item.reseller_id) === resellerId);
  for (const row of oldStock) await deleteOne('stock', row.id);
  for (const row of pack.stock || []) {
    if (row && typeof row === 'object' && row.id) {
      await putOne('stock', {
        id: row.id,
        reseller_id: resellerId,
        profile_id: row.profile_id,
        remaining: Number(row.remaining) || 0,
      });
    }
  }
  const oldAssigned = (await getAll('assigned')).filter((item) => Number(item.reseller_id) === resellerId);
  for (const row of oldAssigned) await deleteOne('assigned', row.id);
  for (const row of pack.assigned || []) {
    if (!row || typeof row !== 'object' || !row.name) continue;
    const id = row.id || `${routerId}:${row.name}`;
    await putOne('assigned', {
      id,
      router_id: Number(row.router_id) || routerId,
      reseller_id: resellerId,
      name: row.name,
      password: row.password || row.name,
      profile: row.profile || '',
      profile_id: row.profile_id,
      comment: row.comment || '',
      assigned_at: row.assigned_at || new Date().toISOString(),
      handed_at: row.handed_at || undefined,
      channel: row.channel || undefined,
    });
    if (row.handed_at || row.channel === 'AP') {
      await rememberAppSale(Number(row.router_id) || routerId, row.name, resellerId);
    }
  }
  const oldMarks = (await getAll('app_marks')).filter((item) => (
    Number(item.reseller_id) === resellerId || Number(item.router_id) === routerId
  ));
  for (const row of oldMarks) await deleteOne('app_marks', row.id);
  for (const row of pack.app_marks || []) {
    if (!row || typeof row !== 'object' || !row.code) continue;
    await putOne('app_marks', {
      id: row.id || appMarkId(Number(row.router_id) || routerId, row.code),
      router_id: Number(row.router_id) || routerId,
      code: String(row.code).trim(),
      reseller_id: resellerId,
      at: row.at || new Date().toISOString(),
    });
  }
  if (pack.license && pack.license.workspaceId && typeof localStorage !== 'undefined') {
    localStorage.setItem('opus.workspaceId', pack.license.workspaceId);
  }
  if (pack.license && pack.license.code) {
    await putOne('settings', {
      id: 'workspace-license',
      code: pack.license.code,
      clientName: pack.license.clientName || '',
      plan: pack.license.plan || '',
      status: pack.license.status || '',
      endsAt: pack.license.endsAt || '',
      workspaceId: pack.license.workspaceId || '',
      checkedAt: Date.now(),
    });
    if (typeof rememberWorkspaceLicense === 'function') rememberWorkspaceLicense(pack.license);
  }
  const currency = String(pack.currency || '');
  if (['XOF', 'CDF', 'EUR', 'USD'].includes(currency)) localStorage.setItem('opus.currency', currency);
  scheduleDeviceVault();
  writeSession(null);
  const assignedCount = Array.isArray(pack.assigned) ? pack.assigned.length : 0;
  const stockTotal = (pack.stock || []).reduce((sum, row) => sum + (Number(row.remaining) || 0), 0);
  return {
    name: pack.reseller.hmp_name || 'revendeur',
    assigned: assignedCount,
    stock: stockTotal,
  };
}

function publicRouter(router) {
  return {
    id: router.id,
    name: router.name,
    host: router.host,
    admin_host: router.admin_host || '',
    port: router.port,
    username: router.username,
  };
}

const reachModeKey = 'opus.reach';
const reachGoodKey = 'opus.reachGood';

function canUseRemoteHost() {
  const session = readSession();
  if (session && session.type === 'admin') return true;
  try {
    return sessionStorage.getItem('opus.owner') === '1';
  } catch {
    return false;
  }
}

function adminReachMode() {
  try {
    const mode = localStorage.getItem(reachModeKey) || 'auto';
    if (mode === 'local' || mode === 'distant' || mode === 'auto') return mode;
  } catch {
    // stockage indisponible
  }
  return 'auto';
}

function setAdminReachMode(mode) {
  const value = mode === 'local' || mode === 'distant' ? mode : 'auto';
  localStorage.setItem(reachModeKey, value);
  return value;
}

function readLastGoodHost(routerId) {
  try {
    const map = JSON.parse(localStorage.getItem(reachGoodKey) || '{}');
    return cleanHost(map[String(routerId)] || '');
  } catch {
    return '';
  }
}

function writeLastGoodHost(routerId, host) {
  if (!routerId || !host) return;
  try {
    const map = JSON.parse(localStorage.getItem(reachGoodKey) || '{}');
    map[String(routerId)] = cleanHost(host);
    localStorage.setItem(reachGoodKey, JSON.stringify(map));
  } catch {
    // stockage indisponible
  }
}

function resellerReachHost(router, reseller) {
  return cleanHost(reseller && reseller.host) || cleanHost(router && router.host);
}

function routerForReseller(router, reseller) {
  if (!router) return null;
  if (canUseRemoteHost()) return router;
  const host = resellerReachHost(router, reseller);
  return { ...router, host, admin_host: '' };
}

function routerHosts(router) {
  const local = cleanHost(router && router.host);
  const remote = cleanHost(router && router.admin_host);
  if (!canUseRemoteHost()) return local ? [local] : [];
  const mode = adminReachMode();
  if (mode === 'local') return local ? [local] : [];
  if (mode === 'distant') return remote ? [remote] : (local ? [local] : []);
  const hosts = [];
  const last = router && router.id ? readLastGoodHost(router.id) : '';
  if (last && (last === local || last === remote)) hosts.push(last);
  if (local && !hosts.includes(local)) hosts.push(local);
  if (remote && !hosts.includes(remote)) hosts.push(remote);
  return hosts;
}

function profileSellable(profile) {
  return Boolean(profile && profile.sellable !== 0);
}

function publicProfile(profile) {
  return {
    id: profile.id,
    router_id: profile.router_id,
    name: profile.name,
    price: profile.price,
    validity: profile.validity,
    uptime_hint: profile.uptime_hint,
    limit_uptime: profile.limit_uptime || null,
    rate_limit: profile.rate_limit || '',
    active: profile.active,
    sellable: profileSellable(profile),
  };
}

async function profilesForRouter(routerId) {
  const profiles = (await getAll('profiles')).filter((profile) => profile.router_id === routerId);
  profiles.sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name, 'fr'));
  return profiles.map(publicProfile);
}

async function resellerView(reseller, month, bundle = null) {
  const range = monthRange(month);
  const routers = bundle?.routers || await getAll('routers');
  const router = routers.find((item) => item.id === reseller.router_id);
  const reachHost = resellerReachHost(router, reseller);
  const latest = reseller;
  const sales = (bundle?.sales || await getAll('sales')).filter((sale) => (
    sale.script_key
    && sale.reseller_id === reseller.id
    && sale.sale_date >= range.start
    && sale.sale_date < range.next
  ));
  const soldAmount = sales.reduce((sum, sale) => sum + (sale.price || 0), 0);
  const ratePercent = parseRatePercent(latest.rate_percent);
  const monthShare = shareFromAmount(soldAmount, ratePercent);
  const profiles = (bundle?.profiles || await getAll('profiles')).filter((profile) => (
    profile.router_id === reseller.router_id && profile.active && profileSellable(profile)
  ));
  const stocks = bundle?.stocks || await getAll('stock');
  const assignedItems = (bundle?.assigned || await getAll('assigned')).filter((item) => item.reseller_id === reseller.id);
  const handedCount = assignedItems.filter((item) => item.handed_at).length;
  const assignedGroups = new Map();
  assignedItems.forEach((item) => {
    const key = commentKey(item.comment);
    if (!assignedGroups.has(key)) {
      assignedGroups.set(key, { comment: String(item.comment || '').trim(), count: 0, profiles: new Set() });
    }
    const group = assignedGroups.get(key);
    group.count += 1;
    if (item.profile) group.profiles.add(item.profile);
  });
  const assignedLots = [...assignedGroups.values()].map((group) => ({
    comment: group.comment,
    count: group.count,
    profiles: [...group.profiles].sort((a, b) => a.localeCompare(b, 'fr')),
  }));
  assignedLots.sort((a, b) => a.comment.localeCompare(b.comment, 'fr'));
  profiles.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const monthCodes = await ensureResellerMonthCodes(reseller.id, bundle ? {
    reseller: latest,
    profiles: bundle.profiles,
    used: bundle.used,
  } : null);
  const refreshed = latest;
  return {
    id: refreshed.id,
    username: refreshed.username,
    hmpCode: monthCodes[0] ? monthCodes[0].code : (refreshed.hmp_code || ''),
    monthCodes,
    monthKey: currentMonthKey(),
    hmpName: refreshed.hmp_name,
    saleKeywords: Array.isArray(refreshed.sale_keywords) ? refreshed.sale_keywords : [],
    ratePercent,
    routerId: refreshed.router_id,
    routerName: router ? router.name : '',
    host: refreshed.host || '',
    reachHost,
    active: refreshed.active === 1,
    soldCount: sales.length,
    soldAmount,
    resellerShare: monthShare.resellerShare,
    networkShare: monthShare.networkShare,
    assignedCount: assignedItems.length,
    handedCount,
    assignedLots,
    stock: profiles.map((profile) => {
      const stock = stocks.find((item) => item.id === `${reseller.id}:${profile.id}`);
      return {
        profileId: profile.id,
        name: profile.name,
        price: profile.price,
        validity: profile.validity,
        limit_uptime: profile.limit_uptime || '',
        remaining: stock ? stock.remaining : 0,
      };
    }),
  };
}

function licenseOpsFrozen() {
  return typeof licenseBlocksLiveOps === 'function' && licenseBlocksLiveOps();
}

async function workspaceOverPlan() {
  if (typeof currentLicensePlan !== 'function' || typeof licenseRights !== 'function') return false;
  if (typeof workspaceExceedsRights !== 'function' || typeof quotaHoldFitsPlan !== 'function') return false;
  const plan = currentLicensePlan();
  if (!plan || plan === 'essai' || plan === 'fondateur') return false;
  if (typeof licenseFrozen === 'function' && licenseFrozen()) return false;
  const rights = licenseRights();
  const [routers, resellers] = await Promise.all([getAll('routers'), getAll('resellers')]);
  if (!workspaceExceedsRights(routers, resellers, rights)) return false;
  return !quotaHoldFitsPlan(plan, rights, routers, resellers);
}

function licenseFrozenMessage() {
  return typeof licenseLiveOpsMessage === 'function'
    ? licenseLiveOpsMessage()
    : 'Abonnement terminé.';
}

function licenseFrozenFail() {
  return fail(403, licenseFrozenMessage());
}

function routerPlugin() {
  return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RouterOs;
}

function readWebAccess() {
  try {
    const data = JSON.parse(sessionStorage.getItem('opus.webAccess') || 'null');
    if (!data?.token) return null;
    return {
      token: String(data.token),
      origin: String(data.origin || '').replace(/\/$/, ''),
    };
  } catch {
    return null;
  }
}

function captureWebAccess() {
  const params = new URLSearchParams(location.search);
  const token = String(params.get('acces') || '').trim();
  if (!token) return;
  const origin = String(params.get('pont') || '').trim().replace(/\/$/, '');
  sessionStorage.setItem('opus.webAccess', JSON.stringify({ token, origin }));
  params.delete('acces');
  params.delete('pont');
  const next = params.toString();
  history.replaceState(null, '', `${location.pathname}${next ? `?${next}` : ''}${location.hash}`);
}

function webApiUrl(path) {
  const access = readWebAccess();
  if (access?.origin) return `${access.origin}${path}`;
  return path;
}

function webApiHeaders(extra = {}) {
  const headers = { ...extra };
  const access = readWebAccess();
  if (access?.token) headers.Authorization = `Bearer ${access.token}`;
  return headers;
}

async function routerRunOnce(router, commands, timeoutMs) {
  const plugin = routerPlugin();
  const endpoint = hostEndpoint(router.host, router.port);
  if (plugin) {
    try {
      const response = await plugin.run({
        host: endpoint.host,
        port: endpoint.port,
        username: router.username,
        password: router.password,
        timeout: timeoutMs || 15000,
        commands,
      });
      return response.results || [];
    } catch (error) {
      const message = (error && error.message) || 'Impossible de joindre le routeur.';
      const wrapped = new Error(message);
      if (/refusée|refusé/i.test(message)) wrapped.code = 'TRAP';
      else if (/ne répond pas/i.test(message)) wrapped.code = 'TIMEOUT';
      else wrapped.code = 'NETWORK';
      throw wrapped;
    }
  }
  let response;
  try {
    response = await fetch(webApiUrl('/api/router'), {
      method: 'POST',
      headers: webApiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        host: endpoint.host,
        port: endpoint.port,
        username: router.username,
        password: router.password,
        timeout: timeoutMs || 15000,
        commands,
      }),
    });
  } catch {
    const error = new Error('Impossible de joindre le routeur depuis l\'ordinateur.');
    error.code = 'NETWORK';
    throw error;
  }
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) {
    const error = new Error(payload.error || 'Le serveur web refuse l’accès. Rouvrez le lien affiché au démarrage.');
    error.code = 'NETWORK';
    throw error;
  }
  if (!response.ok) {
    const error = new Error(payload.error || 'Impossible de joindre le routeur.');
    if (/refusée|refusé/i.test(error.message)) error.code = 'TRAP';
    else if (/ne répond pas/i.test(error.message)) error.code = 'TIMEOUT';
    else error.code = 'NETWORK';
    throw error;
  }
  return payload.results || [];
}

function routerAttemptBudget(index, hostCount, fullTimeout) {
  if (index >= hostCount - 1) return fullTimeout;
  // Lectures légères : bascule rapide vers l’autre adresse.
  // Lectures lourdes (dump tickets/scripts) : laisser le temps au 1er hôte,
  // sinon un ping OK + print long tombe en « Le routeur ne répond pas ».
  if (fullTimeout <= 10000) return Math.min(fullTimeout, 2500);
  return Math.min(fullTimeout, Math.max(12000, Math.floor(fullTimeout * 0.55)));
}

async function routerRun(router, commands, timeoutMs) {
  if (licenseOpsFrozen()) {
    const error = new Error(licenseFrozenMessage());
    error.code = 'LICENSE';
    throw error;
  }
  if (typeof routerParkedByPlan === 'function' && routerParkedByPlan(router?.id)) {
    const error = new Error('Ce routeur est hors offre. La communication est coupée.');
    error.code = 'QUOTA';
    throw error;
  }
  const hosts = routerHosts(router);
  if (!hosts.length) {
    const error = new Error('Adresse du routeur manquante.');
    error.code = 'NETWORK';
    throw error;
  }
  const fullTimeout = timeoutMs || 15000;
  const attempts = [];
  for (let index = 0; index < hosts.length; index += 1) {
    const budget = routerAttemptBudget(index, hosts.length, fullTimeout);
    try {
      const result = await routerRunOnce({ ...router, host: hosts[index] }, commands, budget);
      writeLastGoodHost(router.id, hosts[index]);
      return result;
    } catch (error) {
      attempts.push({ host: hosts[index], error });
      // Toujours tenter l’autre adresse : une erreur d’auth sur le local
      // ne doit pas empêcher d’essayer le VPN (et inversement).
      if (index >= hosts.length - 1) break;
    }
  }
  const trap = attempts.find((item) => item.error && item.error.code === 'TRAP');
  if (trap) throw trap.error;
  const last = attempts[attempts.length - 1];
  throw (last && last.error) || new Error('Impossible de joindre le routeur.');
}

async function testRouter(router) {
  const results = await routerRun(router, [['/system/identity/print']]);
  return { identity: results[0]?.rows?.[0]?.name || '' };
}

async function fetchProfiles(router) {
  const results = await routerRun(router, [['/ip/hotspot/user/profile/print']]);
  return (results[0]?.rows || [])
    .filter((row) => row.name)
    .map((row) => ({
      name: row.name,
      onLogin: row['on-login'] || '',
      rateLimit: row['rate-limit'] || '',
    }));
}

const SECURE_GROUP = 'tickets-api';
const SECURE_POLICIES = 'api,read,write,sensitive';

// Compte de gestion « full » du propriétaire : retenu en localStorage (jamais
// dans le store routers — sinon il partirait dans les invitations OPUS1).
function routerOwnerKey(routerId) {
  return `opus.router-owner.${Number(routerId) || 0}`;
}

function readRouterOwner(routerId) {
  try {
    const raw = localStorage.getItem(routerOwnerKey(routerId));
    const data = raw ? JSON.parse(raw) : null;
    return data && data.username && data.password ? data : null;
  } catch {
    return null;
  }
}

function writeRouterOwner(routerId, username, password) {
  try {
    localStorage.setItem(routerOwnerKey(routerId), JSON.stringify({ username, password }));
  } catch {
    // Stockage indisponible : les comptes vendeur-* seront juste ignorés.
  }
  scheduleDeviceVault();
}

// Dégrade l'utilisateur API vers le groupe restreint (ventes uniquement) et crée
// le compte de secours « full » CHOISI par le propriétaire : mêmes identifiants
// dans l'app, les invitations restent valides, mais un fichier divulgué ne
// donne plus les clés du routeur. Le compte de secours est vérifié AVANT la
// dégradation.
async function secureRouter(router, owner = {}) {
  const info = await routerRun(router, [
    ['/user/print', `?name=${router.username}`, '=.proplist=name,group'],
    ['/user/group/print', `?name=${SECURE_GROUP}`, '=.proplist=name'],
  ], 20000);
  const userRow = info[0].rows[0];
  if (!userRow) throw new Error('Utilisateur API introuvable sur le routeur.');
  if (userRow.group === SECURE_GROUP) {
    // Déjà sécurisé : si le proprio fournit ses identifiants, on les retient
    // pour pouvoir créer les comptes vendeur-* (policy requis pour /user).
    const name = String(owner.username || '').trim();
    const pass = String(owner.password || '');
    if (name && pass && name !== String(router.username)) {
      await routerRun(
        { ...router, username: name, password: pass },
        [['/system/identity/print']],
        15000,
      );
      writeRouterOwner(router.id, name, pass);
      return { changed: false, ownerStored: true };
    }
    return { changed: false };
  }
  const ownerName = String(owner.username || '').trim();
  const ownerPassword = String(owner.password || '');
  if (!/^[A-Za-z0-9_.-]{2,32}$/.test(ownerName)) {
    throw new Error('Nom d\'utilisateur invalide (2-32 car. : lettres, chiffres, - _ .).');
  }
  if (ownerName === String(router.username)) {
    throw new Error('Le compte de secours doit être différent de l\'utilisateur API.');
  }
  if (ownerPassword.length < 2) {
    throw new Error('Le mot de passe de secours doit contenir au moins 2 caractères.');
  }
  const taken = await routerRun(router, [
    ['/user/print', `?name=${ownerName}`, '=.proplist=name'],
  ], 15000);
  if (taken[0].rows.length) throw new Error(`« ${ownerName} » existe déjà sur le routeur.`);
  const commands = [];
  if (!info[1].rows.length) {
    commands.push(['/user/group/add', `=name=${SECURE_GROUP}`, `=policy=${SECURE_POLICIES}`]);
  }
  commands.push(['/user/add', `=name=${ownerName}`, '=group=full', `=password=${ownerPassword}`]);
  await routerRun(router, commands, 20000);
  await routerRun(
    { ...router, username: ownerName, password: ownerPassword },
    [['/system/identity/print']],
    15000,
  );
  writeRouterOwner(router.id, ownerName, ownerPassword);
  await routerRun(router, [
    ['/user/set', `=numbers=${router.username}`, `=group=${SECURE_GROUP}`],
  ], 15000);
  await routerRun(router, [
    ['/system/identity/print'],
    ['/ip/hotspot/user/profile/print', '=.proplist=name'],
  ], 20000);
  return { changed: true, ownerUsername: ownerName, ownerStored: true };
}

// Compte routeur par vendeur : chaque invitation crée « vendeur-<slug>-<id> »
// (groupe tickets-api) avec un mot de passe unique — révocation ciblée et
// démarcation du compte partagé/proprio. Requiert les identifiants proprio ;
// sinon l'invitation retombe sur le compte partagé.

function resellerRouterUserName(reseller) {
  const slug = String((reseller && (reseller.hmp_name || reseller.name)) || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 20) || 'vendeur';
  const id = Number(reseller && reseller.id) || 0;
  return `vendeur-${slug}-${id}`.slice(0, 32);
}

function generateRouterPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 16; i += 1) out += alphabet[randomBelow(alphabet.length)];
  return out;
}

// reuse : le compte existe et on a encore son mot de passe.
// keep : le compte existe mais le mot de passe local a disparu — ne pas le changer.
// create : le compte n'existe pas encore.
function resellerRouterPasswordPlan(exists, storedPass) {
  const password = String(storedPass || '');
  if (exists && password) return { action: 'reuse', password };
  if (exists) return { action: 'keep', password: '' };
  return { action: 'create', password: '' };
}

// Le compte dédié déjà en place n'est jamais remplacé par le compte partagé.
// Sans son mot de passe, on n'émet pas d'invitation : elle écraserait l'accès
// des téléphones qui l'ont encore.
function inviteRouterLogin(router, reseller, creds) {
  if (creds && creds.kept) return { blocked: true };
  if (creds && creds.username && creds.password) {
    return { username: creds.username, password: creds.password, shared: false };
  }
  if (reseller && reseller.router_user && reseller.router_pass) {
    return {
      username: reseller.router_user,
      password: reseller.router_pass,
      shared: false,
    };
  }
  if (reseller && reseller.router_user) return { blocked: true };
  return {
    username: (router && router.username) || '',
    password: (router && router.password) || '',
    shared: true,
  };
}

// Crée le compte vendeur-* si absent ; s'il existe, réutilise les identifiants
// déjà émis (ré-envoyer une invitation ne casse pas l'installation du vendeur).
// Jamais de nouveau mot de passe sur un compte déjà en place : ça coupait
// les téléphones qui avaient encore l'ancien.
// En cas de succès avec des identifiants proprio fournis, ils sont retenus
// (vérifiés par le routeur) pour les prochaines invitations.
async function ensureResellerRouterUser(router, reseller, owner) {
  if (!owner) return null;
  const management = { ...router, username: owner.username, password: owner.password };
  const name = reseller.router_user || resellerRouterUserName(reseller);
  const info = await routerRun(management, [
    ['/user/print', `?name=${name}`, '=.proplist=name'],
    ['/user/group/print', `?name=${SECURE_GROUP}`, '=.proplist=name'],
  ], 20000);
  const commands = [];
  if (!info[1].rows.length) {
    commands.push(['/user/group/add', `=name=${SECURE_GROUP}`, `=policy=${SECURE_POLICIES}`]);
  }
  const exists = info[0].rows.length > 0;
  const plan = resellerRouterPasswordPlan(exists, reseller.router_pass);
  // Compte déjà créé mais mot de passe local perdu : on ne le change pas.
  // Le régénérer coupait les téléphones qui avaient encore l'ancien.
  if (plan.action === 'keep') {
    if (commands.length) await routerRun(management, commands, 20000);
    writeRouterOwner(router.id, owner.username, owner.password);
    return { username: name, kept: true };
  }
  let password = plan.password;
  if (plan.action === 'create') {
    password = generateRouterPassword();
    commands.push(['/user/add', `=name=${name}`, `=group=${SECURE_GROUP}`, `=password=${password}`]);
  }
  if (commands.length) await routerRun(management, commands, 20000);
  writeRouterOwner(router.id, owner.username, owner.password);
  return { username: name, password };
}

// Suppression du compte routeur d'un vendeur révoqué (meilleur effort).
async function removeResellerRouterUser(router, reseller) {
  const owner = readRouterOwner(router.id);
  if (!owner || !(reseller && reseller.router_user)) return false;
  const management = { ...router, username: owner.username, password: owner.password };
  try {
    await routerRun(management, [
      ['/user/remove', `=numbers=${reseller.router_user}`],
    ], 15000);
    return true;
  } catch {
    return false;
  }
}

async function hotspotUserExists(router, name) {
  const results = await routerRun(router, [[
    '/ip/hotspot/user/print',
    `?name=${name}`,
    '=.proplist=name',
  ]], 8000);
  return (results[0]?.rows || []).length > 0;
}

const hotspotUserCache = new Map();
const HOTSPOT_USER_TTL_MS = 120000;

function hotspotUserCacheKey(router) {
  const host = cleanHost(router && (router.admin_host || router.host));
  return `${Number(router && router.id) || 0}|${host}|${Number(router && router.port) || 0}`;
}

async function listHotspotUsers(router, options = {}) {
  const key = hotspotUserCacheKey(router);
  if (!options.force) {
    const cached = hotspotUserCache.get(key);
    if (cached && cached.rows && cached.expires > Date.now()) return cached.rows;
    if (cached && cached.promise) return cached.promise;
  }
  const loadPromise = (async () => {
    // Dump complet nécessaire pour NOM et PREFIXE-NOM. Budget long :
    // un print de milliers d’users dépasse souvent 20 s (surtout via VPN).
    const results = await routerRun(router, [[
      '/ip/hotspot/user/print',
      '=.proplist=name,password,profile,comment,uptime,bytes-in,bytes-out',
    ]], 60000);
    const rows = results[0]?.rows || [];
    hotspotUserCache.set(key, { rows, expires: Date.now() + HOTSPOT_USER_TTL_MS });
    return rows;
  })();
  hotspotUserCache.set(key, { promise: loadPromise, expires: 0 });
  try {
    return await loadPromise;
  } catch (error) {
    const current = hotspotUserCache.get(key);
    if (current && current.promise === loadPromise) hotspotUserCache.delete(key);
    throw error;
  }
}

async function listHotspotUsersByComment(router, name) {
  const rows = await listHotspotUsers(router);
  return rows.filter((row) => row.name && commentMatchesName(row.comment, name));
}

async function listSaleScripts(router, options = {}) {
  const owners = Array.isArray(options.owners) ? options.owners.filter(Boolean) : [];
  const bounds = Array.isArray(options.bounds) ? options.bounds.filter((item) => item && item.gt && item.lt) : [];
  const cacheKey = scriptListCacheKey(router, owners, bounds);
  const cached = scriptListCache.get(cacheKey);
  if (!options.force && cached) {
    if (cached.entries && cached.expires > Date.now()) return cached.entries;
    if (cached.promise) return cached.promise;
  }
  if (!options.force) {
    const persisted = readPersistedScriptList(cacheKey);
    if (persisted) return persisted;
  }
  const loadPromise = (async () => {
    const queries = owners.length
      ? owners.map((owner) => ([
        '/system/script/print',
        `?owner=${owner}`,
        '=.proplist=.id,name,owner,comment',
      ]))
      : [[
        '/system/script/print',
        '=.proplist=.id,name,owner,comment',
      ]];
    const results = await routerRun(router, queries, owners.length ? 45000 : 60000);
    const rows = [];
    (results || []).forEach((result) => {
      (result?.rows || []).forEach((row) => rows.push(row));
    });
    // Chaque lecture est isolée : un refus du routeur ne jette pas les
    // scripts déjà reçus. hmp/mikhmon rattrape un owner qui n'est pas le mois.
    // Si une de ces lectures échoue, on lit tous les noms : le rapport ne
    // doit pas rester en dessous de ce qui est réellement sur le routeur.
    let complete = true;
    let extrasOk = true;
    const extraQueries = [
      ...bounds.map((item) => [`?>name=${item.gt}`, `?<name=${item.lt}`]),
      ['?comment=hmp'],
      ['?comment=mikhmon'],
    ];
    for (const words of extraQueries) {
      try {
        const extra = await routerRun(router, [[
          '/system/script/print',
          ...words,
          '=.proplist=.id,name,owner,comment',
        ]], 45000);
        (extra || []).forEach((result) => {
          (result?.rows || []).forEach((row) => rows.push(row));
        });
      } catch {
        extrasOk = false;
      }
    }
    if (!extrasOk && owners.length) {
      try {
        const all = await routerRun(router, [[
          '/system/script/print',
          '=.proplist=.id,name,owner,comment',
        ]], 60000);
        (all || []).forEach((result) => {
          (result?.rows || []).forEach((row) => rows.push(row));
        });
      } catch {
        complete = false;
      }
    }
    const seen = new Set();
    const parsed = [];
    rows.forEach((row) => {
      const entry = parseSaleScriptName(row.name);
      if (!entry || seen.has(entry.scriptName)) return;
      seen.add(entry.scriptName);
      parsed.push({
        ...entry,
        scriptId: row['.id'] || '',
        owner: row.owner || '',
        scriptComment: row.comment || '',
        resellerLabel: resellerNameFromComment(entry.comment),
      });
    });
    parsed.sort((a, b) => (
      a.date.localeCompare(b.date)
      || String(a.time || '').localeCompare(String(b.time || ''))
      || a.code.localeCompare(b.code)
    ));
    parsed.complete = complete;
    writePersistedScriptList(cacheKey, parsed);
    return parsed;
  })();
  scriptListCache.set(cacheKey, { promise: loadPromise, expires: 0 });
  try {
    return await loadPromise;
  } catch (error) {
    const current = scriptListCache.get(cacheKey);
    if (current && current.promise === loadPromise) scriptListCache.delete(cacheKey);
    throw error;
  }
}

async function findSaleScriptForCode(router, code, options = {}) {
  const wanted = String(code || '').trim();
  if (!wanted) return null;
  const today = localDateISO(new Date());
  const fromMonth = previousMonthKey();
  const owners = scriptOwnersBetween(`${fromMonth}-01`, today);
  const bounds = scriptNameBounds(`${fromMonth}-01`, today);
  const entries = await listSaleScripts(router, { owners, bounds });
  const hit = entries.find((entry) => entry.code === wanted);
  if (hit) return hit;
  // Pas de dump complet : trop lent. Les connexions anciennes sont déjà dans sales.
  if (options.deep) {
    const all = await listSaleScripts(router, { force: Boolean(options.force) });
    return all.find((entry) => entry.code === wanted) || null;
  }
  return null;
}

async function createHotspotUser(router, user) {
  await routerRun(router, [[
    '/ip/hotspot/user/add',
    `=name=${user.name}`,
    `=password=${user.password}`,
    `=profile=${user.profile}`,
    `=limit-uptime=${user.limitUptime}`,
    `=comment=${user.comment}`,
  ]], 10000);
}

function hotspotLoginUrl(host, code, password) {
  const secret = password || code;
  return `http://${cleanHost(host)}/login?username=${encodeURIComponent(code)}&password=${encodeURIComponent(secret)}`;
}

function normalizeCommentName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 80 || /[\r\n\t]/.test(name)) return '';
  return name;
}

function commentKey(value) {
  return stripAppCommentMark(value).replace(/\s+/g, ' ').toLocaleUpperCase('fr');
}

function commentMarksAppSale(comment) {
  return /^AP>/i.test(String(comment || '').trim());
}

// Commentaire routeur gardé tel quel (vc-…) : le script On Login de Hotspot Manager Pro
// ne crée le journal de vente que pour les commentaires vc/up. La marque « vendu dans l’app »
// est stockée dans app_marks (rememberAppSale), pas dans le commentaire.
function appSaleComment(comment) {
  return stripAppCommentMark(comment);
}

function commentMatchesName(comment, name) {
  const text = commentKey(stripAppCommentMark(comment));
  const wanted = commentKey(name);
  if (!text || !wanted) return false;
  if (text === wanted || text.endsWith(`-${wanted}`)) return true;
  const compactText = text.replace(/\s+/g, '');
  const compactWanted = wanted.replace(/\s+/g, '');
  return compactText === compactWanted || compactText.endsWith(`-${compactWanted}`);
}

function lotMatchesQuery(comment, query) {
  const wanted = commentKey(query);
  if (!wanted) return true;
  const text = commentKey(comment);
  if (text.includes(wanted)) return true;
  return commentMatchesName(comment, query);
}

async function exactCommentOwners(routerId) {
  const [assigned, sales, resellers] = await Promise.all([
    getAll('assigned'),
    getAll('sales'),
    getAll('resellers'),
  ]);
  const names = new Map(resellers.map((item) => [Number(item.id), item.hmp_name]));
  const owners = new Map();
  const add = (comment, resellerId) => {
    const key = commentKey(comment);
    if (!key) return;
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(Number(resellerId));
  };
  const router = Number(routerId);
  assigned.forEach((item) => {
    if (Number(item.router_id) === router) add(item.comment, item.reseller_id);
  });
  sales.forEach((sale) => {
    if (Number(sale.router_id) === router) add(sale.comment, sale.reseller_id);
  });
  return { owners, names };
}

function otherOwnersOf(book, comment, resellerId) {
  const ids = book.owners.get(commentKey(comment));
  if (!ids) return [];
  return [...ids]
    .filter((id) => id !== Number(resellerId))
    .map((id) => book.names.get(id) || 'un revendeur');
}

function ticketConsumed(row) {
  const uptime = String(row.uptime || '').trim().toLowerCase();
  const bytesIn = Number(row['bytes-in'] || 0);
  const bytesOut = Number(row['bytes-out'] || 0);
  if (bytesIn > 0 || bytesOut > 0) return true;
  if (!uptime || uptime === '0s' || uptime === '00:00:00') return false;
  return /[1-9]/.test(uptime);
}

async function activeHotspotNames(router) {
  try {
    const active = await routerRun(router, [[
      '/ip/hotspot/active/print',
      '=.proplist=user',
    ]], 8000);
    const names = new Set();
    (active[0]?.rows || []).forEach((row) => {
      if (row.user) names.add(row.user);
    });
    return names;
  } catch {
    return new Set();
  }
}

const ASSIGN_SCRIPT_MARK = '#OPUS-LOTS';
const ASSIGN_CHUNK_CHARS = 2800;
const manifestPublishAt = new Map();
const manifestPublishQueue = new Map();

// Attribution automatique (réglage global de l’admin) : un ticket libre dont le
// commentaire porte le nom ou un mot-clé d’UN SEUL revendeur du routeur lui est
// attribué. Ambigu (plusieurs revendeurs) ou déjà attribué : on ne touche pas.
let autoAssignRunning = null;

// Dernier passage visible pour l’admin (les échecs sont sinon silencieux).
const autoAssignStatusKey = 'opus.autoAssignStatus';

function readAutoAssignStatus() {
  try {
    return JSON.parse(localStorage.getItem(autoAssignStatusKey) || 'null');
  } catch {
    return null;
  }
}

function writeAutoAssignStatus(status) {
  try {
    localStorage.setItem(autoAssignStatusKey, JSON.stringify(status));
  } catch {
    // Indicateur seulement : sans stockage, le statut ne sera pas affiché.
  }
}

// Réglage : revendeurs inclus + empreinte des scripts installés par routeur.
async function autoAssignConfig() {
  const row = await getOne('settings', 'auto-assign');
  const resellerIds = Array.isArray(row && row.resellerIds)
    ? row.resellerIds.map(Number).filter(Boolean)
    : [];
  const routers = row && row.routers && typeof row.routers === 'object' ? { ...row.routers } : {};
  return { resellerIds, routers };
}

async function saveAutoAssignConfig(config) {
  await putOne('settings', { id: 'auto-assign', resellerIds: config.resellerIds, routers: config.routers });
}

const AUTO_RUN_SCRIPT = 'opus-auto-run';
const AUTO_SCHEDULER = 'opus-auto-assign';
const AUTO_MARK = 'OPUS-AUTO';
// Incrémenter quand le texte des scripts routeur change : force la réinstallation.
const AUTO_SCRIPT_VERSION = 3;

function autoRuleBase(resellerId) {
  return `opus-auto-${Number(resellerId) || 0}`;
}

function autoLotsBase(resellerId) {
  return `opus-lots-${Number(resellerId) || 0}-auto`;
}

// Mot-clé utilisable dans un script RouterOS : sans guillemets ni caractères spéciaux.
function autoRouterKey(value) {
  return commentKey(value).replace(/[\\"$\[\]{};\r\n\t]/g, '').replace(/\s+/g, ' ').trim();
}

// Clés d’un revendeur : son nom et ses mots-clés, sauf ceux partagés avec un autre revendeur du routeur.
function autoRouterKeys(reseller, routerResellers) {
  const others = new Set();
  routerResellers.forEach((item) => {
    if (Number(item.id) === Number(reseller.id)) return;
    resellerSaleLabels(item).forEach((label) => others.add(autoRouterKey(label)));
  });
  const keys = resellerSaleLabels(reseller)
    .map(autoRouterKey)
    .filter((key) => key && !others.has(key));
  return [...new Set(keys)];
}

// Script RouterOS par revendeur : relit les tickets du routeur et écrit la liste
// des commentaires libres qui correspondent (même règle que l’app).
function autoRuleSource(resellerId, keys) {
  const list = keys.map((key) => `"${key}"`).join(';');
  return [
    `# ${AUTO_MARK} revendeur ${Number(resellerId)} : genere par Tickets, ne pas modifier`,
    `:local keys {${list}}`,
    `:local out "#${AUTO_MARK}\\n"`,
    // Filtre moteur : les tickets deja consommes (trafic) sont exclus avant
    // la boucle — evite des dizaines de milliers de lectures par passage.
    ':foreach u in=[/ip hotspot user find where (bytes-in = 0 and bytes-out = 0)] do={',
    ':local c [/ip hotspot user get $u comment]',
    ':local up [:tostr [/ip hotspot user get $u uptime]]',
    ':if ((($up = "0s") or ($up = "00:00:00") or ($up = "")) and ([:pick $c 0 3] != "AP>")) do={',
    ':foreach k in=$keys do={',
    ':local L [:len $c]',
    ':local K [:len $k]',
    ':if (($c = $k) or (($L > $K) and ([:pick $c ($L - $K - 1) $L] = ("-" . $k)))) do={',
    ':set out ($out . "#" . $c . "\\n")',
    '}',
    '}',
    '}',
    '}',
    `/system script set [find name="${autoLotsBase(resellerId)}"] source=$out`,
  ].join('\n');
}

function autoRunSource(resellerIds) {
  return resellerIds
    .map((id) => `:do { /system script run ${autoRuleBase(id)} } on-error={}`)
    .join('\n');
}

async function installAutoAssignOnRouter(router, rules) {
  const listed = await routerRun(router, [[
    '/system/script/print',
    `?comment=${AUTO_MARK}`,
    '=.proplist=.id,name',
  ]], 15000);
  const existing = new Map((listed[0]?.rows || []).map((row) => [row.name, row['.id']]));
  const commands = [];
  const wanted = new Set();
  const put = (name, source) => {
    const id = existing.get(name);
    if (id) commands.push(['/system/script/set', `=.id=${id}`, `=source=${source}`]);
    else commands.push(['/system/script/add', `=name=${name}`, `=source=${source}`, `=comment=${AUTO_MARK}`]);
  };
  rules.forEach((rule) => {
    const rulesName = autoRuleBase(rule.resellerId);
    const lotsName = autoLotsBase(rule.resellerId);
    wanted.add(rulesName);
    wanted.add(lotsName);
    put(rulesName, autoRuleSource(rule.resellerId, rule.keys));
    if (!existing.has(lotsName)) {
      commands.push(['/system/script/add', `=name=${lotsName}`, `=source=#${AUTO_MARK}`, `=comment=${AUTO_MARK}`]);
    }
  });
  if (rules.length) {
    wanted.add(AUTO_RUN_SCRIPT);
    put(AUTO_RUN_SCRIPT, autoRunSource(rules.map((rule) => rule.resellerId)));
  }
  existing.forEach((id, name) => {
    if (!wanted.has(name)) commands.push(['/system/script/remove', `=.id=${id}`]);
  });
  const sched = await routerRun(router, [[
    '/system/scheduler/print',
    `?name=${AUTO_SCHEDULER}`,
    '=.proplist=.id',
  ]], 15000);
  const schedId = (sched[0]?.rows || [])[0]?.['.id'];
  if (rules.length) {
    const words = ['=interval=5m', `=on-event=/system script run ${AUTO_RUN_SCRIPT}`, '=start-time=startup'];
    if (schedId) commands.push(['/system/scheduler/set', `=.id=${schedId}`, ...words]);
    else commands.push(['/system/scheduler/add', `=name=${AUTO_SCHEDULER}`, ...words, `=comment=${AUTO_MARK}`]);
  } else if (schedId) {
    commands.push(['/system/scheduler/remove', `=.id=${schedId}`]);
  }
  if (commands.length) await routerRun(router, commands, 30000);
}

async function syncAutoAssignRouters(config, resellers, routers) {
  const included = new Set(config.resellerIds);
  let changed = false;
  for (const router of routers) {
    const routerId = Number(router.id);
    const onRouter = resellers.filter((item) => Number(item.router_id) === routerId);
    const rules = onRouter
      .filter((item) => included.has(Number(item.id)) && item.active === 1)
      .map((item) => ({ resellerId: Number(item.id), keys: autoRouterKeys(item, onRouter) }))
      .filter((rule) => rule.keys.length);
    const hash = assignmentStamp([String(AUTO_SCRIPT_VERSION), JSON.stringify(rules)], []);
    if (!rules.length && config.routers[routerId] === undefined) continue;
    if (config.routers[routerId] === hash) continue;
    try {
      await installAutoAssignOnRouter(router, rules);
      config.routers[routerId] = hash;
      changed = true;
    } catch {
      // Routeur injoignable : nouvel essai au prochain passage.
    }
  }
  if (changed) await saveAutoAssignConfig(config);
}

async function runAutoAssign() {
  if (autoAssignRunning) return autoAssignRunning;
  autoAssignRunning = (async () => {
    const config = await autoAssignConfig();
    const [resellers, routers, sales, assignedNow] = await Promise.all([
      getAll('resellers'),
      getAll('routers'),
      getAll('sales'),
      getAll('assigned'),
    ]);
    await syncAutoAssignRouters(config, resellers, routers);
    if (!config.resellerIds.length) return { count: 0, enabled: false };
    const included = new Set(config.resellerIds);
    const takenIds = new Set(assignedNow.map((item) => item.id));
    const routerIds = [...new Set(resellers
      .filter((item) => included.has(Number(item.id)) && item.active === 1)
      .map((item) => Number(item.router_id)))];
    const at = new Date().toISOString();
    const fresh = [];
    const touched = new Set();
    let readOk = 0;
    let readFail = 0;
    for (const routerId of routerIds) {
      const router = routers.find((item) => Number(item.id) === routerId);
      if (!router) continue;
      const onRouter = resellers.filter((item) => Number(item.router_id) === routerId);
      let rows = [];
      let activeNames = new Set();
      try {
        [rows, activeNames] = await Promise.all([
          listHotspotUsers(router),
          activeHotspotNames(router),
        ]);
        readOk += 1;
      } catch {
        readFail += 1;
        continue;
      }
      const sold = new Set(sales
        .filter((sale) => Number(sale.router_id) === routerId)
        .map((sale) => String(sale.code || '').trim().toLowerCase()));
      const book = await exactCommentOwners(routerId);
      for (const row of rows) {
        if (!row.name || sold.has(String(row.name).trim().toLowerCase())
          || activeNames.has(row.name) || ticketConsumed(row)) continue;
        if (commentMarksAppSale(row.comment)) continue;
        const id = `${routerId}:${row.name}`;
        if (takenIds.has(id)) continue;
        // Le revendeur le plus spécifique gagne ; on ne saute que les vraies
        // égalités (deux revendeurs au même meilleur score).
        let reseller = null;
        let best = 0;
        let tied = false;
        for (const item of onRouter) {
          const score = resellerCommentScore(item, row.comment);
          if (!score) continue;
          if (score > best) {
            best = score;
            reseller = item;
            tied = false;
          } else if (score === best) {
            tied = true;
          }
        }
        if (!reseller || tied) continue;
        if (reseller.active !== 1 || !included.has(Number(reseller.id))) continue;
        if (otherOwnersOf(book, row.comment, reseller.id).length) continue;
        takenIds.add(id);
        touched.add(Number(reseller.id));
        fresh.push({
          id,
          router_id: routerId,
          reseller_id: reseller.id,
          name: row.name,
          password: row.password || row.name,
          profile: row.profile || '',
          comment: row.comment || '',
          assigned_at: at,
        });
      }
    }
    if (fresh.length) {
      await putMany('assigned', fresh);
      touched.forEach((resellerId) => publishAssignmentsLater(resellerId));
    }
    const unreachable = routerIds.length > 0 && readOk === 0 && readFail > 0;
    const status = {
      at: Date.now(),
      ok: !unreachable,
      error: unreachable ? 'Routeur injoignable — nouvel essai dans 2 min.' : '',
    };
    writeAutoAssignStatus(status);
    return { count: fresh.length, enabled: true, status };
  })().finally(() => {
    autoAssignRunning = null;
  });
  return autoAssignRunning;
}

function assignScriptBase(resellerId) {
  return `opus-lots-${Number(resellerId) || 0}`;
}

function assignmentStamp(keys, names) {
  const text = `${keys.join('\n')}|${names.join('\n')}`;
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function chunkAssignmentKeys(keys) {
  const chunks = [];
  let current = [];
  let size = 48;
  keys.forEach((key) => {
    const line = key.length + 2;
    if (current.length && size + line > ASSIGN_CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      size = 48;
    }
    current.push(key);
    size += line;
  });
  chunks.push(current);
  return chunks;
}

function assignmentSource(keys, part, total, stamp) {
  const lines = [`${ASSIGN_SCRIPT_MARK} ${part}/${total} s=${stamp}`];
  keys.forEach((key) => lines.push(`#${key}`));
  return lines.join('\n');
}

function parseAssignmentSource(source) {
  const lines = String(source || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const header = lines.find((line) => line.startsWith(ASSIGN_SCRIPT_MARK));
  if (!header) return null;
  const match = header.match(/^#OPUS-LOTS\s+(\d+)\s*\/\s*(\d+)\s+s=([0-9a-f]+)\s*$/i);
  if (!match) return null;
  const keys = [];
  lines.forEach((line) => {
    if (!line.startsWith('#') || line.startsWith(ASSIGN_SCRIPT_MARK)) return;
    const key = line.slice(1).trim();
    if (key) keys.push(key);
  });
  return {
    part: Number(match[1]),
    total: Number(match[2]),
    stamp: match[3].toLowerCase(),
    keys,
  };
}

function assignScriptPrint(name) {
  return [
    '/system/script/print',
    `?name=${name}`,
    '=.proplist=.id,name,source',
  ];
}

async function readMainAssignmentManifest(router, resellerId) {
  const base = assignScriptBase(resellerId);
  const first = await routerRun(router, [assignScriptPrint(base)], 12000);
  const row = (first[0]?.rows || [])[0];
  const parsed = row ? parseAssignmentSource(row.source) : null;
  if (!parsed) return null;
  const keys = [...parsed.keys];
  const total = Math.min(Math.max(parsed.total || 1, 1), 40);
  if (total > 1) {
    const commands = [];
    for (let part = 2; part <= total; part += 1) commands.push(assignScriptPrint(`${base}-${part}`));
    const rest = await routerRun(router, commands, 20000);
    (rest || []).forEach((result) => {
      const extra = parseAssignmentSource((result?.rows || [])[0]?.source);
      if (extra) keys.push(...extra.keys);
    });
  }
  return {
    stamp: parsed.stamp,
    keys: [...new Set(keys)],
  };
}

// Liste automatique écrite par le routeur (script opus-lots-<id>-auto).
async function readAutoAssignKeys(router, resellerId) {
  const result = await routerRun(router, [assignScriptPrint(autoLotsBase(resellerId))], 12000);
  const source = String((result[0]?.rows || [])[0]?.source || '');
  return source.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('#') && !line.startsWith(`#${AUTO_MARK}`))
    .map((line) => String(line.slice(1)).trim())
    .filter(Boolean);
}

// Fusionne la liste de l’admin et la liste automatique du routeur.
async function readAssignmentManifest(router, resellerId) {
  const main = await readMainAssignmentManifest(router, resellerId);
  const auto = await readAutoAssignKeys(router, resellerId);
  if (!main && !auto.length) return null;
  return {
    stamp: `${main ? main.stamp : 'none'}+${assignmentStamp(auto, [])}`,
    keys: [...new Set([...(main ? main.keys : []), ...auto])],
  };
}

async function writeAssignmentManifest(router, resellerId, keys, stamp) {
  const chunks = chunkAssignmentKeys(keys);
  const total = chunks.length;
  const base = assignScriptBase(resellerId);
  const current = await routerRun(router, [assignScriptPrint(base)], 12000);
  const previous = parseAssignmentSource((current[0]?.rows || [])[0]?.source);
  const probeCount = Math.min(Math.max(total, previous ? previous.total : 1), 40);
  const names = [];
  for (let part = 1; part <= probeCount; part += 1) {
    names.push(part === 1 ? base : `${base}-${part}`);
  }
  const listed = await routerRun(router, names.map((name) => assignScriptPrint(name)), 20000);
  const found = new Map();
  (listed || []).forEach((result, index) => {
    const row = (result?.rows || [])[0];
    if (row && row['.id']) found.set(names[index], row['.id']);
  });
  const commands = [];
  for (let part = 1; part <= total; part += 1) {
    const name = names[part - 1];
    const source = assignmentSource(chunks[part - 1], part, total, stamp);
    const id = found.get(name);
    if (id) {
      commands.push(['/system/script/set', `=.id=${id}`, `=source=${source}`, '=comment=OPUS attributions']);
    } else {
      commands.push(['/system/script/add', `=name=${name}`, `=source=${source}`, '=comment=OPUS attributions']);
    }
  }
  for (let part = total + 1; part <= probeCount; part += 1) {
    const id = found.get(names[part - 1]);
    if (id) commands.push(['/system/script/remove', `=.id=${id}`]);
  }
  if (commands.length) await routerRun(router, commands, 20000);
}

async function publishResellerAssignmentManifest(resellerId) {
  const id = Number(resellerId) || 0;
  const reseller = await getOne('resellers', id);
  if (!reseller) return false;
  const router = await getOne('routers', Number(reseller.router_id));
  if (!router || !router.host) return false;
  const rows = (await getAll('assigned')).filter((item) => Number(item.reseller_id) === id);
  // Commentaires BRUTS dans le manifeste : le téléphone les requête en
  // ?comment= exact — plus besoin du dump complet des utilisateurs.
  const keys = [...new Set(rows.map((item) => String(item.comment || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'fr'));
  const names = rows.map((item) => String(item.name || '').trim()).filter(Boolean)
    .sort((a, b) => a.localeCompare(b, 'fr'));
  await writeAssignmentManifest(router, id, keys, assignmentStamp(keys, names));
  return true;
}

function enqueueAssignmentPublish(resellerId) {
  const id = Number(resellerId) || 0;
  const previous = manifestPublishQueue.get(id) || Promise.resolve();
  const job = previous.catch(() => {}).then(() => publishResellerAssignmentManifest(id));
  manifestPublishQueue.set(id, job);
  job.finally(() => {
    if (manifestPublishQueue.get(id) === job) manifestPublishQueue.delete(id);
  });
  return job;
}

function warnAssignmentNotPublished() {
  if (typeof showToast === 'function') {
    showToast('Le routeur n’a pas pris la liste : le téléphone du revendeur se mettra à jour dès qu’il répond.', 'err', 5000);
  }
}

// L’écran n’attend pas le routeur : la liste part en arrière-plan.
function publishAssignmentsLater(resellerId) {
  const id = Number(resellerId) || 0;
  if (!id) return;
  manifestPublishAt.set(id, Date.now());
  enqueueAssignmentPublish(id)
    .then((done) => { if (done === false) warnAssignmentNotPublished(); })
    .catch(() => {
      manifestPublishAt.delete(id);
      warnAssignmentNotPublished();
    });
}

function scheduleAssignmentPublish(resellers) {
  const now = Date.now();
  (Array.isArray(resellers) ? resellers : []).forEach((reseller) => {
    const id = Number(reseller && reseller.id) || 0;
    if (!id) return;
    const at = manifestPublishAt.get(id) || 0;
    if (now - at < 180000) return;
    manifestPublishAt.set(id, now);
    enqueueAssignmentPublish(id).catch(() => {
      manifestPublishAt.delete(id);
    });
  });
}

function rememberAssignmentStamp(resellerId, stamp) {
  try { sessionStorage.setItem(`opus.assignStamp.${resellerId}`, stamp); } catch { /* navigation privée */ }
}

function readAssignmentStamp(resellerId) {
  try { return sessionStorage.getItem(`opus.assignStamp.${resellerId}`) || ''; } catch { return ''; }
}

async function applyAssignmentManifest(reseller, router, baseRouter, keys) {
  const rawKeys = [...new Set((keys || []).map((key) => String(key || '').trim()).filter(Boolean))];
  const wanted = new Set(rawKeys.map((key) => commentKey(key)).filter(Boolean));
  const resellerId = Number(reseller.id);
  const [sales, existing] = await Promise.all([getAll('sales'), getAll('assigned')]);
  const sold = new Set(
    sales
      .filter((sale) => Number(sale.router_id) === Number(baseRouter.id))
      .map((sale) => String(sale.code || '').trim().toLowerCase()),
  );
  const mine = existing.filter((item) => Number(item.reseller_id) === resellerId);
  const kept = (item) => item.handed_at || item.channel === 'AP';
  let removed = 0;
  const drop = async (item) => {
    await deleteOne('assigned', item.id);
    removed += 1;
  };
  if (!wanted.size) {
    for (const item of mine) {
      if (!kept(item)) await drop(item);
    }
    return { added: 0, removed };
  }
  const knownIds = new Set(mine.map((item) => item.id));
  let added = 0;
  // Requêtes ciblées par commentaire — une seule connexion pour tout le
  // manifeste au lieu du dump complet des utilisateurs (jusqu'à ~60 s).
  const rows = [];
  const seenNames = new Set();
  const collect = (list) => {
    (list || []).forEach((row) => {
      if (row && row.name && !seenNames.has(row.name)) {
        seenNames.add(row.name);
        rows.push(row);
      }
    });
  };
  const queries = [];
  rawKeys.forEach((raw) => {
    const variants = /^AP>/i.test(raw) ? [raw] : [raw, `AP>${raw}`];
    variants.forEach((comment) => {
      queries.push([
        '/ip/hotspot/user/print',
        `?comment=${comment}`,
        '=.proplist=name,password,profile,comment,uptime,bytes-in,bytes-out',
      ]);
    });
  });
  if (queries.length && queries.length <= 160) {
    const results = await routerRun(router, queries, 30000);
    (results || []).forEach((result) => collect(result?.rows));
  }
  // Clé tout en capitales = ancien manifeste normalisé ou commentaire tout
  // en capitales : le dump reste nécessaire pour la retrouver exactement.
  const needsDump = queries.length > 160 || rawKeys.some((key) => !/[a-zà-öø-ÿ]/.test(key));
  if (needsDump) collect(await listHotspotUsers(router));
  for (const row of rows) {
    if (!row.name || sold.has(String(row.name).trim().toLowerCase()) || ticketConsumed(row)) continue;
    if (!wanted.has(commentKey(row.comment))) continue;
    const id = `${baseRouter.id}:${row.name}`;
    if (knownIds.has(id)) continue;
    await putOne('assigned', {
      id,
      router_id: baseRouter.id,
      reseller_id: reseller.id,
      name: row.name,
      password: row.password || row.name,
      profile: row.profile || '',
      comment: row.comment || '',
      assigned_at: new Date().toISOString(),
    });
    knownIds.add(id);
    added += 1;
  }
  const liveNames = new Set(rows.map((row) => row.name).filter(Boolean));
  for (const item of mine) {
    if (kept(item)) continue;
    if (!wanted.has(commentKey(item.comment)) || !liveNames.has(item.name)) await drop(item);
  }
  return { added, removed };
}

/**
 * Aligne les lots du téléphone sur la liste écrite par l’admin sur le routeur.
 * Sans cette liste (ancienne app), on garde l’ancien rattrapage par nom.
 */
async function syncResellerAssignedFromRouter(reseller, options = {}) {
  if (licenseOpsFrozen()) return { added: 0, removed: 0 };
  const resellerId = Number(reseller && reseller.id) || 0;
  const cached = assignedSyncCache.get(resellerId);
  if (cached && cached.promise) return cached.promise;
  if (!options.fresh && cached && cached.expires > Date.now()) return cached.result || { added: 0, removed: 0 };
  const job = syncResellerAssignedNow(reseller);
  assignedSyncCache.set(resellerId, { promise: job, expires: 0 });
  try {
    const result = await job;
    assignedSyncCache.set(resellerId, { result, expires: Date.now() + ASSIGNED_SYNC_TTL_MS });
    return result;
  } catch (error) {
    if (assignedSyncCache.get(resellerId)?.promise === job) assignedSyncCache.delete(resellerId);
    throw error;
  }
}

async function syncResellerAssignedNow(reseller) {
  const resellerId = Number(reseller && reseller.id) || 0;
  const baseRouter = await getOne('routers', Number(reseller.router_id));
  if (!baseRouter) return { added: 0, removed: 0 };
  const router = routerForReseller(baseRouter, reseller) || baseRouter;
  try {
    const manifest = await readAssignmentManifest(router, resellerId);
    if (manifest) {
      if (readAssignmentStamp(resellerId) === manifest.stamp) return { added: 0, removed: 0 };
      const result = await applyAssignmentManifest(reseller, router, baseRouter, manifest.keys);
      rememberAssignmentStamp(resellerId, manifest.stamp);
      return result;
    }
  } catch {
    // Liste absente ou routeur occupé : on tente l’ancien rattrapage.
  }
  const labels = resellerSaleLabels(reseller);
  if (!labels.length) return { added: 0, removed: 0 };

  const [sales, existing] = await Promise.all([getAll('sales'), getAll('assigned')]);
  const sold = new Set(
    sales
      .filter((sale) => Number(sale.router_id) === Number(baseRouter.id))
      .map((sale) => String(sale.code || '').trim().toLowerCase()),
  );
  const mine = existing.filter((item) => Number(item.reseller_id) === Number(reseller.id));
  const knownComments = new Set(mine.map((item) => commentKey(item.comment)).filter(Boolean));
  const knownIds = new Set(existing.map((item) => item.id));
  const empty = mine.length === 0;
  let added = 0;

  for (const label of labels) {
    let rows = [];
    try {
      rows = await listHotspotUsersByComment(router, label);
    } catch {
      continue;
    }
    for (const row of rows) {
      if (!row.name || sold.has(String(row.name).trim().toLowerCase()) || ticketConsumed(row)) continue;
      const key = commentKey(row.comment);
      if (!empty && key && !knownComments.has(key)) continue;
      const id = `${baseRouter.id}:${row.name}`;
      if (knownIds.has(id)) continue;
      await putOne('assigned', {
        id,
        router_id: baseRouter.id,
        reseller_id: reseller.id,
        name: row.name,
        password: row.password || row.name,
        profile: row.profile || '',
        comment: row.comment || '',
        assigned_at: new Date().toISOString(),
      });
      knownIds.add(id);
      added += 1;
      if (key) knownComments.add(key);
    }
  }
  return { added, removed: 0 };
}

async function readTicketUsage(router, codes) {
  const wanted = new Set(codes);
  const found = new Map();
  const results = await routerRun(router, [[
    '/ip/hotspot/user/print',
    '=.proplist=name,uptime,bytes-in,bytes-out',
  ]], 20000);
  (results[0]?.rows || []).forEach((row) => {
    if (!row.name || !wanted.has(row.name)) return;
    found.set(row.name, ticketConsumed(row));
  });
  try {
    const active = await routerRun(router, [[
      '/ip/hotspot/active/print',
      '=.proplist=user',
    ]], 8000);
    (active[0]?.rows || []).forEach((row) => {
      if (row.user && wanted.has(row.user)) found.set(row.user, true);
    });
  } catch {
    // La liste des sessions complète la lecture des utilisateurs.
  }
  return found;
}

function saleRecord(sale, resellers, routers) {
  const seller = resellers.find((item) => item.id === sale.reseller_id);
  const router = routers.find((item) => item.id === sale.router_id);
  const keyword = resellerNameFromComment(sale.comment) || sale.reseller_name || (seller ? seller.hmp_name : '');
  return {
    id: sale.id,
    when: sale.connected_at || formatDateTime(sale.created_at),
    date: sale.sale_date,
    reseller: seller ? seller.hmp_name : (sale.reseller_name || ''),
    keyword,
    router: router ? router.name : '',
    code: sale.code,
    profile: sale.profile_name,
    price: sale.price,
    validity: sale.validity,
    limitUptime: sale.limit_uptime,
    comment: stripAppCommentMark(sale.comment || ''),
    source: sale.source === 'AP' ? 'AP' : 'HAP',
    loginUrl: router ? hotspotLoginUrl(router.host, sale.code, sale.password) : sale.code,
  };
}

function saleSourceFromAssigned(ticket) {
  return ticket.handed_at || ticket.channel === 'AP' ? 'AP' : 'HAP';
}

function appMarkId(routerId, code) {
  return `${Number(routerId)}:${String(code || '').trim()}`;
}

function sameTicketCode(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

/** Remise / vente faite dans l’app (écran Vendre) → badge AP durable. */
async function rememberAppSale(routerId, code, resellerId = 0) {
  const trimmed = String(code || '').trim();
  if (!trimmed || !routerId) return;
  try {
    await putOne('app_marks', {
      id: appMarkId(routerId, trimmed),
      router_id: Number(routerId),
      code: trimmed,
      reseller_id: Number(resellerId) || 0,
      at: new Date().toISOString(),
    });
  } catch {
    // Store indisponible : on met quand même à jour les ventes locales.
  }
  await upgradeSalesSourceToApp(routerId, trimmed);
}

async function forgetAppSale(routerId, code) {
  const trimmed = String(code || '').trim();
  if (!trimmed || !routerId) return;
  try {
    await deleteOne('app_marks', appMarkId(routerId, trimmed));
  } catch {
    // ignore
  }
}

async function upgradeSalesSourceToApp(routerId, code) {
  const sales = await getAll('sales');
  for (const sale of sales) {
    if (Number(sale.router_id) !== Number(routerId)) continue;
    if (!sameTicketCode(sale.code, code)) continue;
    if (sale.source === 'AP') continue;
    sale.source = 'AP';
    await putOne('sales', sale);
  }
}

function saleSourceFromEvidence(held, mark, userComment, journalComment) {
  if (mark || commentMarksAppSale(userComment) || commentMarksAppSale(journalComment)) return 'AP';
  return saleSourceFromAssigned(held || {});
}

/**
 * Propage la preuve « vendu dans l'app » via le routeur : le commentaire du
 * script journalier est libre et lu par tous les appareils (admin + revendeurs).
 * Une SEULE connexion pour tout le lot — un appel par vente saturait l'API
 * MikroTik quand plusieurs téléphones synchronisent (liaison qui tombe).
 */
async function markSaleScriptsAsApp(router, entries) {
  const commands = (entries || [])
    .filter((entry) => entry && entry.scriptId && !commentMarksAppSale(entry.scriptComment))
    .map((entry) => [
      '/system/script/set',
      `=.id=${entry.scriptId}`,
      `=comment=AP>${entry.scriptComment || ''}`,
    ]);
  if (!commands.length) return;
  try {
    await routerRun(router, commands, 45000);
  } catch {
    // Marquage facultatif : la preuve locale suffit déjà sur cet appareil.
  }
}

async function rematchAppSaleSources() {
  return rematchAppSaleSourcesFor(0);
}

/**
 * Ne fait qu’UPGRADER HAP → AP s’il existe une preuve locale.
 * Ne descend jamais AP → HAP (évite d’effacer une source correcte).
 */
async function repairSaleSourcesFromEvidence(resellerId = 0) {
  return rematchAppSaleSourcesFor(resellerId);
}

async function rematchAppSaleSourcesFor(resellerId = 0) {
  const [sales, marks, assigned] = await Promise.all([
    getAll('sales'),
    getAll('app_marks'),
    getAll('assigned'),
  ]);
  const apCodes = new Set();
  marks.forEach((mark) => {
    if (mark && mark.router_id != null && mark.code) {
      apCodes.add(`${Number(mark.router_id)}:${String(mark.code).trim().toLowerCase()}`);
    }
  });
  assigned.forEach((item) => {
    if (!item || item.router_id == null || !item.name) return;
    if (!(item.handed_at || item.channel === 'AP')) return;
    apCodes.add(`${Number(item.router_id)}:${String(item.name).trim().toLowerCase()}`);
  });
  let updated = 0;
  for (const sale of sales) {
    if (!sale || sale.source === 'AP') continue;
    if (resellerId && Number(sale.reseller_id) !== Number(resellerId)) continue;
    const key = `${Number(sale.router_id)}:${String(sale.code || '').trim().toLowerCase()}`;
    if (!apCodes.has(key)) continue;
    sale.source = 'AP';
    await putOne('sales', sale);
    updated += 1;
  }
  return updated;
}

// Une ligne par script journalier. Deux scripts du même code (reconnexion
// ou code réutilisé un autre jour) sont deux ventes. Seul un doublon du
// même script est retiré.
function saleIdentityKey(sale) {
  const script = String(sale?.script_key || '').trim();
  if (script) return `script:${Number(sale?.router_id) || 0}:${script}`;
  return `code:${Number(sale?.router_id) || 0}:${String(sale?.code || '').trim().toLowerCase()}:${saleDay(sale)}`;
}

async function dedupeSalesForRouter(routerId) {
  const sales = await getAll('sales');
  const best = new Map();
  const drop = [];
  for (const sale of sales) {
    if (routerId && Number(sale.router_id) !== Number(routerId)) continue;
    const key = saleIdentityKey(sale);
    const prev = best.get(key);
    if (!prev) {
      best.set(key, sale);
      continue;
    }
    const preferSale = (sale.source === 'AP' && prev.source !== 'AP')
      || (sale.source === prev.source && Number(sale.id) < Number(prev.id));
    if (preferSale) {
      drop.push(prev);
      best.set(key, sale);
    } else {
      drop.push(sale);
    }
  }
  for (const sale of drop) await deleteOne('sales', sale.id);
  return drop.length;
}

async function saleExistsForCode(routerId, code) {
  const sales = await getAll('sales');
  return sales.some((sale) => Number(sale.router_id) === Number(routerId) && sale.code === code);
}

async function findSaleForCode(routerId, code) {
  const sales = await getAll('sales');
  return sales.find((sale) => Number(sale.router_id) === Number(routerId) && sale.code === code) || null;
}

function formatVenduMessage(dateValue, timeValue = '') {
  const raw = String(dateValue || '').trim();
  let datePart = raw;
  let timePart = String(timeValue || '').trim();
  if (raw.includes(' ')) {
    const bits = raw.split(/\s+/);
    datePart = bits[0] || '';
    if (!timePart) timePart = bits.slice(1).join(' ');
  }
  const match = datePart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const frDate = match ? `${match[3]}/${match[2]}/${match[1]}` : datePart;
  if (!frDate) return 'Ce ticket a déjà été vendu.';
  return timePart
    ? `Ce ticket a été vendu le ${frDate} à ${timePart}.`
    : `Ce ticket a été vendu le ${frDate}.`;
}

function ticketResponse(router, ticket, profile, whenIso) {
  const password = ticket.password && ticket.password !== ticket.name ? ticket.password : '';
  const host = router ? router.host : '';
  return {
    code: ticket.name,
    profile: profile.name,
    price: profile.price,
    validity: profile.validity,
    limitUptime: profile.limit_uptime,
    comment: stripAppCommentMark(ticket.comment || ''),
    loginUrl: host ? hotspotLoginUrl(host, ticket.name, ticket.password) : ticket.name,
    when: formatDateTime(whenIso),
    pending: true,
  };
}

const salesDedupedRouters = new Set();
let syncSideFixesDone = false;
async function syncSideFixesOnce() {
  if (syncSideFixesDone) return;
  syncSideFixesDone = true;
  await rematchOrphanScriptSales();
  await rematchAppSaleSourcesFor(0);
}

async function writeSalesBatch(rows, assignedIds) {
  if (!rows.length && !assignedIds.length) return;
  const db = await openDatabase();
  const tx = db.transaction(['sales', 'assigned'], 'readwrite');
  const salesStore = tx.objectStore('sales');
  const assignedStore = tx.objectStore('assigned');
  rows.forEach((row) => salesStore.put(row));
  assignedIds.forEach((id) => assignedStore.delete(id));
  await transactionDone(tx);
}

async function syncHapSales({ resellerId = 0, routerId = 0, from = '', to = '', force = false } = {}) {
  if (licenseOpsFrozen()) {
    return { warning: licenseFrozenMessage(), created: 0, removed: 0, read: 0 };
  }
  const windowFrom = from || `${currentMonthKey()}-01`;
  const windowTo = to || localDateISO(new Date());
  const cacheKey = syncSalesCacheKey({ resellerId, routerId, from: windowFrom, to: windowTo });
  const cached = syncSalesCache.get(cacheKey);
  if (!force && cached) {
    if (cached.result && cached.expires > Date.now()) return cached.result;
    if (cached.promise) return cached.promise;
  }

  const runPromise = (async () => {
    const [allRouters, resellers, sales, profiles, assigned, appMarks] = await Promise.all([
      getAll('routers'),
      getAll('resellers'),
      getAll('sales'),
      getAll('profiles'),
      getAll('assigned'),
      getAll('app_marks'),
    ]);
    const selected = allRouters.filter((router) => !routerId || Number(router.id) === Number(routerId));
    if (!selected.length) {
      return { created: 0, removed: 0, read: 0, unmatched: 0, warning: 'Aucun routeur enregistré.' };
    }
    await syncSideFixesOnce();
    const owners = scriptOwnersBetween(windowFrom, windowTo);
    const bounds = scriptNameBounds(windowFrom, windowTo);
    const scriptKeys = new Set(sales.map((sale) => sale.script_key).filter(Boolean));
    const saleByScript = new Map();
    sales.forEach((sale) => {
      if (!sale || !sale.script_key) return;
      saleByScript.set(`${Number(sale.router_id)}:${sale.script_key}`, sale);
    });
    const marksByCode = new Map();
    appMarks.forEach((mark) => {
      if (!mark || mark.router_id == null || !mark.code) return;
      marksByCode.set(`${Number(mark.router_id)}:${String(mark.code).trim().toLowerCase()}`, mark);
    });
    let created = 0;
    let removed = 0;
    let read = 0;
    let unmatched = 0;
    const warnings = [];
    let readOk = 0;
    const missingNames = new Set();

    for (const baseRouter of selected) {
      let router = baseRouter;
      if (resellerId) {
        const reseller = await getOne('resellers', resellerId);
        if (!reseller || Number(reseller.router_id) !== Number(baseRouter.id)) continue;
        router = routerForReseller(baseRouter, reseller) || baseRouter;
      }
      let entries = [];
      let readComplete = false;
      try {
        const listed = await listSaleScripts(router, { owners, bounds, force: true });
        readComplete = listed.complete !== false;
        entries = listed.filter((entry) => (
          entry.date >= String(windowFrom).slice(0, 10)
          && entry.date <= String(windowTo).slice(0, 10)
        ));
        entries.complete = readComplete;
        readOk += 1;
        read += entries.length;
      } catch (error) {
        if (error?.code === 'QUOTA') continue;
        warnings.push(`${baseRouter.name || 'Routeur'} : ${error.message || 'scripts inaccessibles'}`);
        continue;
      }
      let createdHere = 0;
      const freshSales = [];
      const dropAssigned = [];
      const toMark = [];
      for (const entry of entries) {
        const held = assigned.find((item) => (
          Number(item.router_id) === Number(baseRouter.id) && sameTicketCode(item.name, entry.code)
        ));
        const mark = marksByCode.get(`${Number(baseRouter.id)}:${String(entry.code || '').trim().toLowerCase()}`);
        const source = saleSourceFromEvidence(held, mark, entry.comment, entry.scriptComment);

        // Vente déjà importée : mettre à jour HAP → AP si remis via l’app entre-temps.
        // On garde app_marks (preuve durable) ; on retire seulement la fiche assigned consommée.
        const profile = matchProfileForScript(entry, profiles, baseRouter.id);
        const price = scriptSalePrice(entry, profile);
        if (scriptKeys.has(entry.scriptName)) {
          const prev = saleByScript.get(`${Number(baseRouter.id)}:${entry.scriptName}`);
          if (prev && (Number(prev.price) !== price || prev.sale_date !== entry.date)) {
            prev.price = price;
            prev.sale_date = entry.date;
            prev.profile_id = profile ? profile.id : (prev.profile_id || 0);
            prev.profile_name = profile ? profile.name : (prev.profile_name || entry.uptimeHint || '');
            freshSales.push(prev);
          }
          if (source === 'AP') {
            toMark.push(entry);
            await upgradeSalesSourceToApp(baseRouter.id, entry.code);
            if (held) {
              await deleteOne('assigned', held.id);
              const idx = assigned.indexOf(held);
              if (idx >= 0) assigned.splice(idx, 1);
            }
          }
          continue;
        }

        const owner = matchResellerForScript(entry, resellers, baseRouter.id);
        const label = entry.resellerLabel || resellerNameFromComment(entry.comment);
        if (resellerId) {
          if (!owner || Number(owner.id) !== Number(resellerId)) {
            if (!owner && label) missingNames.add(label);
            unmatched += 1;
            continue;
          }
        } else if (!owner) {
          unmatched += 1;
          if (label) missingNames.add(label);
        }
        const connectedAt = scriptConnectedAt(entry);
        freshSales.push({
          reseller_id: owner ? owner.id : 0,
          reseller_name: owner ? owner.hmp_name : label,
          router_id: baseRouter.id,
          profile_id: profile ? profile.id : 0,
          profile_name: profile ? profile.name : (entry.uptimeHint || ''),
          code: entry.code,
          password: held && held.password && held.password !== held.name ? held.password : '',
          price,
          validity: entry.validity || (profile ? profile.validity : ''),
          limit_uptime: profile ? (profile.limit_uptime || '') : (entry.uptimeHint || ''),
          comment: entry.comment,
          source,
          sale_date: entry.date,
          created_at: connectedAt.toISOString(),
          script_key: entry.scriptName,
          connected_at: `${entry.date} ${entry.time || ''}`.trim(),
        });
        if (source === 'AP') toMark.push(entry);
        scriptKeys.add(entry.scriptName);
        if (held) {
          dropAssigned.push(held.id);
          const idx = assigned.indexOf(held);
          if (idx >= 0) assigned.splice(idx, 1);
        }
        created += 1;
        createdHere += 1;
      }
      await markSaleScriptsAsApp(router, toMark);
      await writeSalesBatch(freshSales, dropAssigned);
      // Lecture incomplète : on ajoute ce qu'on a vu, on ne retire rien.
      const removedHere = readComplete
        ? await reconcileMissingScriptSales(
          baseRouter.id,
          entries,
          String(windowFrom).slice(0, 10),
          String(windowTo).slice(0, 10),
          sales,
        )
        : 0;
      removed += removedHere;
      let deduped = 0;
      if (createdHere || !salesDedupedRouters.has(baseRouter.id)) {
        salesDedupedRouters.add(baseRouter.id);
        deduped = await dedupeSalesForRouter(baseRouter.id);
      }
      removed += deduped;
      if (createdHere || removedHere || deduped) invalidateScriptListCache(baseRouter.id);
    }
    if ((created || removed) && typeof scheduleDriveBackup === 'function') scheduleDriveBackup();
    // Seulement les vraies erreurs réseau — pas de messages « Import OK » / listes de noms.
    let warning = warnings.join(' · ');
    if (!readOk && selected.length) {
      warning = warning || 'Impossible de lire les scripts MikroTik. Vérifiez que le routeur est joignable depuis cet appareil.';
    }
    return { created, removed, read, unmatched, warning };
  })();

  syncSalesCache.set(cacheKey, { promise: runPromise, expires: 0 });
  try {
    const result = await runPromise;
    syncSalesCache.set(cacheKey, {
      result,
      expires: Date.now() + SYNC_SALES_TTL_MS,
    });
    return result;
  } catch (error) {
    const current = syncSalesCache.get(cacheKey);
    if (current && current.promise === runPromise) syncSalesCache.delete(cacheKey);
    throw error;
  }
}


function pendingRemisesFrom(assigned, profiles, routers, resellerId) {
  return assigned
    .filter((item) => Number(item.reseller_id) === Number(resellerId) && item.handed_at)
    .map((item) => {
      const profile = profiles.find((entry) => (
        Number(entry.router_id) === Number(item.router_id) && entry.name === item.profile
      ));
      const router = routers.find((entry) => Number(entry.id) === Number(item.router_id));
      return {
        code: item.name,
        profile: item.profile,
        price: profile ? profile.price : null,
        validity: profile ? profile.validity : '',
        limitUptime: profile ? (profile.limit_uptime || '') : '',
        comment: item.comment || '',
        handedAt: item.handed_at,
        when: formatDateTime(item.handed_at),
        channel: item.channel === 'AP' ? 'AP' : 'LOT',
        routerId: item.router_id,
        loginUrl: router ? hotspotLoginUrl(router.host, item.name, item.password) : item.name,
      };
    })
    .sort((a, b) => String(b.handedAt || '').localeCompare(String(a.handedAt || '')));
}

async function pendingRemises(resellerId) {
  const [assigned, profiles, routers] = await Promise.all([
    getAll('assigned'),
    getAll('profiles'),
    getAll('routers'),
  ]);
  return pendingRemisesFrom(assigned, profiles, routers, resellerId);
}

async function listActiveSessions(router) {
  // Plus de 10 s : sinon la première adresse n’a que 2,5 s et un routeur
  // lent est déclaré vide alors que des clients sont en ligne.
  const results = await routerRun(router, [[
    '/ip/hotspot/active/print',
    '=.proplist=user,address,mac-address,uptime,idle-time,bytes-in,bytes-out,server,login-by,comment',
  ]], 20000);
  return results[0]?.rows || [];
}

async function activeUsersView({ resellerId = 0, routerId = 0 } = {}) {
  const routers = await getAll('routers');
  const selected = routers.filter((router) => !routerId || Number(router.id) === Number(routerId));
  const [sales, assigned, resellers] = await Promise.all([
    getAll('sales'),
    getAll('assigned'),
    getAll('resellers'),
  ]);
  const salesByKey = new Map(sales.map((sale) => [`${sale.router_id}:${sale.code}`, sale]));
  const assignedByKey = new Map(assigned.map((item) => [`${item.router_id}:${item.name}`, item]));
  const lockedReseller = resellerId ? await getOne('resellers', resellerId) : null;
  const sessions = [];
  let warning = '';
  for (const base of selected) {
    let router = base;
    if (resellerId) {
      if (!lockedReseller || Number(lockedReseller.router_id) !== Number(base.id)) continue;
      router = routerForReseller(base, lockedReseller) || base;
    }
    let rows = [];
    try {
      rows = await listActiveSessions(router);
    } catch (error) {
      if (error?.code !== 'QUOTA') warning = error.message || 'Impossible de lire les sessions actives.';
      continue;
    }
    const paidCodes = new Set();
    if (lockedReseller) {
      sales.forEach((sale) => {
        if (Number(sale.router_id) !== Number(base.id) || !sale.script_key) return;
        if (!saleOwnedByReseller(sale, lockedReseller, resellers, base.id)) return;
        paidCodes.add(sale.code);
      });
      assigned.forEach((item) => {
        if (Number(item.router_id) !== Number(base.id)) return;
        if (Number(item.reseller_id) !== Number(lockedReseller.id)) return;
        if (item.handed_at) paidCodes.add(item.name);
      });
    }
    rows.forEach((row) => {
      const code = String(row.user || '').trim();
      if (!code) return;
      const sale = salesByKey.get(`${base.id}:${code}`);
      const held = assignedByKey.get(`${base.id}:${code}`);
      if (lockedReseller) {
        if (!paidCodes.has(code)) return;
      }
      let ownerId = sale ? Number(sale.reseller_id) : (held ? Number(held.reseller_id) : 0);
      let seller = resellers.find((item) => Number(item.id) === Number(ownerId));
      if (!seller && sale) {
        seller = matchResellerForScript(
          { comment: sale.comment, resellerLabel: sale.reseller_name },
          resellers,
          base.id,
        );
        if (seller) ownerId = seller.id;
      }
      if (lockedReseller) {
        if (Number(ownerId) !== Number(lockedReseller.id)
          && !(seller && Number(seller.id) === Number(lockedReseller.id))) {
          if (!saleOwnedByReseller(sale, lockedReseller, resellers, base.id)) return;
          ownerId = lockedReseller.id;
          seller = lockedReseller;
        }
      }
      const liveComment = String(row.comment || '').trim();
      const durableComment = sale ? (sale.comment || '') : (held ? (held.comment || '') : '');
      sessions.push({
        code,
        address: row.address || '',
        mac: row['mac-address'] || '',
        uptime: row.uptime || '',
        idle: row['idle-time'] || '',
        bytesIn: Number(row['bytes-in'] || 0),
        bytesOut: Number(row['bytes-out'] || 0),
        server: row.server || '',
        loginBy: row['login-by'] || '',
        router: base.name,
        routerId: base.id,
        reseller: seller ? seller.hmp_name : (sale ? (sale.reseller_name || '') : ''),
        resellerId: ownerId || 0,
        profile: sale ? sale.profile_name : (held ? held.profile : ''),
        source: sale ? (sale.source === 'HAP' ? 'HAP' : 'AP') : (held ? 'AP' : ''),
        price: sale ? sale.price : null,
        comment: durableComment || liveComment,
        keyword: sale
          ? (resellerNameFromComment(sale.comment) || sale.reseller_name || '')
          : (held ? resellerNameFromComment(held.comment) : ''),
      });
    });
  }
  sessions.sort((a, b) => (
    String(b.uptime || '').localeCompare(String(a.uptime || ''), 'fr')
    || a.code.localeCompare(b.code, 'fr')
  ));
  return { sessions, warning, at: new Date().toISOString() };
}

function reportWindow(query, lockedResellerId) {
  const today = localDateISO(new Date());
  const month = currentMonthKey();
  const span = monthRange(month);
  // Par défaut : aujourd’hui (Du / Au). Le sync mois reste séparé pour les cartes « Ce mois ».
  let from = query.get('from') || today;
  let to = query.get('to') || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return null;
  if (from > to) {
    const swap = from;
    from = to;
    to = swap;
  }
  return {
    today,
    monthFrom: span.start,
    monthNext: span.next,
    from,
    to,
    routerId: Number(query.get('routerId')) || 0,
    resellerId: lockedResellerId || Number(query.get('resellerId')) || 0,
  };
}

/** Mois en cours pour les cartes, et la période choisie si elle commence avant. */
function reportSyncBounds(range) {
  return {
    from: range.from < range.monthFrom ? range.from : range.monthFrom,
    to: range.to > range.today ? range.to : range.today,
  };
}

function saleDay(sale) {
  return String(sale?.sale_date || sale?.connected_at || '').slice(0, 10);
}

function dedupeSaleRows(rows) {
  const seen = new Set();
  const out = [];
  for (const sale of rows) {
    const key = saleIdentityKey(sale);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sale);
  }
  return out;
}

async function reportRows(range) {
  const sales = (await getAll('sales')).filter((sale) => sale.script_key);
  const wantedReseller = Number(range.resellerId) || 0;
  const wantedRouter = Number(range.routerId) || 0;
  const inScope = (sale) => (
    (!wantedReseller || Number(sale.reseller_id) === wantedReseller)
    && (!wantedRouter || Number(sale.router_id) === wantedRouter)
  );
  const scoped = dedupeSaleRows(sales.filter(inScope));
  const period = scoped
    .filter((sale) => {
      const day = saleDay(sale);
      return day >= range.from && day <= range.to;
    })
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return {
    todayRows: scoped.filter((sale) => saleDay(sale) === range.today),
    monthRows: scoped.filter((sale) => {
      const day = saleDay(sale);
      return day >= range.monthFrom && day < range.monthNext;
    }),
    periodRows: period.slice(0, 500),
    periodAll: period,
    periodCount: period.length,
    periodAmount: sumPrices(period),
  };
}

async function purgeNonScriptSales() {
  if (salesPurgeClean) return 0;
  const sales = await getAll('sales');
  let removed = 0;
  for (const sale of sales) {
    if (sale.script_key) continue;
    await deleteOne('sales', sale.id);
    removed += 1;
  }
  salesPurgeClean = true;
  return removed;
}

// Ventes locales de la période dont le script n'est plus sur le routeur.
function salesMissingFromRouter(sales, entries, routerId, windowFrom, windowTo) {
  const liveKeys = new Set((entries || []).map((entry) => entry.scriptName).filter(Boolean));
  return (sales || []).filter((sale) => {
    if (Number(sale.router_id) !== Number(routerId)) return false;
    if (!sale.script_key) return false;
    const day = String(sale.sale_date || '').slice(0, 10);
    if (day && (day < windowFrom || day > windowTo)) return false;
    return !liveKeys.has(sale.script_key);
  });
}

// Après une lecture complète seulement : le rapport reprend exactement
// les scripts encore présents sur le MikroTik.
async function reconcileMissingScriptSales(routerId, entries, windowFrom, windowTo, salesRows = null) {
  const sales = salesRows || await getAll('sales');
  const drop = salesMissingFromRouter(sales, entries, routerId, windowFrom, windowTo);
  for (const sale of drop) {
    await deleteOne('sales', sale.id);
    if (salesRows) {
      const index = salesRows.indexOf(sale);
      if (index >= 0) salesRows.splice(index, 1);
    }
  }
  return drop.length;
}

function sumPrices(rows) {
  return rows.reduce((total, sale) => total + (sale.price || 0), 0);
}

async function usageMap(rows) {
  const statuses = {};
  let warning = '';
  const groups = new Map();
  rows.forEach((sale) => {
    if (sale.script_key || sale.connected_at) {
      statuses[sale.id] = 'connecte';
      return;
    }
    if (!groups.has(sale.router_id)) groups.set(sale.router_id, []);
    groups.get(sale.router_id).push(sale);
  });
  const session = readSession();
  let sessionReseller = null;
  if (session && session.type === 'reseller' && !canUseRemoteHost()) {
    sessionReseller = await getOne('resellers', session.id);
  }
  for (const [routerId, group] of groups) {
    const router = await getOne('routers', routerId);
    if (!router) {
      group.forEach((sale) => { statuses[sale.id] = 'absent'; });
      continue;
    }
    const reach = routerForReseller(router, sessionReseller);
    try {
      const found = await readTicketUsage(reach, group.map((sale) => sale.code));
      group.forEach((sale) => {
        if (!found.has(sale.code) || found.get(sale.code) === null) statuses[sale.id] = 'absent';
        else statuses[sale.id] = found.get(sale.code) ? 'connecte' : 'attente';
      });
    } catch (error) {
      warning = error.message;
      group.forEach((sale) => { statuses[sale.id] = 'inconnu'; });
    }
  }
  return { statuses, warning };
}

async function setHotspotUserComment(router, name, comment) {
  const results = await routerRun(router, [[
    '/ip/hotspot/user/print',
    `?name=${name}`,
    '=.proplist=.id,comment',
  ]], 8000);
  const row = results[0]?.rows?.[0];
  const id = row?.['.id'];
  if (!id) return false;
  if (String(row.comment || '') === String(comment || '')) return true;
  await routerRun(router, [[
    '/ip/hotspot/user/set',
    `=.id=${id}`,
    `=comment=${comment}`,
  ]], 10000);
  return true;
}

async function removeHotspotUser(router, name) {
  const results = await routerRun(router, [[
    '/ip/hotspot/user/print',
    `?name=${name}`,
    '=.proplist=.id',
  ]]);
  const id = results[0]?.rows?.[0]?.['.id'];
  if (!id) return;
  await routerRun(router, [['/ip/hotspot/user/remove', `=.id=${id}`]]);
}

async function takeStock(resellerId, profileId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('stock', 'readwrite');
    const request = tx.objectStore('stock').get(`${resellerId}:${profileId}`);
    let taken = false;
    request.onsuccess = () => {
      const stock = request.result;
      if (!stock || stock.remaining < 1) return;
      stock.remaining -= 1;
      tx.objectStore('stock').put(stock);
      taken = true;
    };
    tx.oncomplete = () => resolve(taken);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Stock non mis à jour.'));
  });
}

async function restoreStock(resellerId, profileId) {
  const key = `${resellerId}:${profileId}`;
  const stock = await getOne('stock', key);
  if (!stock) return;
  stock.remaining += 1;
  await putOne('stock', stock);
}

async function passwordAlreadyUsed(password, exceptResellerId) {
  for (const admin of await getAll('admins')) {
    if (await verifyPassword(password, admin.password_hash)) return true;
  }
  for (const reseller of await getAll('resellers')) {
    if (exceptResellerId && reseller.id === exceptResellerId) continue;
    if (await verifyPassword(password, reseller.password_hash)) return true;
  }
  return false;
}

async function handle(method, url, body) {
  const parsed = new URL(url, 'http://app.local');
  const path = parsed.pathname;
  const query = parsed.searchParams;

  // Avant la licence et avant l'écran revendeur : une mise à jour qui a vidé
  // le WebView retrouve le compte et le mot de passe MikroTik.
  await ensureDeviceVault();

  if (method === 'GET' && path === '/api/status') {
    const vault = await ensureDeviceVault();
    const [admins, resellers] = await Promise.all([getAll('admins'), getAll('resellers')]);
    return ok({
      needsSetup: admins.length === 0 && resellers.length === 0,
      timeZone,
      restored: Boolean(vault.restored),
    });
  }

  if (method === 'GET' && path === '/api/settings/license') {
    const row = await getOne('settings', 'workspace-license');
    return ok(row || null);
  }

  if (method === 'PUT' && path === '/api/settings/license') {
    const row = {
      id: 'workspace-license',
      code: String(body.code || '').trim(),
      clientName: String(body.clientName || '').trim(),
      plan: String(body.plan || '').trim(),
      status: String(body.status || '').trim(),
      endsAt: String(body.endsAt || '').trim(),
      workspaceId: String(body.workspaceId || '').trim(),
      checkedAt: Date.now(),
    };
    if (!row.code) return fail(400, 'Code licence manquant.');
    await putOne('settings', row);
    return ok(row);
  }

  if (method === 'POST' && path === '/api/invite/accept') {
    try {
      const result = await importResellerInvite(body.token || body.code || '');
      return ok(result);
    } catch (error) {
      const msg = String((error && error.message) || '');
      if (/failed to fetch|networkerror|load failed/i.test(msg)) {
        return fail(400, 'Invitation illisible. Collez uniquement le code OPUS1… du 2ᵉ message.');
      }
      return fail(400, msg || 'Invitation refusée.');
    }
  }

  if (method === 'POST' && path === '/api/enter') {
    if (tooManyAttempts('enter')) return fail(429, 'Trop de tentatives. Réessayez dans une minute.');
    const password = String(body.password || '');
    const admins = await getAll('admins');
    const resellers = await getAll('resellers');
    if (admins.length === 0 && resellers.length === 0) {
      const created = await createFirstAdmin(password, body.confirm);
      if (created.error) {
        markAttempt('enter', false);
        return fail(400, created.error);
      }
      markAttempt('enter', true);
      return ok({ role: 'admin' });
    }
    for (const candidate of admins) {
      if (await verifyPassword(password, candidate.password_hash)) {
        markAttempt('enter', true);
        writeSession({ type: 'admin', id: candidate.id });
        return ok({ role: 'admin' });
      }
    }
    for (const candidate of resellers) {
      if (await verifyPassword(password, candidate.password_hash)) {
        if (candidate.active !== 1) {
          markAttempt('enter', false);
          return fail(403, 'Ce compte est désactivé.');
        }
        markAttempt('enter', true);
        writeSession({ type: 'reseller', id: candidate.id });
        return ok({ role: 'reseller' });
      }
    }
    markAttempt('enter', false);
    return fail(401, 'Mot de passe incorrect.');
  }

  if (method === 'POST' && path === '/api/setup') {
    const admins = await getAll('admins');
    const resellers = await getAll('resellers');
    if (admins.length || resellers.length) return fail(403, 'Le compte administrateur existe déjà.');
    const created = await createFirstAdmin(body.password, body.confirm);
    if (created.error) return fail(400, created.error);
    return ok({ ok: true, role: 'admin' });
  }

  if (method === 'POST' && path === '/api/admin/login') {
    if (tooManyAttempts('admin')) return fail(429, 'Trop de tentatives. Réessayez dans une minute.');
    const password = String(body.password || '');
    const admins = await getAll('admins');
    let admin = null;
    for (const candidate of admins) {
      if (await verifyPassword(password, candidate.password_hash)) {
        admin = candidate;
        break;
      }
    }
    markAttempt('admin', Boolean(admin));
    if (!admin) return fail(401, 'Mot de passe incorrect.');
    writeSession({ type: 'admin', id: admin.id });
    return ok({ ok: true });
  }

  if (method === 'POST' && path === '/api/vendeur/login') {
    if (tooManyAttempts('reseller')) return fail(429, 'Trop de tentatives. Réessayez dans une minute.');
    const password = String(body.password || '');
    const resellers = await getAll('resellers');
    let reseller = null;
    for (const candidate of resellers) {
      if (await verifyPassword(password, candidate.password_hash)) {
        reseller = candidate;
        break;
      }
    }
    markAttempt('reseller', Boolean(reseller && reseller.active === 1));
    if (!reseller) return fail(401, 'Mot de passe incorrect.');
    if (reseller.active !== 1) return fail(403, 'Ce compte est désactivé.');
    writeSession({ type: 'reseller', id: reseller.id });
    return ok({ ok: true });
  }

  if (method === 'POST' && path === '/api/logout') {
    writeSession(null);
    return ok({ ok: true });
  }

  if (method === 'POST' && path === '/api/admin/password/reset') {
    if (tooManyAttempts('admin-reset')) {
      return fail(429, 'Trop de tentatives. Réessayez dans une minute.');
    }
    const admins = await getAll('admins');
    if (!admins.length) {
      markAttempt('admin-reset', false);
      return fail(400, 'Aucun compte admin sur cet appareil.');
    }
    const next = String(body.password || body.newPassword || '');
    const confirm = String(body.confirm || body.confirmPassword || '');
    const passwordError = validatePassword(next, 8);
    if (passwordError) {
      markAttempt('admin-reset', false);
      return fail(400, passwordError);
    }
    if (next !== confirm) {
      markAttempt('admin-reset', false);
      return fail(400, 'Les deux mots de passe ne correspondent pas.');
    }
    if (await passwordAlreadyUsed(next)) {
      markAttempt('admin-reset', false);
      return fail(400, 'Ce mot de passe est déjà utilisé par un revendeur.');
    }
    if (typeof consumeAuthorizedPasswordReset !== 'function') {
      markAttempt('admin-reset', false);
      return fail(400, 'Réinitialisation indisponible. Contactez HORIZON TEAM.');
    }
    let allowed;
    try {
      allowed = await consumeAuthorizedPasswordReset({
        clientName: String(body.clientName || '').trim(),
        phone: String(body.phone || '').trim(),
      });
    } catch (error) {
      markAttempt('admin-reset', false);
      return fail(403, error.message || 'Réinitialisation non autorisée.');
    }
    const hash = await hashPassword(next);
    for (const row of admins) {
      row.password_hash = hash;
      await putOne('admins', row);
    }
    if (typeof markPasswordResetUsed === 'function' && allowed?.code) {
      await markPasswordResetUsed(allowed.code, allowed.until);
    }
    markAttempt('admin-reset', true);
    writeSession(null);
    return ok({ ok: true, reset: true });
  }

  const admin = requireSession('admin');
  const resellerSession = requireSession('reseller');

  if (path.startsWith('/api/admin') && !admin) return fail(401, 'Connexion requise.');
  if (path.startsWith('/api/vendeur') && !resellerSession) return fail(401, 'Connexion requise.');
  if (resellerSession && path.startsWith('/api/vendeur') && path !== '/api/vendeur/me') {
    const parkedReseller = typeof resellerDroppedByPlan === 'function' && resellerDroppedByPlan(resellerSession.id);
    const parkedRouter = typeof routerParkedByPlan === 'function'
      && routerParkedByPlan((await getOne('resellers', resellerSession.id))?.router_id);
    if (parkedReseller || parkedRouter) {
      return fail(403, 'Ce compte est hors offre. La communication est coupée.');
    }
  }

  const resellerDelete = method === 'DELETE' && /^\/api\/admin\/resellers\/\d+$/.test(path);
  if (admin && path.startsWith('/api/admin') && method !== 'GET' && path !== '/api/admin/quota-trim' && path !== '/api/admin/password' && !resellerDelete) {
    if (await workspaceOverPlan()) {
      return fail(403, 'Choisissez les routeurs et les revendeurs à garder pour votre offre.');
    }
  }

  if (licenseOpsFrozen() && method !== 'GET') {
    const allowedWhenFrozen = new Set(['/api/logout', '/api/settings/license', '/api/admin/password']);
    if (!allowedWhenFrozen.has(path) && (path.startsWith('/api/admin') || path.startsWith('/api/vendeur'))) {
      return licenseFrozenFail();
    }
  }

  if (method === 'GET' && path === '/api/admin/me') {
    const row = await getOne('admins', admin.id);
    return ok({ username: row ? row.username : '', timeZone });
  }

  if (method === 'POST' && path === '/api/admin/password') {
    const current = String(body.currentPassword || body.current || '');
    const next = String(body.password || body.newPassword || '');
    const confirm = String(body.confirm || body.confirmPassword || '');
    const row = await getOne('admins', admin.id);
    if (!row) return fail(404, 'Compte introuvable.');
    if (!(await verifyPassword(current, row.password_hash))) {
      return fail(401, 'Mot de passe actuel incorrect.');
    }
    const passwordError = validatePassword(next, 8);
    if (passwordError) return fail(400, passwordError);
    if (next !== confirm) return fail(400, 'Les deux nouveaux mots de passe ne correspondent pas.');
    if (await verifyPassword(next, row.password_hash)) {
      return fail(400, 'Choisissez un mot de passe différent de l’actuel.');
    }
    if (await passwordAlreadyUsed(next)) {
      return fail(400, 'Ce mot de passe est déjà utilisé par un revendeur.');
    }
    row.password_hash = await hashPassword(next);
    await putOne('admins', row);
    return ok({ ok: true });
  }

  if (method === 'GET' && path === '/api/admin/backup') {
    return ok(await exportSnapshot());
  }

  if (method === 'POST' && path === '/api/admin/restore') {
    try {
      await importSnapshot(body);
      return ok({ ok: true });
    } catch (error) {
      return fail(400, error.message || 'Cette copie est inutilisable.');
    }
  }

  if (method === 'GET' && path === '/api/admin/routers') {
    const routers = await getAll('routers');
    routers.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    return ok({ routers: routers.map(publicRouter) });
  }

  if (method === 'POST' && path === '/api/admin/routers') {
    const name = String(body.name || '').trim();
    const host = cleanHost(body.host);
    const adminHost = cleanHost(body.admin_host || body.adminHost || '');
    const portNumber = Number(body.port || 8728);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!name || name.length > 64) return fail(400, 'Indiquez le nom du routeur.');
    if (!host || host.length > 253) return fail(400, 'Indiquez l\'adresse Wi-Fi du point de vente.');
    if (adminHost && adminHost.length > 253) return fail(400, 'Adresse distante trop longue.');
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      return fail(400, 'Le port API doit être entre 1 et 65535.');
    }
    if (!username || !password) return fail(400, 'Indiquez l\'utilisateur API et son mot de passe.');
    if (typeof licenseRights === 'function') {
      const rights = licenseRights();
      const existing = await getAll('routers');
      if (existing.length >= rights.maxRouters) {
        return fail(400, `Votre offre autorise ${rights.maxRouters} routeur(s). Passez à une offre supérieure.`);
      }
    }
    const id = await putOne('routers', {
      name,
      host,
      admin_host: adminHost,
      port: portNumber,
      username,
      password,
      created_at: new Date().toISOString(),
    });
    return ok({ router: publicRouter(await getOne('routers', id)) });
  }

  const routerMatch = path.match(/^\/api\/admin\/routers\/(\d+)$/);
  if (routerMatch && method === 'PATCH') {
    const current = await getOne('routers', Number(routerMatch[1]));
    if (!current) return fail(404, 'Routeur introuvable.');
    const name = String(body.name || '').trim();
    const host = cleanHost(body.host);
    const adminHost = cleanHost(body.admin_host || body.adminHost || '');
    const portNumber = Number(body.port || 8728);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!name || !host || !username) return fail(400, 'Nom, adresse Wi-Fi et utilisateur API sont requis.');
    if (adminHost && adminHost.length > 253) return fail(400, 'Adresse distante trop longue.');
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      return fail(400, 'Le port API doit être entre 1 et 65535.');
    }
    current.name = name;
    current.host = host;
    current.admin_host = adminHost;
    current.port = portNumber;
    current.username = username;
    if (password) current.password = password;
    await putOne('routers', current);
    return ok({ router: publicRouter(current) });
  }

  if (method === 'POST' && path === '/api/admin/quota-trim') {
    if (typeof licenseRights !== 'function' || typeof currentLicensePlan !== 'function') {
      return fail(400, 'Ajustement indisponible.');
    }
    const plan = currentLicensePlan();
    if (!plan || plan === 'essai' || plan === 'fondateur') return fail(400, 'Aucun ajustement à faire sur cette offre.');
    if (!(await workspaceOverPlan())) return fail(400, 'Aucun ajustement à faire.');
    const rights = licenseRights();
    const keepRouters = [...new Set((body.routerIds || []).map((id) => Number(id)))].filter((id) => Number.isInteger(id) && id > 0);
    const keepResellers = [...new Set((body.resellerIds || []).map((id) => Number(id)))].filter((id) => Number.isInteger(id) && id > 0);
    const routers = await getAll('routers');
    const resellers = await getAll('resellers');
    const routerIds = new Set(routers.map((router) => Number(router.id)));
    const resellerById = new Map(resellers.map((reseller) => [Number(reseller.id), reseller]));
    if (keepRouters.some((id) => !routerIds.has(id))) return fail(400, 'Routeur inconnu.');
    if (keepResellers.some((id) => !resellerById.has(id))) return fail(400, 'Revendeur inconnu.');
    if (keepRouters.length > rights.maxRouters) {
      return fail(400, `Votre offre autorise ${rights.maxRouters} routeur(s).`);
    }
    if (keepResellers.length > rights.maxResellers) {
      return fail(400, `Votre offre autorise ${rights.maxResellers} revendeur(s).`);
    }
    const perRouter = new Map();
    for (const id of keepResellers) {
      const reseller = resellerById.get(id);
      if (!keepRouters.includes(Number(reseller.router_id))) {
        return fail(400, 'Un revendeur gardé doit rester sur un routeur gardé.');
      }
      const count = (perRouter.get(Number(reseller.router_id)) || 0) + 1;
      perRouter.set(Number(reseller.router_id), count);
      if (count > rights.maxResellersPerRouter) {
        return fail(400, `Votre offre autorise ${rights.maxResellersPerRouter} revendeur(s) sur ce routeur.`);
      }
    }
    return ok({ ok: true, keptRouters: keepRouters, keptResellers: keepResellers });
  }

  if (routerMatch && method === 'DELETE') {
    const id = Number(routerMatch[1]);
    const used = (await getAll('resellers')).some((reseller) => reseller.router_id === id);
    if (used) return fail(400, 'Ce routeur a encore des revendeurs. Désactivez-les d\'abord.');
    const profiles = (await getAll('profiles')).filter((profile) => profile.router_id === id);
    const profileIds = new Set(profiles.map((profile) => profile.id));
    for (const stock of await getAll('stock')) {
      const profileId = Number(String(stock.id).split(':')[1]);
      if (profileIds.has(profileId)) await deleteOne('stock', stock.id);
    }
    for (const profile of profiles) await deleteOne('profiles', profile.id);
    await deleteOne('routers', id);
    return ok({ ok: true });
  }

  const routerAction = path.match(/^\/api\/admin\/routers\/(\d+)\/(test|sync|securiser)$/);
  if (routerAction && method === 'POST') {
    const row = await getOne('routers', Number(routerAction[1]));
    if (!row) return fail(404, 'Routeur introuvable.');
    try {
      if (routerAction[2] === 'test') {
        const result = await testRouter(row);
        return ok({ ok: true, identity: result.identity });
      }
      if (routerAction[2] === 'securiser') {
        return ok(await secureRouter(row, {
          username: body.ownerUsername,
          password: body.ownerPassword,
        }));
      }
      const remote = await fetchProfiles(row);
      const syncedAt = new Date().toISOString();
      const existing = (await getAll('profiles')).filter((profile) => profile.router_id === row.id);
      const names = new Set();
      for (const profile of remote) {
        const parsedProfile = parseProfileScript(profile.onLogin);
        const current = existing.find((item) => item.name === profile.name);
        const record = {
          router_id: row.id,
          name: profile.name,
          price: parsedProfile.price,
          validity: parsedProfile.validity,
          uptime_hint: parsedProfile.uptimeHint,
          limit_uptime: current ? current.limit_uptime : null,
          rate_limit: profile.rateLimit,
          on_login: profile.onLogin,
          active: 1,
          sellable: current && current.sellable === 0 ? 0 : 1,
          synced_at: syncedAt,
        };
        if (current) record.id = current.id;
        await putOne('profiles', record);
        names.add(profile.name);
      }
      for (const profile of existing) {
        if (!names.has(profile.name)) {
          profile.active = 0;
          await putOne('profiles', profile);
        }
      }
      return ok({ count: names.size, profiles: await profilesForRouter(row.id) });
    } catch (error) {
      return fail(502, error.message || 'Connexion impossible.');
    }
  }

  if (method === 'GET' && path === '/api/admin/profiles') {
    const routerId = Number(query.get('routerId'));
    if (!routerId) return ok({ profiles: [] });
    return ok({ profiles: await profilesForRouter(routerId) });
  }

  const profileMatch = path.match(/^\/api\/admin\/profiles\/(\d+)$/);
  if (profileMatch && method === 'PATCH') {
    const profile = await getOne('profiles', Number(profileMatch[1]));
    if (!profile) return fail(404, 'Forfait introuvable.');
    if (Object.prototype.hasOwnProperty.call(body, 'sellable')) {
      profile.sellable = body.sellable === false || body.sellable === 0 || body.sellable === '0' ? 0 : 1;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'limitUptime')) {
      const limitUptime = String(body.limitUptime || '').trim().toLowerCase();
      if (!isLimitUptime(limitUptime)) return fail(400, 'Durée invalide. Exemple : 3h, 30m, 1d.');
      profile.limit_uptime = limitUptime;
    }
    await putOne('profiles', profile);
    return ok({ profile: publicProfile(profile) });
  }

  if (method === 'GET' && path === '/api/admin/resellers') {
    const month = monthRange(query.get('month')) ? query.get('month') : currentMonthKey();
    const light = query.get('light') === '1';
    await purgeNonScriptSales();
    if (!light) await rematchAllScriptSalesOnce();
    const [routers, resellers, sales, profiles, stocks, assigned] = await Promise.all([
      getAll('routers'),
      getAll('resellers'),
      getAll('sales'),
      getAll('profiles'),
      getAll('stock'),
      getAll('assigned'),
    ]);
    resellers.sort((a, b) => a.hmp_name.localeCompare(b.hmp_name, 'fr'));
    const bundle = {
      routers,
      sales,
      profiles,
      stocks,
      assigned,
      used: await usedCodesForMonth(month),
    };
    const views = [];
    for (const reseller of resellers) views.push(await resellerView(reseller, month, bundle));
    scheduleAssignmentPublish(resellers);
    return ok({ month, resellers: views });
  }

  const inviteMatch = path.match(/^\/api\/admin\/resellers\/(\d+)\/invite$/);
  if (inviteMatch && method === 'POST') {
    try {
      const owner = body.ownerUsername && body.ownerPassword
        ? { username: String(body.ownerUsername), password: String(body.ownerPassword) }
        : null;
      return ok(await buildResellerInvite(Number(inviteMatch[1]), owner));
    } catch (error) {
      return fail(400, error.message || 'Invitation impossible.');
    }
  }

  if (method === 'POST' && path === '/api/admin/resellers') {
    const password = String(body.password || '');
    const hmpName = normalizeResellerName(body.hmpName);
    const routerId = Number(body.routerId);
    const host = cleanHost(body.host);
    const passwordError = validatePassword(password, 4);
    if (passwordError) return fail(400, passwordError);
    const nameError = validateResellerName(hmpName);
    if (nameError) return fail(400, nameError);
    const router = await getOne('routers', routerId);
    if (!router) return fail(400, 'Choisissez le routeur.');
    if (host && host.length > 253) return fail(400, 'Adresse du revendeur trop longue.');
    if (await passwordAlreadyUsed(password)) return fail(400, 'Ce mot de passe est déjà utilisé.');
    if (typeof licenseRights === 'function') {
      const rights = licenseRights();
      const all = await getAll('resellers');
      if (all.length >= rights.maxResellers) {
        return fail(400, `Votre offre autorise ${rights.maxResellers} revendeur(s).`);
      }
      const onRouter = all.filter((item) => Number(item.router_id) === routerId).length;
      if (onRouter >= rights.maxResellersPerRouter) {
        return fail(400, `Votre offre autorise ${rights.maxResellersPerRouter} revendeur(s) sur ce routeur.`);
      }
    }
    const ratePercent = parseRatePercent(body.ratePercent);
    if (body.ratePercent !== '' && body.ratePercent != null && ratePercent == null) {
      return fail(400, 'Le taux doit être un pourcentage entre 0 et 100.');
    }
    const month = currentMonthKey();
    const hmpCode = generateResellerCode(await usedCodesForMonth(month));
    const id = await putOne('resellers', {
      username: `${hmpName.toLowerCase().replace(/\s+/g, '')}-${Date.now().toString(36)}`,
      password_hash: await hashPassword(password),
      hmp_code: hmpCode,
      hmp_codes: { [month]: { '*': hmpCode } },
      hmp_name: hmpName,
      sale_keywords: parseSaleKeywords(body.saleKeywords),
      rate_percent: ratePercent,
      router_id: routerId,
      host: host || router.host || '',
      active: 1,
      created_at: new Date().toISOString(),
    });
    return ok({ reseller: await resellerView(await getOne('resellers', id), currentMonthKey()) });
  }

  const resellerMatch = path.match(/^\/api\/admin\/resellers\/(\d+)$/);
  if (resellerMatch && method === 'PATCH') {
    const current = await getOne('resellers', Number(resellerMatch[1]));
    if (!current) return fail(404, 'Revendeur introuvable.');
    const active = body.active === false || body.active === 0 ? 0 : 1;
    const password = String(body.password || '');
    let identityChanged = false;
    if (Object.prototype.hasOwnProperty.call(body, 'hmpName')) {
      const hmpName = normalizeResellerName(body.hmpName);
      const nameError = validateResellerName(hmpName);
      if (nameError) return fail(400, nameError);
      if (commentKey(current.hmp_name) !== commentKey(hmpName)) identityChanged = true;
      current.hmp_name = hmpName;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'saleKeywords')) {
      const nextKeywords = parseSaleKeywords(body.saleKeywords);
      const prev = JSON.stringify(Array.isArray(current.sale_keywords) ? current.sale_keywords : []);
      const next = JSON.stringify(nextKeywords);
      if (prev !== next) identityChanged = true;
      current.sale_keywords = nextKeywords;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'ratePercent')) {
      const ratePercent = parseRatePercent(body.ratePercent);
      if (body.ratePercent !== '' && body.ratePercent != null && ratePercent == null) {
        return fail(400, 'Le taux doit être un pourcentage entre 0 et 100.');
      }
      current.rate_percent = ratePercent;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'routerId')) {
      const routerId = Number(body.routerId);
      if (!(await getOne('routers', routerId))) return fail(400, 'Choisissez le routeur.');
      if (Number(current.router_id) !== routerId) {
        if (typeof licenseRights === 'function') {
          const rights = licenseRights();
          const all = await getAll('resellers');
          const onRouter = all.filter((item) => (
            Number(item.router_id) === routerId && Number(item.id) !== Number(current.id)
          )).length;
          if (onRouter >= rights.maxResellersPerRouter) {
            return fail(400, `Votre offre autorise ${rights.maxResellersPerRouter} revendeur(s) sur ce routeur.`);
          }
        }
        identityChanged = true;
      }
      current.router_id = routerId;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'host') || Object.prototype.hasOwnProperty.call(body, 'reachHost')) {
      const host = cleanHost(body.host);
      if (host && host.length > 253) return fail(400, 'Adresse du revendeur trop longue.');
      current.host = host;
    }
    if (password) {
      const passwordError = validatePassword(password, 4);
      if (passwordError) return fail(400, passwordError);
      if (await passwordAlreadyUsed(password, current.id)) return fail(400, 'Ce mot de passe est déjà utilisé.');
      current.password_hash = await hashPassword(password);
    }
    current.active = active;
    await putOne('resellers', current);
    if (identityChanged) {
      scriptSalesRematchSession = false;
      await rematchAllScriptSales();
      scriptSalesRematchSession = true;
    } else await rematchOrphanScriptSales();
    if (active === 0) {
      const session = readSession();
      if (session && session.type === 'reseller' && session.id === current.id) writeSession(null);
    }
    return ok({ reseller: await resellerView(current, currentMonthKey()) });
  }

  if (resellerMatch && method === 'DELETE') {
    const id = Number(resellerMatch[1]);
    const current = await getOne('resellers', id);
    if (!current) return fail(404, 'Revendeur introuvable.');
    for (const sale of await getAll('sales')) {
      if (Number(sale.reseller_id) !== id) continue;
      let changed = false;
      if ((sale.rate_percent == null || sale.rate_percent === '') && current.rate_percent != null) {
        sale.rate_percent = current.rate_percent;
        changed = true;
      }
      if (!sale.reseller_name && current.hmp_name) {
        sale.reseller_name = current.hmp_name;
        changed = true;
      }
      if (changed) await putOne('sales', sale);
    }
    for (const stock of await getAll('stock')) {
      if (Number(stock.reseller_id) === id || String(stock.id).startsWith(`${id}:`)) {
        await deleteOne('stock', stock.id);
      }
    }
    for (const item of await getAll('assigned')) {
      if (Number(item.reseller_id) === id) await deleteOne('assigned', item.id);
    }
    try {
      const router = await getOne('routers', Number(current.router_id));
      if (router) await removeResellerRouterUser(router, current);
    } catch {
      // Compte vendeur-* orphelin possible : retirable à la main dans Winbox.
    }
    await deleteOne('resellers', id);
    const session = readSession();
    if (session && session.type === 'reseller' && Number(session.id) === id) writeSession(null);
    return ok({ ok: true });
  }

  if (method === 'GET' && path === '/api/admin/reach') {
    return ok({ mode: adminReachMode() });
  }

  if (method === 'POST' && path === '/api/admin/reach') {
    return ok({ mode: setAdminReachMode(body.mode) });
  }

  if (method === 'GET' && path === '/api/admin/lots') {
    const reseller = await getOne('resellers', Number(query.get('resellerId')));
    if (!reseller) return fail(404, 'Revendeur introuvable.');
    const rawFilter = String(query.get('commentName') || '').trim();
    const commentName = rawFilter ? normalizeCommentName(rawFilter) : '';
    if (rawFilter && !commentName) return fail(400, 'Ce filtre est trop long.');
    const router = await getOne('routers', reseller.router_id);
    if (!router) return fail(404, 'Routeur introuvable.');
    const sales = await getAll('sales');
    const assigned = await getAll('assigned');
    const book = await exactCommentOwners(router.id);
    const sold = new Set(sales
      .filter((sale) => sale.router_id === router.id)
      .map((sale) => String(sale.code || '').trim().toLowerCase()));
    const onRouter = assigned.filter((item) => Number(item.router_id) === Number(router.id));
    const taken = new Set(onRouter.map((item) => item.name));
    const ticketOwner = new Map(onRouter.map((item) => [item.name, Number(item.reseller_id)]));
    let rows = [];
    let activeNames = new Set();
    try {
      [rows, activeNames] = await Promise.all([
        listHotspotUsers(router),
        activeHotspotNames(router),
      ]);
    } catch (error) {
      return fail(502, error.message || 'Impossible de lire les tickets.');
    }
    const groups = new Map();
    rows.forEach((row) => {
      if (!row.name) return;
      const key = commentKey(row.comment);
      if (!groups.has(key)) groups.set(key, { comment: String(row.comment || '').trim(), tickets: [] });
      groups.get(key).tickets.push(row);
    });
    const lots = [];
    const me = Number(reseller.id);
    groups.forEach((group) => {
      if (!commentKey(group.comment) || !lotMatchesQuery(group.comment, commentName)) return;
      const profiles = [...new Set(group.tickets.map((row) => row.profile).filter(Boolean))];
      profiles.sort((a, b) => a.localeCompare(b, 'fr'));
      const ownerIds = new Set();
      const fromBook = book.owners.get(commentKey(group.comment));
      if (fromBook) fromBook.forEach((id) => ownerIds.add(Number(id)));
      let count = 0;
      group.tickets.forEach((row) => {
        const ownerId = ticketOwner.get(row.name);
        if (ownerId) ownerIds.add(Number(ownerId));
        if (sold.has(String(row.name).trim().toLowerCase()) || taken.has(row.name)
          || activeNames.has(row.name) || ticketConsumed(row)) return;
        count += 1;
      });
      if (!count) return;
      const otherNames = [...ownerIds]
        .filter((id) => Number(id) !== me)
        .map((id) => book.names.get(Number(id)) || 'un revendeur')
        .filter(Boolean);
      if (otherNames.length) return;
      lots.push({
        comment: group.comment,
        profiles,
        count,
      });
    });
    lots.sort((a, b) => a.comment.localeCompare(b.comment, 'fr'));
    return ok({ commentName, lots });
  }

  if (method === 'GET' && path === '/api/admin/auto-assign') {
    const config = await autoAssignConfig();
    return ok({ resellerIds: config.resellerIds, enabled: config.resellerIds.length > 0 });
  }

  if (method === 'POST' && path === '/api/admin/auto-assign') {
    const valid = new Set((await getAll('resellers')).map((item) => Number(item.id)));
    const requested = Array.isArray(body.resellerIds) ? body.resellerIds : [];
    const resellerIds = [...new Set(requested.map(Number))].filter((id) => valid.has(id));
    const config = await autoAssignConfig();
    await saveAutoAssignConfig({ resellerIds, routers: config.routers });
    const result = await runAutoAssign().catch(() => ({ count: 0 }));
    return ok({
      resellerIds,
      enabled: resellerIds.length > 0,
      count: result.count || 0,
      status: result.status || readAutoAssignStatus(),
    });
  }

  if (method === 'POST' && path === '/api/admin/auto-assign/run') {
    const result = await runAutoAssign().catch(() => ({ count: 0, enabled: false }));
    return ok({
      enabled: Boolean(result.enabled),
      count: result.count || 0,
      status: result.status || readAutoAssignStatus(),
    });
  }

  if (method === 'POST' && path === '/api/admin/lots') {
    const reseller = await getOne('resellers', Number(body.resellerId));
    if (!reseller) return fail(404, 'Revendeur introuvable.');
    const comments = [...new Set((Array.isArray(body.comments) ? body.comments : []).map((item) => String(item || '').trim()).filter(Boolean))];
    if (!comments.length) return fail(400, 'Cochez au moins un commentaire.');
    const router = await getOne('routers', reseller.router_id);
    if (!router) return fail(404, 'Routeur introuvable.');
    const wanted = new Set(comments.map((item) => commentKey(item)));
    if (!wanted.size) return fail(400, 'Cochez au moins un commentaire.');
    let rows = [];
    let activeNames = new Set();
    try {
      [rows, activeNames] = await Promise.all([
        listHotspotUsers(router),
        activeHotspotNames(router),
      ]);
    } catch (error) {
      return fail(502, error.message || 'Impossible de lire les tickets.');
    }
    const [book, sales, assignedNow] = await Promise.all([
      exactCommentOwners(router.id),
      getAll('sales'),
      getAll('assigned'),
    ]);
    const sold = new Set(sales
      .filter((sale) => sale.router_id === router.id)
      .map((sale) => String(sale.code || '').trim().toLowerCase()));
    const takenIds = new Set(assignedNow.map((item) => item.id));
    const at = new Date().toISOString();
    const fresh = [];
    for (const row of rows) {
      if (!wanted.has(commentKey(row.comment)) || sold.has(String(row.name).trim().toLowerCase())
        || activeNames.has(row.name) || ticketConsumed(row)) continue;
      if (otherOwnersOf(book, row.comment, reseller.id).length) continue;
      const id = `${router.id}:${row.name}`;
      if (takenIds.has(id)) continue;
      takenIds.add(id);
      fresh.push({
        id,
        router_id: router.id,
        reseller_id: reseller.id,
        name: row.name,
        password: row.password || row.name,
        profile: row.profile || '',
        comment: row.comment || '',
        assigned_at: at,
      });
    }
    if (!fresh.length) return fail(400, 'Aucun ticket à attribuer pour ces commentaires.');
    await putMany('assigned', fresh);
    publishAssignmentsLater(reseller.id);
    return ok({ count: fresh.length, published: true });
  }

  if (method === 'POST' && path === '/api/admin/lots/retrait') {
    const reseller = await getOne('resellers', Number(body.resellerId));
    if (!reseller) return fail(404, 'Revendeur introuvable.');
    const comments = [...new Set((Array.isArray(body.comments) ? body.comments : []).map((item) => String(item || '').trim()))];
    const wanted = new Set(comments.map((item) => commentKey(item)));
    if (!wanted.size) return fail(400, 'Cochez au moins un commentaire.');
    const rows = (await getAll('assigned')).filter((item) => (
      item.reseller_id === reseller.id && wanted.has(commentKey(item.comment))
    ));
    if (!rows.length) return fail(400, 'Ces commentaires ne sont plus attribués.');
    await deleteMany('assigned', rows.map((row) => row.id));
    publishAssignmentsLater(reseller.id);
    return ok({ count: rows.length, published: true });
  }

  if (method === 'POST' && path === '/api/admin/stock') {
    const resellerId = Number(body.resellerId);
    const profileId = Number(body.profileId);
    const quantity = Number(body.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) {
      return fail(400, 'Indiquez un nombre de tickets entre 1 et 10000.');
    }
    const reseller = await getOne('resellers', resellerId);
    const profile = await getOne('profiles', profileId);
    if (!reseller || !profile || profile.router_id !== reseller.router_id) {
      return fail(400, 'Ce forfait n\'appartient pas au routeur du revendeur.');
    }
    const key = `${resellerId}:${profileId}`;
    const stock = (await getOne('stock', key)) || { id: key, reseller_id: resellerId, profile_id: profileId, remaining: 0 };
    stock.remaining += quantity;
    await putOne('stock', stock);
    return ok({ remaining: stock.remaining });
  }

  if (method === 'GET' && path === '/api/admin/sales') {
    const range = reportWindow(query, 0);
    if (!range) return fail(400, 'La période est invalide.');
    const purged = await purgeNonScriptSales();
    const skipSync = query.get('sync') === '0';
    // Mois en cours pour les cartes, et la période demandée si elle déborde.
    const sync = skipSync
      ? { warning: '', created: 0, removed: 0, read: 0 }
      : await syncHapSales({
        resellerId: range.resellerId,
        routerId: range.routerId,
        ...reportSyncBounds(range),
        force: query.get('force') === '1',
      });
    const rows = await reportRows(range);
    const resellers = await getAll('resellers');
    const routers = await getAll('routers');
    let pendingItems = [];
    if (range.resellerId) {
      pendingItems = await pendingRemises(range.resellerId);
    } else {
      const allAssigned = await getAll('assigned');
      const allProfiles = await getAll('profiles');
      for (const reseller of resellers) {
        pendingItems = pendingItems.concat(
          pendingRemisesFrom(allAssigned, allProfiles, routers, reseller.id),
        );
      }
    }
    if (range.routerId) {
      pendingItems = pendingItems.filter((item) => Number(item.routerId) === Number(range.routerId));
    }
    const settlement = settlementFromSales(rows.periodAll, resellers, routers);
    return ok({
      todayDate: range.today,
      monthFrom: range.monthFrom,
      today: { count: rows.todayRows.length, amount: sumPrices(rows.todayRows) },
      month: { count: rows.monthRows.length, amount: sumPrices(rows.monthRows) },
      period: { from: range.from, to: range.to, count: rows.periodCount, amount: rows.periodAmount },
      settlement: {
        rate: settlement.rate,
        resellerShare: settlement.resellerShare,
        networkShare: settlement.networkShare,
        missingRate: settlement.missingRate,
        networkName: settlement.networkName,
        resellerName: settlement.resellerName,
      },
      sales: rows.periodRows.map((sale) => saleRecord(sale, resellers, routers)),
      pending: {
        count: pendingItems.length,
        amount: pendingItems.reduce((sum, item) => sum + (Number(item.price) || 0), 0),
        items: pendingItems,
      },
      syncWarning: sync.warning || '',
      synced: sync.created || 0,
      syncedRemoved: sync.removed || 0,
      syncedRead: sync.read || 0,
      purged: purged || 0,
    });
  }

  if (method === 'GET' && path === '/api/admin/recettes') {
    const range = reportWindow(query, 0);
    if (!range) return fail(400, 'La période est invalide.');
    await purgeNonScriptSales();
    const skipSync = query.get('sync') === '0';
    const sync = skipSync
      ? { warning: '', created: 0, removed: 0, read: 0 }
      : await syncHapSales({
        resellerId: range.resellerId,
        routerId: range.routerId,
        ...reportSyncBounds(range),
        force: query.get('force') === '1',
      });
    const rows = await reportRows(range);
    const resellers = await getAll('resellers');
    const routers = await getAll('routers');
    const period = recettesReport(rows.periodAll, resellers, routers);
    const today = recettesReport(rows.todayRows, resellers, routers);
    const month = recettesReport(rows.monthRows, resellers, routers);
    return ok({
      todayDate: range.today,
      monthFrom: range.monthFrom,
      period: {
        from: range.from,
        to: range.to,
        count: period.count,
        total: period.total,
        resellerShare: period.resellerShare,
        networkShare: period.networkShare,
        missingRate: period.missingRate,
        missingAmount: period.missingAmount,
      },
      today: {
        count: today.count,
        total: today.total,
        resellerShare: today.resellerShare,
        networkShare: today.networkShare,
      },
      month: {
        count: month.count,
        total: month.total,
        resellerShare: month.resellerShare,
        networkShare: month.networkShare,
      },
      byReseller: period.byReseller,
      byProfile: period.byProfile,
      syncWarning: sync.warning || '',
      synced: sync.created || 0,
    });
  }

  if (method === 'GET' && path === '/api/admin/usage') {
    const range = reportWindow(query, 0);
    if (!range) return fail(400, 'La période est invalide.');
    const rows = await reportRows(range);
    const usage = await usageMap(rows.periodRows);
    return ok(usage);
  }

  if (method === 'GET' && path === '/api/admin/actifs') {
    const routerId = Number(query.get('routerId')) || 0;
    try {
      return ok(await activeUsersView({ routerId }));
    } catch (error) {
      return fail(502, error.message || 'Impossible de lire les sessions actives.');
    }
  }

  if (method === 'POST' && path === '/api/admin/verifier') {
    const code = String(body.code || '').trim();
    if (!code) return fail(400, 'Indiquez le code du ticket.');
    const routers = await getAll('routers');
    if (!routers.length) return fail(400, 'Aucun routeur configuré.');
    const routerId = Number(body.routerId) || (routers.length === 1 ? Number(routers[0].id) : 0);
    const router = routers.find((item) => Number(item.id) === routerId);
    if (!router) return fail(400, 'Choisissez le routeur à vérifier.');
    if (!router.host) return fail(400, 'Adresse du routeur manquante.');
    const existingSale = await findSaleForCode(routerId, code);
    if (existingSale) {
      return ok({
        status: 'sold',
        code,
        date: existingSale.sale_date || '',
        time: '',
        message: formatVenduMessage(existingSale.connected_at || existingSale.sale_date || existingSale.created_at),
      });
    }
    // Lecture ciblée du ticket — le journal n'est chargé qu'en cas de
    // consommation, pour dater la connexion.
    let userRow = null;
    try {
      const found = await routerRun(router, [[
        '/ip/hotspot/user/print',
        `?name=${code}`,
        '=.proplist=name,uptime,bytes-in,bytes-out',
      ]], 8000);
      userRow = found[0]?.rows?.[0] || null;
    } catch (error) {
      return fail(502, error.message || 'Impossible de vérifier ce ticket sur le routeur.');
    }
    if (!userRow || ticketConsumed(userRow)) {
      let scriptHit = null;
      try {
        scriptHit = await findSaleScriptForCode(router, code);
      } catch (error) {
        return fail(502, error.message || 'Impossible de vérifier ce ticket sur le routeur.');
      }
      if (scriptHit) {
        return ok({
          status: 'sold',
          code,
          date: scriptHit.date,
          time: scriptHit.time || '',
          message: formatVenduMessage(scriptHit.date, scriptHit.time),
        });
      }
      if (!userRow) return fail(404, 'Ticket introuvable sur ce routeur (pas encore remis ou autre routeur).');
      return ok({ status: 'sold', code, date: '', time: '', message: 'Ce ticket est déjà utilisé.' });
    }
    const [assignedList, resellers, profiles] = await Promise.all([
      getAll('assigned'),
      getAll('resellers'),
      getAll('profiles'),
    ]);
    const ticket = assignedList.find((item) => {
      if (item.name !== code) return false;
      const owner = resellers.find((row) => Number(row.id) === Number(item.reseller_id));
      return Number(item.router_id || (owner && owner.router_id) || 0) === routerId;
    });
    if (!ticket) return fail(404, 'Ticket introuvable sur ce routeur (pas encore remis ou autre routeur).');
    const profile = profiles.find((item) => item.router_id === routerId && item.name === ticket.profile);
    const owner = resellers.find((row) => Number(row.id) === Number(ticket.reseller_id));
    return ok({
      status: 'free',
      code,
      profile: ticket.profile || '',
      price: profile && profile.price != null ? profile.price : null,
      limitUptime: profile ? profile.limit_uptime || '' : '',
      reseller: owner ? owner.hmp_name : '',
      message: 'Ce ticket n\'a pas encore été vendu.',
    });
  }

  if (method === 'GET' && path === '/api/vendeur/me') {
    const reseller = await getOne('resellers', resellerSession.id);
    if (!reseller || reseller.active !== 1) return fail(403, 'Compte désactivé.');
    const router = await getOne('routers', reseller.router_id);
    return ok({
      id: reseller.id,
      name: reseller.hmp_name,
      routerName: router ? router.name : '',
      routerHost: resellerReachHost(router, reseller),
      ratePercent: parseRatePercent(reseller.rate_percent),
    });
  }

  if (method === 'GET' && path === '/api/vendeur/forfaits') {
    const reseller = await getOne('resellers', resellerSession.id);
    if (!reseller || reseller.active !== 1) return fail(403, 'Compte désactivé.');
    try {
      if (query.get('sync') !== '0') {
        await syncResellerAssignedFromRouter(reseller, { fresh: query.get('fresh') === '1' });
      }
    } catch {
      // Vente possible avec le stock local / lots déjà importés.
    }
    const [stocks, profiles, assigned, routers] = await Promise.all([
      getAll('stock'),
      getAll('profiles'),
      getAll('assigned'),
      getAll('routers'),
    ]);
    const forfaits = profiles
      .filter((profile) => (
        profile.router_id === reseller.router_id
        && profile.active
        && profileSellable(profile)
        && profile.price != null
        && profile.limit_uptime
      ))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
      .map((profile) => {
        const stock = stocks.find((item) => item.id === `${reseller.id}:${profile.id}`);
        return {
          id: profile.id,
          name: profile.name,
          price: profile.price,
          validity: profile.validity,
          limitUptime: profile.limit_uptime,
          remaining: stock ? stock.remaining : 0,
        };
      });
    const groups = new Map();
    assigned
      .filter((item) => Number(item.reseller_id) === Number(reseller.id))
      .forEach((item) => {
        const key = item.profile || '';
        if (!groups.has(key)) {
          const profile = profiles.find((entry) => entry.router_id === reseller.router_id && entry.name === key);
          groups.set(key, {
            profile: key,
            price: profile ? profile.price : null,
            validity: profile ? profile.validity : '',
            limitUptime: profile ? (profile.limit_uptime || '') : '',
            ready: Boolean(profile && profile.active === 1 && profile.price != null),
            remaining: 0,
            pending: 0,
          });
        }
        const group = groups.get(key);
        if (item.handed_at) group.pending += 1;
        else group.remaining += 1;
      });
    const lots = [...groups.values()].sort((a, b) => a.profile.localeCompare(b.profile, 'fr'));
    const router = routers.find((item) => Number(item.id) === Number(reseller.router_id));
    const pending = assigned
      .filter((item) => Number(item.reseller_id) === Number(reseller.id) && item.handed_at)
      .map((item) => {
        const profile = profiles.find((entry) => (
          Number(entry.router_id) === Number(item.router_id) && entry.name === item.profile
        ));
        return {
          code: item.name,
          profile: item.profile,
          price: profile ? profile.price : null,
          validity: profile ? profile.validity : '',
          limitUptime: profile ? (profile.limit_uptime || '') : '',
          comment: item.comment || '',
          handedAt: item.handed_at,
          when: formatDateTime(item.handed_at),
          channel: item.channel === 'AP' ? 'AP' : 'LOT',
          routerId: item.router_id,
          loginUrl: router ? hotspotLoginUrl(router.host, item.name, item.password) : item.name,
        };
      })
      .sort((a, b) => String(b.handedAt || '').localeCompare(String(a.handedAt || '')));
    return ok({ forfaits, lots, pending });
  }

  if (method === 'GET' && path === '/api/vendeur/ventes') {
    const range = reportWindow(query, resellerSession.id);
    if (!range) return fail(400, 'La période est invalide.');
    const purged = await purgeNonScriptSales();
    const skipSync = query.get('sync') === '0';
    const sync = skipSync
      ? { warning: '', created: 0, removed: 0, read: 0 }
      : await syncHapSales({
        resellerId: resellerSession.id,
        ...reportSyncBounds(range),
        force: query.get('force') === '1',
      });
    const rows = await reportRows(range);
    const resellers = await getAll('resellers');
    const routers = await getAll('routers');
    const pending = await pendingRemises(resellerSession.id);
    const settlement = settlementFromSales(rows.periodAll, resellers, routers);
    const me = resellers.find((item) => Number(item.id) === Number(resellerSession.id));
    const myRouter = me
      ? routers.find((item) => Number(item.id) === Number(me.router_id))
      : null;
    return ok({
      todayDate: range.today,
      monthFrom: range.monthFrom,
      today: { count: rows.todayRows.length, amount: sumPrices(rows.todayRows) },
      month: { count: rows.monthRows.length, amount: sumPrices(rows.monthRows) },
      period: { from: range.from, to: range.to, count: rows.periodCount, amount: rows.periodAmount },
      settlement: {
        rate: settlement.rate,
        resellerShare: settlement.resellerShare,
        networkShare: settlement.networkShare,
        missingRate: settlement.missingRate,
        networkName: settlement.networkName || (myRouter ? myRouter.name : ''),
        resellerName: settlement.resellerName || (me ? me.hmp_name : ''),
      },
      sales: rows.periodRows.map((sale) => saleRecord(sale, resellers, routers)),
      pending: {
        count: pending.length,
        amount: pending.reduce((sum, item) => sum + (Number(item.price) || 0), 0),
        items: pending,
      },
      syncWarning: sync.warning || '',
      synced: sync.created || 0,
      syncedRemoved: sync.removed || 0,
      syncedRead: sync.read || 0,
      purged: purged || 0,
    });
  }

  if (method === 'GET' && path === '/api/vendeur/usage') {
    const range = reportWindow(query, resellerSession.id);
    if (!range) return fail(400, 'La période est invalide.');
    const rows = await reportRows(range);
    return ok(await usageMap(rows.periodRows));
  }

  if (method === 'GET' && path === '/api/vendeur/actifs') {
    try {
      return ok(await activeUsersView({ resellerId: resellerSession.id }));
    } catch (error) {
      return fail(502, error.message || 'Impossible de lire les sessions actives.');
    }
  }

  if (method === 'POST' && path === '/api/vendeur/vendre') {
    const reseller = await getOne('resellers', resellerSession.id);
    if (!reseller || reseller.active !== 1) return fail(403, 'Compte désactivé.');
    const profile = await getOne('profiles', Number(body.profileId));
    if (!profile || profile.router_id !== reseller.router_id || profile.active !== 1 || !profileSellable(profile) || profile.price == null || !profile.limit_uptime) {
      return fail(400, 'Ce forfait n\'est pas disponible.');
    }
    if (!(await takeStock(reseller.id, profile.id))) return fail(400, 'Stock épuisé pour ce forfait.');
    const baseRouter = await getOne('routers', reseller.router_id);
    const router = routerForReseller(baseRouter, reseller);
    if (!router || !router.host) return fail(400, 'Adresse du routeur manquante pour ce revendeur.');
    const commentCode = await saleCommentCode(reseller, profile.id);
    if (!commentCode) return fail(500, 'Impossible de créer le code du mois pour ce forfait.');
    const comment = formatSaleComment({ code: commentCode, name: reseller.hmp_name });
    let code = '';
    let userCreated = false;
    let remisSaved = false;
    const soldAt = new Date();
    const saveRemise = async () => {
      await putOne('assigned', {
        id: `${reseller.router_id}:${code}`,
        router_id: reseller.router_id,
        reseller_id: reseller.id,
        name: code,
        password: code,
        profile: profile.name,
        comment,
        assigned_at: soldAt.toISOString(),
        handed_at: soldAt.toISOString(),
        channel: 'AP',
        profile_id: profile.id,
      });
      await rememberAppSale(reseller.router_id, code, reseller.id);
      remisSaved = true;
    };
    try {
      const [sales, assigned] = await Promise.all([getAll('sales'), getAll('assigned')]);
      const used = new Set();
      sales.forEach((sale) => {
        if (Number(sale.router_id) === Number(reseller.router_id)) used.add(sale.code);
      });
      assigned.forEach((item) => {
        if (Number(item.router_id) === Number(reseller.router_id)) used.add(item.name);
      });
      for (let attempt = 0; attempt < 8; attempt += 1) {
        let candidate = '';
        for (let pick = 0; pick < 24; pick += 1) {
          const next = generateTicketCode();
          if (!used.has(next)) {
            candidate = next;
            break;
          }
        }
        if (!candidate) break;
        used.add(candidate);
        if (await hotspotUserExists(router, candidate)) continue;
        code = candidate;
        break;
      }
      if (!code) throw new Error('Impossible de générer un code. Réessayez.');
      await createHotspotUser(router, {
        name: code,
        password: code,
        profile: profile.name,
        limitUptime: profile.limit_uptime,
        comment: appSaleComment(comment),
      });
      userCreated = true;
      await saveRemise();
      return ok(ticketResponse(baseRouter, {
        name: code,
        password: code,
        comment,
      }, profile, soldAt.toISOString()));
    } catch (error) {
      if (code && !userCreated && !remisSaved && error.code === 'TIMEOUT') {
        try {
          if (await hotspotUserExists(router, code)) userCreated = true;
        } catch {
          // Le routeur reste injoignable.
        }
      }
      if (userCreated && !remisSaved) {
        try {
          await saveRemise();
          return ok(ticketResponse(baseRouter, {
            name: code,
            password: code,
            comment,
          }, profile, soldAt.toISOString()));
        } catch {
          try {
            await removeHotspotUser(router, code);
            userCreated = false;
          } catch {
            return fail(500, `Le ticket ${code} a été créé sur le routeur. Notez-le : l'enregistrement local a échoué.`);
          }
        }
      }
      if (!remisSaved && !userCreated) await restoreStock(reseller.id, profile.id);
      return fail(502, error.message || 'La vente a échoué.');
    }
  }

  if (method === 'POST' && path === '/api/vendeur/vendre-lot') {
    const reseller = await getOne('resellers', resellerSession.id);
    if (!reseller || reseller.active !== 1) return fail(403, 'Compte désactivé.');
    const profileName = String(body.profile || '').trim();
    if (!profileName) return fail(400, 'Ce forfait n\'est pas disponible.');
    const profile = (await getAll('profiles')).find((item) => (
      item.router_id === reseller.router_id && item.name === profileName && item.active === 1 && item.price != null
    ));
    if (!profile) return fail(400, 'Le prix de ce forfait n\'est pas disponible. Chargez les forfaits dans l\'administration.');
    const baseRouter = await getOne('routers', reseller.router_id);
    const router = routerForReseller(baseRouter, reseller);
    if (!router || !router.host) return fail(400, 'Adresse du routeur manquante pour ce revendeur.');
    const sales = await getAll('sales');
    const waiting = (await getAll('assigned'))
      .filter((item) => (
        item.reseller_id === reseller.id
        && item.profile === profileName
        && !item.handed_at
        && !sales.some((sale) => sale.router_id === reseller.router_id && sale.code === item.name)
      ))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!waiting.length) return fail(400, 'Aucun ticket à remettre pour ce forfait.');
    const ticket = waiting[0];
    // Vérification ciblée : uptime/trafic de CET utilisateur plutôt que le dump
    // complet des journaux — la remise passe d'un dump (~45 s) à ~2 s. Le journal
    // ne sert qu'en cas de doute, pour dater la connexion.
    let userRow = null;
    try {
      const found = await routerRun(router, [[
        '/ip/hotspot/user/print',
        `?name=${ticket.name}`,
        '=.proplist=name,uptime,bytes-in,bytes-out',
      ]], 8000);
      userRow = found[0]?.rows?.[0] || null;
    } catch (error) {
      return fail(502, error.message || 'Impossible de vérifier ce ticket sur le routeur.');
    }
    if (!userRow || ticketConsumed(userRow)) {
      let scriptHit = null;
      try {
        scriptHit = await findSaleScriptForCode(router, ticket.name);
      } catch (error) {
        return fail(502, error.message || 'Impossible de vérifier ce ticket sur le routeur.');
      }
      if (scriptHit) {
        await syncHapSales({ resellerId: reseller.id, force: false });
        return fail(400, `Ce ticket est déjà connecté depuis le ${scriptHit.date} à ${scriptHit.time}. Ne le remettez pas.`);
      }
      if (!userRow) return fail(400, 'Ce ticket n\'est plus sur le routeur.');
      await syncHapSales({ resellerId: reseller.id, force: false });
      return fail(400, 'Ce ticket est déjà utilisé. Ne le remettez pas.');
    }
    try {
      await setHotspotUserComment(router, ticket.name, appSaleComment(ticket.comment));
    } catch (error) {
      return fail(502, error.message || 'Impossible de marquer ce ticket sur le routeur.');
    }
    const handedAt = new Date().toISOString();
    ticket.handed_at = handedAt;
    ticket.channel = ticket.channel || 'LOT';
    await putOne('assigned', ticket);
    await rememberAppSale(reseller.router_id, ticket.name, reseller.id);
    return ok(ticketResponse(baseRouter, ticket, profile, handedAt));
  }

  if (method === 'POST' && path === '/api/vendeur/verifier') {
    const reseller = await getOne('resellers', resellerSession.id);
    if (!reseller || reseller.active !== 1) return fail(403, 'Compte désactivé.');
    const code = String(body.code || '').trim();
    if (!code) return fail(400, 'Indiquez le code du ticket.');
    const baseRouter = await getOne('routers', reseller.router_id);
    const router = routerForReseller(baseRouter, reseller);
    if (!router || !router.host) return fail(400, 'Adresse du routeur manquante pour ce revendeur.');
    const existingSale = await findSaleForCode(reseller.router_id, code);
    if (existingSale) {
      return ok({
        status: 'sold',
        code,
        date: existingSale.sale_date || '',
        time: '',
        message: formatVenduMessage(existingSale.connected_at || existingSale.sale_date || existingSale.created_at),
      });
    }
    // Lecture ciblée du ticket : uptime/trafic suffit — le dump des journaux
    // ne sert qu'en cas de consommation, pour dater la connexion.
    let userRow = null;
    try {
      const found = await routerRun(router, [[
        '/ip/hotspot/user/print',
        `?name=${code}`,
        '=.proplist=name,uptime,bytes-in,bytes-out',
      ]], 8000);
      userRow = found[0]?.rows?.[0] || null;
    } catch (error) {
      return fail(502, error.message || 'Impossible de vérifier ce ticket sur le routeur.');
    }
    if (!userRow || ticketConsumed(userRow)) {
      let scriptHit = null;
      try {
        scriptHit = await findSaleScriptForCode(router, code);
      } catch (error) {
        return fail(502, error.message || 'Impossible de vérifier ce ticket sur le routeur.');
      }
      if (scriptHit) {
        await syncHapSales({ resellerId: reseller.id, force: false });
        return ok({
          status: 'sold',
          code,
          date: scriptHit.date,
          time: scriptHit.time || '',
          message: formatVenduMessage(scriptHit.date, scriptHit.time),
        });
      }
      if (!userRow) return fail(404, 'Ticket introuvable pour votre compte (pas encore remis ou autre revendeur).');
      return ok({ status: 'sold', code, date: '', time: '', message: 'Ce ticket est déjà utilisé.' });
    }
    const ticket = (await getAll('assigned')).find((item) => (
      Number(item.reseller_id) === Number(reseller.id)
      && item.name === code
    ));
    if (!ticket) return fail(404, 'Ticket introuvable pour votre compte (pas encore remis ou autre revendeur).');
    const profile = (await getAll('profiles')).find((item) => (
      item.router_id === reseller.router_id && item.name === ticket.profile && item.active === 1 && item.price != null
    ));
    if (!profile) return fail(400, 'Le forfait de ce ticket n\'est plus disponible.');
    try {
      await setHotspotUserComment(router, ticket.name, appSaleComment(ticket.comment));
    } catch (error) {
      return fail(502, error.message || 'Impossible de marquer ce ticket sur le routeur.');
    }
    const handedAt = new Date().toISOString();
    ticket.handed_at = ticket.handed_at || handedAt;
    await putOne('assigned', ticket);
    await rememberAppSale(reseller.router_id, ticket.name, reseller.id);
    return ok({
      status: 'ready',
      ...ticketResponse(baseRouter, ticket, profile, ticket.handed_at),
      reused: true,
    });
  }

  if (method === 'POST' && path === '/api/vendeur/annuler-remise') {
    const reseller = await getOne('resellers', resellerSession.id);
    if (!reseller || reseller.active !== 1) return fail(403, 'Compte désactivé.');
    const code = String(body.code || '').trim();
    if (!code) return fail(400, 'Indiquez le code du ticket.');
    const baseRouter = await getOne('routers', reseller.router_id);
    const router = routerForReseller(baseRouter, reseller);
    if (!router || !router.host) return fail(400, 'Adresse du routeur manquante pour ce revendeur.');
    if (await saleExistsForCode(reseller.router_id, code)) {
      return fail(400, 'Ce ticket est déjà comptabilisé. Annulation impossible.');
    }
    let userRow = null;
    try {
      const found = await routerRun(router, [[
        '/ip/hotspot/user/print',
        `?name=${code}`,
        '=.proplist=name,uptime,bytes-in,bytes-out',
      ]], 8000);
      userRow = found[0]?.rows?.[0] || null;
    } catch (error) {
      return fail(502, error.message || 'Impossible de vérifier ce ticket sur le routeur.');
    }
    // Journal consulté seulement si le ticket semble consommé ou absent —
    // un ticket vierge n'a pas besoin du dump pour être annulé.
    if (!userRow || ticketConsumed(userRow)) {
      let scriptHit = null;
      try {
        scriptHit = await findSaleScriptForCode(router, code);
      } catch (error) {
        return fail(502, error.message || 'Impossible de vérifier ce ticket sur le routeur.');
      }
      if (scriptHit) {
        await syncHapSales({ resellerId: reseller.id, force: false });
        return fail(400, `Ce ticket est déjà connecté depuis le ${scriptHit.date} à ${scriptHit.time}. Annulation impossible.`);
      }
      if (userRow) return fail(400, 'Ce ticket est déjà utilisé. Annulation impossible.');
    }
    const ticket = (await getAll('assigned')).find((item) => (
      Number(item.reseller_id) === Number(reseller.id)
      && item.name === code
      && item.handed_at
    ));
    if (!ticket) return fail(404, 'Aucune remise en attente trouvée pour ce code.');
    if (ticket.channel === 'AP') {
      let profileId = Number(ticket.profile_id) || 0;
      if (!profileId && ticket.profile) {
        const profile = (await getAll('profiles')).find((item) => (
          item.router_id === reseller.router_id && item.name === ticket.profile
        ));
        profileId = profile ? Number(profile.id) : 0;
      }
      try {
        await removeHotspotUser(router, ticket.name);
      } catch (error) {
        return fail(502, error.message || 'Impossible de retirer le ticket du routeur.');
      }
      await deleteOne('assigned', ticket.id);
      await forgetAppSale(reseller.router_id, ticket.name);
      if (profileId) await restoreStock(reseller.id, profileId);
      return ok({ cancelled: true, channel: 'AP', code: ticket.name, stockRestored: Boolean(profileId) });
    }
    delete ticket.handed_at;
    await putOne('assigned', ticket);
    await forgetAppSale(reseller.router_id, ticket.name);
    try {
      await setHotspotUserComment(router, ticket.name, stripAppCommentMark(ticket.comment));
    } catch {
      // La preuve locale est déjà retirée. Le commentaire routeur sera réaligné à la prochaine remise.
    }
    return ok({ cancelled: true, channel: 'LOT', code: ticket.name, stockRestored: false });
  }

  return fail(404, 'Introuvable.');
}

captureWebAccess();

function noteDataChange(method, url) {
  if (method === 'GET') return;
  const path = new URL(url, 'http://app.local').pathname;
  if (['/api/admin/backup', '/api/admin/restore', '/api/logout', '/api/enter', '/api/invite/accept', '/api/setup', '/api/admin/login', '/api/vendeur/login', '/api/admin/password/reset'].includes(path)) return;
  if (path.endsWith('/test') || path.endsWith('/usage') || path.endsWith('/actifs')) return;
  if (typeof scheduleDriveBackup === 'function') scheduleDriveBackup();
}

async function localApi(url, options = {}) {
  try {
    const method = options.method || 'GET';
    const result = await handle(method, url, options.body || {});
    if (result.error) throw new Error(result.error);
    noteDataChange(method, url);
    return result.data;
  } catch (error) {
    const message = String((error && error.message) || error || '');
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
      throw new Error('Opération locale impossible. Réessayez ou collez uniquement le code OPUS1…');
    }
    if (error && error.message && error.message !== 'Failed to execute') throw error;
    throw new Error('Stockage local indisponible.');
  }
}
