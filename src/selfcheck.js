import net from 'node:net';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseProfileScript, formatSaleComment, generateResellerCode, generateTicketCode, isLimitUptime, normalizeResellerName, validateResellerName, localDateISO, currentMonthKey, monthRange } from './hmp.js';
import { encodeSentence, takeSentence } from './protocol.js';
import { createHotspotUser, endpointFrom, fetchProfiles, runCommands } from './mikrotik.js';
import { assertReleaseDownloadUrl } from './pc-server.mjs';

// Version unique : APP_VERSION (web), package.json et build.gradle doivent rester
// alignés — sinon le verrou de mise à jour bloque les appareils déjà à jour.
const pkgVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const commonJs = readFileSync(new URL('../public/common.js', import.meta.url), 'utf8');
const appVersion = (commonJs.match(/APP_VERSION\s*=\s*'([^']+)'/) || [])[1];
const gradle = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
const gradleVersion = (gradle.match(/versionName\s+"([^"]+)"/) || [])[1];
assert.equal(appVersion, pkgVersion, `APP_VERSION (${appVersion}) ≠ package.json (${pkgVersion})`);
assert.equal(gradleVersion, pkgVersion, `versionName (${gradleVersion}) ≠ package.json (${pkgVersion})`);

const commonEl = () => ({
  classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
  addEventListener() {},
  appendChild() {},
  setAttribute() {},
  remove() {},
  style: {},
  dataset: {},
  hidden: false,
});
const commonCtx = {
  console,
  document: {
    documentElement: commonEl(),
    body: commonEl(),
    addEventListener() {},
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => commonEl(),
  },
};
commonCtx.window = commonCtx;
vm.createContext(commonCtx);
vm.runInContext(commonJs, commonCtx);
const sampleNotes = '## Correctif\n\n- Premier point\n  suite du point\n- **Deuxième**\n\n<script>alert(1)</script>';
const notesHtml = commonCtx.releaseNotesHtml(sampleNotes);
assert.match(notesHtml, /<section class="update-note">/);
assert.match(notesHtml, /<h2>Correctif<\/h2>/);
assert.match(notesHtml, /<li><span>Premier point suite du point<\/span><\/li>/);
assert.match(notesHtml, /<strong>Deuxième<\/strong>/);
assert.match(notesHtml, /&lt;script&gt;/);
assert.match(commonCtx.releaseNotesHtml(''), /pas encore rédigées/);
assert.equal(commonCtx.formatUpdateSize(1536 * 1024), '1,5 Mo');
assert.equal(
  assertReleaseDownloadUrl('https://github.com/bertheb39/OPUS/releases/download/v2.8.16/Tickets-2.8.16.apk'),
  'https://github.com/bertheb39/OPUS/releases/download/v2.8.16/Tickets-2.8.16.apk',
);
assert.throws(
  () => assertReleaseDownloadUrl('https://example.com/Tickets-2.8.16.apk'),
  /invalide/,
);

const script = `:put (",remc,100,24h,100,,Disable,Disable,");
:local mode "X";
:local hmpv "v4-ros67";
{
  :local date [:tostr [/system clock get date]];
  :local time [:tostr [/system clock get time]];
  :local comment [/ip hotspot user get [/ip hotspot user find where name="$user"] comment];
  :local ucode [:pick $comment 0 2];
  :if ($ucode = "vc" or $ucode = "up" or $comment = "") do={
    :do { /system scheduler remove [find where name="$user"] } on-error={};
    :do {
      /system scheduler add name="$user" disabled=no start-date="$date" start-time="$time" interval="24h";
      :delay 2s;
      :local exp [:tostr [/system scheduler get [find where name="$user"] next-run]];
      :local getxp [:len $exp];
      :if ($getxp = 8) do={
        /ip hotspot user set comment="$date $exp $mode" [find where name="$user"];
      } else={
        :if (($getxp = 15) and ([:pick $exp 3 4] = "/")) do={
          :local d [:pick $exp 0 6];
          :local t [:pick $exp 7 16];
          :local yearISO "";
          :if (([:len $date] = 10) and ([:pick $date 4 5] = "-")) do={
            :set yearISO [:pick $date 0 4];
          } else={
            :set yearISO [:pick $date 7 11];
          };
          :local exp ("$d/$yearISO $t");
          /ip hotspot user set comment="$exp $mode" [find where name="$user"];
        } else={
          :if ($getxp > 0) do={
            /ip hotspot user set comment="$exp $mode" [find where name="$user"];
          };
        };
      };
    } on-error={};
    :do { /system scheduler remove [find where name="$user"] } on-error={};
  :local months ("jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec");
  :local year "";
  :local month "";
  :if (([:len $date] = 10) and ([:pick $date 4 5] = "-")) do={
    :set year [:pick $date 0 4];
    :set month [:pick $date 5 7];
  } else={
    :set year [:pick $date 7 11];
    :local monstr [:pick $date 0 3];
    :local monthint [:find $months $monstr];
    :set month ($monthint + 1);
    :if ($month < 10) do={
      :set month ("0" . $month);
    } else={
      :set month [:tostr $month];
    }
  };
  :local owner ("$month$year");
    :local mac $"mac-address";
    /system script add name="$date-|-$time-|-$user-|-100-|-$address-|-$mac-|-24h-|-3H-|-$comment" owner="$owner" source=$date comment=hmp
  };
};
`;

const parsed = parseProfileScript(script);
assert.equal(parsed.price, 100);
assert.equal(parsed.validity, '24h');
assert.equal(parsed.uptimeHint, '3H');
assert.equal(isLimitUptime('3h'), true);
assert.equal(isLimitUptime('24h'), true);
assert.equal(isLimitUptime('3 heures'), false);

const comment = formatSaleComment({
  code: '864',
  name: 'GOGOUNA',
  date: new Date('2025-03-11T12:00:00Z'),
  timeZone: 'UTC',
});
assert.equal(comment, 'vc-864-11.03.25-GOGOUNA');
assert.equal(normalizeResellerName('Horizon   team'), 'HORIZON TEAM');
assert.equal(validateResellerName('HORIZON TEAM'), '');
assert.ok(validateResellerName('HORIZON-TEAM'));
const generated = generateResellerCode(['864', '856']);
assert.match(generated, /^\d{3,}$/);
assert.notEqual(generated, '864');
assert.notEqual(generated, '856');

const roundtrip = { buf: Buffer.concat([encodeSentence(['!re', `=on-login=${script}`])]) };
const words = takeSentence(roundtrip);
assert.equal(words[1], `=on-login=${script}`);
assert.equal(roundtrip.buf.length, 0);
const partial = { buf: encodeSentence(['/login']).subarray(0, 2) };
assert.equal(takeSentence(partial), null);

const seen = [];
const server = net.createServer((socket) => {
  const state = { buf: Buffer.alloc(0) };
  socket.on('data', (chunk) => {
    state.buf = Buffer.concat([state.buf, chunk]);
    let sentence = takeSentence(state);
    while (sentence) {
      seen.push(sentence);
      if (sentence[0] === '/login') {
        socket.write(encodeSentence(['!done']));
      } else if (sentence[0] === '/ip/hotspot/user/profile/print') {
        socket.write(encodeSentence([
          '!re',
          '=name=3h',
          `=on-login=${script}`,
          '=rate-limit=512k/2M',
        ]));
        socket.write(encodeSentence(['!done']));
      } else if (sentence[0] === '/ip/hotspot/user/add') {
        socket.write(encodeSentence(['!done']));
      } else if (sentence[0] === '/ip/hotspot/user/print') {
        socket.write(encodeSentence(['!done']));
      } else {
        socket.write(encodeSentence(['!trap', '=message=unexpected']));
      }
      sentence = takeSentence(state);
    }
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const router = { host: '127.0.0.1', port, username: 'api', password: 'secret' };

const profiles = await fetchProfiles(router);
assert.equal(profiles.length, 1);
assert.equal(profiles[0].name, '3h');
assert.equal(parseProfileScript(profiles[0].onLogin).price, 100);
assert.equal(parseProfileScript(profiles[0].onLogin).uptimeHint, '3H');
assert.equal(profiles[0].rateLimit, '512k/2M');

await createHotspotUser(router, {
  name: 'cpr732',
  password: 'cpr732',
  profile: '3h',
  limitUptime: '3h',
  comment: 'vc-864-11.03.25-GOGOUNA',
});

const added = seen.find((sentence) => sentence[0] === '/ip/hotspot/user/add');
assert.ok(added.includes('=name=cpr732'));
assert.ok(added.includes('=password=cpr732'));
assert.ok(added.includes('=profile=3h'));
assert.ok(added.includes('=limit-uptime=3h'));
assert.ok(added.includes('=comment=vc-864-11.03.25-GOGOUNA'));
const login = seen.find((sentence) => sentence[0] === '/login');
assert.ok(login.includes('=name=api'));
assert.ok(login.includes('=password=secret'));

server.close();

const silent = net.createServer(() => {});
await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
const silentPort = silent.address().port;
const silentStarted = Date.now();
await assert.rejects(
  () => runCommands(
    { host: '127.0.0.1', port: silentPort, username: 'api', password: 'secret' },
    [['/system/identity/print']],
    30000,
  ),
  (error) => error && error.code === 'TIMEOUT',
);
const silentElapsed = Date.now() - silentStarted;
silent.close();
assert.ok(silentElapsed < 12000, `routeur muet trop long : ${silentElapsed} ms`);

const refusedStarted = Date.now();
await assert.rejects(
  () => runCommands(
    { host: '127.0.0.1', port: 1, username: 'api', password: 'secret' },
    [['/system/identity/print']],
    30000,
  ),
);
assert.ok(Date.now() - refusedStarted < 3000, 'port fermé trop long');

assert.deepEqual(endpointFrom('v5.mikroot.com:2025', 8728), { host: 'v5.mikroot.com', port: 2025 });
assert.deepEqual(endpointFrom('vpn.exemple.net:10443', 8728), { host: 'vpn.exemple.net', port: 10443 });
assert.deepEqual(endpointFrom('10.147.17.2', 8291), { host: '10.147.17.2', port: 8291 });
assert.deepEqual(endpointFrom('192.168.88.1', 8728), { host: '192.168.88.1', port: 8728 });
assert.deepEqual(endpointFrom('[2001:db8::1]:8729', 8728), { host: '2001:db8::1', port: 8729 });

// --- local-api.js : helpers purs chargés dans un contexte navigateur simulé ---
const makeStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k)),
    clear: () => map.clear(),
  };
};
const localCtx = {
  console, Intl, URL, URLSearchParams, Date, Math, JSON, Map, Set, Promise,
  Number, String, Boolean, Array, Object, RegExp, Error, TypeError, RangeError,
  Symbol, BigInt, Uint8Array, Uint32Array, ArrayBuffer, TextEncoder, TextDecoder,
  atob, btoa, crypto, queueMicrotask, setTimeout, clearTimeout, setInterval, clearInterval,
  localStorage: makeStorage(),
  sessionStorage: makeStorage(),
  indexedDB: { open: () => { throw new Error('indexedDB absent du selfcheck'); } },
  location: { search: '', pathname: '/', hash: '', href: 'http://app.local/' },
  history: { replaceState() {} },
  navigator: { userAgent: 'selfcheck' },
  document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: () => ({}) },
  fetch: () => Promise.reject(new Error('réseau absent du selfcheck')),
};
localCtx.window = localCtx;
localCtx.self = localCtx;
localCtx.globalThis = localCtx;
vm.createContext(localCtx);
vm.runInContext(
  readFileSync(new URL('../public/local-api.js', import.meta.url), 'utf8'),
  localCtx,
);
const local = localCtx;
// Les objets créés dans le contexte vm ont un prototype différent : on normalise.
const j = (v) => JSON.parse(JSON.stringify(v));

// Parité avec hmp.js : les duplicatas serveur/client ne doivent pas diverger.
const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
assert.deepEqual(j(local.parseProfileScript(script)), j(parsed));
assert.deepEqual(j(local.parseProfileScript('')), { price: null, validity: null, uptimeHint: null });
assert.equal(local.isLimitUptime('3h'), true);
assert.equal(local.isLimitUptime('3 heures'), false);
assert.equal(local.normalizeResellerName('  Horizon   team '), 'HORIZON TEAM');
assert.equal(local.validateResellerName('HORIZON TEAM'), '');
assert.ok(local.validateResellerName('HORIZON TEAM!'));
assert.equal(
  local.formatSaleComment({ code: '864', name: 'GOGOUNA', date: new Date('2025-03-11T12:00:00Z') }),
  formatSaleComment({ code: '864', name: 'GOGOUNA', date: new Date('2025-03-11T12:00:00Z'), timeZone: sysTz }),
);
assert.equal(local.localDateISO(new Date('2025-03-11T12:00:00Z')), localDateISO(new Date('2025-03-11T12:00:00Z'), sysTz));
assert.equal(local.currentMonthKey(new Date('2026-01-15T12:00:00Z')), currentMonthKey(sysTz, new Date('2026-01-15T12:00:00Z')));
assert.deepEqual(j(local.monthRange('2025-12')), j(monthRange('2025-12')));
assert.equal(local.monthRange('2025-13'), null);
assert.deepEqual(j(local.hostEndpoint('vpn.exemple.net:10443', 8728)), j(endpointFrom('vpn.exemple.net:10443', 8728)));
assert.deepEqual(j(local.hostEndpoint('[2001:db8::1]:8729', 8728)), j(endpointFrom('[2001:db8::1]:8729', 8728)));

// Génération de codes : bornes, unicité, repli en saturation.
for (let i = 0; i < 2000; i += 1) {
  const v = local.randomBelow(97);
  assert.ok(Number.isInteger(v) && v >= 0 && v < 97);
}
const allUsed = Array.from({ length: 900 }, (_, i) => String(100 + i));
assert.equal(local.generateResellerCode(allUsed), '1000');
assert.match(local.generateResellerCode(['864', '856']), /^\d{3}$/);
assert.match(local.generateTicketCode(), /^[abcdefghjkmnpqrstuvwxyz]{3}[23456789]{3}$/);
assert.match(generateTicketCode(), /^[abcdefghjkmnpqrstuvwxyz]{3}[23456789]{3}$/);

// Parsing des scripts de vente routeur.
const scriptName = '2026-02-11-|-09:41:03-|-864-|-100-|-1.2.3.4-|-AA:BB-|-24h-|-3H-|-vc-864-11.02.26-HORIZON';
const entry = local.parseSaleScriptName(scriptName);
assert.equal(entry.date, '2026-02-11');
assert.equal(entry.code, '864');
assert.equal(entry.price, 100);
assert.equal(entry.validity, '24h');
assert.equal(entry.uptimeHint, '3H');
assert.equal(entry.comment, 'vc-864-11.02.26-HORIZON');
assert.equal(local.parseSaleScriptName('trop-court'), null);
assert.equal(
  local.parseSaleScriptName('11/02/2026-|-09:41:03-|-864-|-100-|-a-|-m-|-24h-|-3H-|-x').date,
  '2026-02-11',
);
assert.equal(
  local.parseSaleScriptName('2026-12-14-|-08:00:00-|-abc234-|-200').price,
  200,
);
assert.equal(
  local.parseSaleScriptName('14.12.2026-|-08:00:00-|-abc234-|-200').date,
  '2026-12-14',
);
assert.equal(
  local.parseSaleScriptName('dec/14/2026-|-09:41:03-|-864-|-100-|-1.2.3.4-|-AA-|-24h-|-3H-|-vc').date,
  '2026-12-14',
);
assert.equal(local.parseSaleScriptName('dec/14/2026-|-09:41:03-|-864-|-100-|-1.2.3.4-|-AA-|-24h-|-3H-|-vc').price, 100);
assert.equal(local.scriptSalePrice({ price: null }, { price: 500 }), 500);
assert.equal(local.scriptSalePrice({ price: 0 }, { price: 500 }), 500);
assert.equal(local.scriptSalePrice({ price: 1000 }, { price: 500 }), 1000);
assert.equal(local.dedupeSaleRows([
  { router_id: 1, code: 'abc', script_key: 'script-a', connected_at: '2026-12-14 10:00:00', sale_date: '2026-12-14' },
  { router_id: 1, code: 'abc', script_key: 'script-b', connected_at: '2026-12-14 10:00:00', sale_date: '2026-12-14' },
]).length, 2);
assert.equal(local.routerAttemptBudget(0, 2, 20000), 12000);
assert.equal(local.routerAttemptBudget(0, 2, 10000), 2500);
assert.deepEqual(j(local.scriptNameBounds('2026-12-14', '2026-12-14')), [
  { gt: '2026-12-', lt: '2027-01-' },
  { gt: 'dec/01/2026', lt: 'jan/01/2027' },
]);
assert.deepEqual(
  local.salesMissingFromRouter(
    [
      { id: 1, router_id: 7, script_key: 'keep', sale_date: '2026-12-14' },
      { id: 2, router_id: 7, script_key: 'gone', sale_date: '2026-12-14' },
      { id: 3, router_id: 7, script_key: 'old', sale_date: '2026-11-02' },
    ],
    [{ scriptName: 'keep' }],
    7,
    '2026-12-01',
    '2026-12-14',
  ).map((sale) => sale.id),
  [2],
);
assert.equal(local.parseSaleScriptName(scriptName.replace(/-\|-/g, '|--|')).code, '864');
assert.equal(
  local.scriptConnectedAt({ date: '2026-02-11', time: '09:41:03' }).getTime(),
  new Date('2026-02-11T09:41:03').getTime(),
);
assert.equal(local.stripAppCommentMark('AP>vc-1-01.01.25-A'), 'vc-1-01.01.25-A');
assert.equal(local.commentMarksAppSale('AP>vc-1-01.01.25-A'), true);
assert.equal(local.commentMarksAppSale('vc-1-01.01.25-A'), false);
// Source AP : preuve locale (mark/assigned) OU commentaire journal marqué.
assert.equal(local.saleSourceFromEvidence(null, null, 'vc-1-01.01.25-A', 'AP>'), 'AP');
assert.equal(local.saleSourceFromEvidence({ handed_at: 'x' }, null, 'vc-1-01.01.25-A', ''), 'AP');
assert.equal(local.saleSourceFromEvidence({ channel: 'AP' }, null, 'vc-1-01.01.25-A', ''), 'AP');
assert.equal(local.saleSourceFromEvidence(null, { code: 'x' }, 'vc-1-01.01.25-A', ''), 'AP');
assert.equal(local.saleSourceFromEvidence(null, null, 'vc-1-01.01.25-A', ''), 'HAP');
assert.equal(local.resellerNameFromComment('vc-864-11.02.26-HORIZON TEAM'), 'HORIZON TEAM');
assert.equal(local.resellerNameFromComment('AP>vc-864-11.02.26-KM'), 'KM');
assert.equal(local.resellerNameFromComment(''), '');
assert.deepEqual(j(local.scriptOwnersBetween('2025-11-01', '2026-02-28')), ['112025', '122025', '012026', '022026']);
assert.deepEqual(j(local.scriptOwnersBetween('bad', '2026-02-28')), []);
assert.deepEqual(j(local.parseSaleKeywords(' k1, k2 ;k1\n')), ['k1', 'k2']);
assert.deepEqual(j(local.parseSaleKeywords(` ${'x'.repeat(50)} ,ok `)), ['ok']);
assert.deepEqual(j(local.monthCodesMap({ hmp_codes: { '2026-02': '864' } }, '2026-02')), { '*': '864' });

// Compte routeur dédié par vendeur : slug lisible, unique par id, borné à 32.
assert.equal(local.resellerRouterUserName({ id: 12, hmp_name: 'Béatrice' }), 'vendeur-beatrice-12');
assert.equal(local.resellerRouterUserName({ id: 7, hmp_name: '  Émile  Ngoran ' }), 'vendeur-emile-ngoran-7');
assert.equal(local.resellerRouterUserName({ id: 3, hmp_name: '' }), 'vendeur-vendeur-3');
assert.ok(local.resellerRouterUserName({ id: 1, hmp_name: 'x'.repeat(80) }).length <= 32);
assert.match(local.generateRouterPassword(), /^[A-Za-z0-9]{16}$/);
assert.notEqual(local.generateRouterPassword(), local.generateRouterPassword());
assert.deepEqual(j(local.inviteRouterLogin(
  { username: 'api', password: 'partage' },
  { router_user: 'vendeur-ali-3', router_pass: 'secret' },
  null,
)), { username: 'vendeur-ali-3', password: 'secret', shared: false });
assert.deepEqual(j(local.inviteRouterLogin(
  { username: 'api', password: 'partage' },
  { router_user: 'vendeur-ali-3', router_pass: '' },
  { username: 'vendeur-ali-3', kept: true },
)), { blocked: true });
assert.equal(local.inviteRouterLogin(
  { username: 'api', password: 'partage' },
  { router_user: '', router_pass: '' },
  null,
).shared, true);
assert.equal(local.mergeRestoredRouter(
  { id: 1, username: '', password: '' },
  { id: 1, username: 'vendeur-ali-3', password: 'secret' },
).password, 'secret');
assert.equal(local.mergeRestoredRouter(
  { id: 1, username: 'vendeur-ali-3', password: 'secret' },
  { id: 1, username: 'api', password: 'partage' },
).password, 'secret');
assert.deepEqual(j(local.vaultSessionToRestore(
  null,
  { type: 'reseller', id: 4 },
  [],
  [{ id: 4, active: 1 }],
)), { type: 'reseller', id: 4 });
assert.equal(local.vaultSessionToRestore(
  { type: 'reseller', id: 4 },
  { type: 'admin', id: 1 },
  [{ id: 1 }],
  [{ id: 4, active: 1 }],
), null);
assert.deepEqual(j(local.resellerRouterPasswordPlan(true, 'secret')), { action: 'reuse', password: 'secret' });
assert.deepEqual(j(local.resellerRouterPasswordPlan(true, '')), { action: 'keep', password: '' });
assert.deepEqual(j(local.resellerRouterPasswordPlan(false, '')), { action: 'create', password: '' });
assert.deepEqual(j(local.resellerRouterPasswordPlan(false, 'secret')), { action: 'create', password: '' });
assert.equal(local.deviceVaultShouldRestore(0, 0, { opusVault: 1, resellers: [{ id: 1 }] }), true);
assert.equal(local.deviceVaultShouldRestore(1, 0, { opusVault: 1, admins: [{ id: 1 }] }), false);
assert.equal(local.deviceVaultShouldRestore(0, 0, { opusVault: 1, admins: [], resellers: [] }), false);
assert.equal(local.deviceVaultShouldRestore(0, 0, null), false);
const scriptA = '2026-12-14-|-08:00:00-|-abc234-|-100-|-1.1.1.1-|-aa-|-24h-|-3H-|-vc';
const scriptB = '2026-12-14-|-18:00:00-|-abc234-|-100-|-1.1.1.1-|-aa-|-24h-|-3H-|-vc';
assert.notEqual(
  local.saleIdentityKey({ router_id: 1, code: 'abc234', script_key: scriptA, sale_date: '2026-12-14' }),
  local.saleIdentityKey({ router_id: 1, code: 'abc234', script_key: scriptB, sale_date: '2026-12-14' }),
);
assert.equal(
  local.saleIdentityKey({ router_id: 1, code: 'abc234', script_key: scriptA, sale_date: '2026-12-14' }),
  local.saleIdentityKey({ router_id: 1, code: 'ABC234', script_key: scriptA, sale_date: '2026-12-14' }),
);
assert.equal(await local.reconcileMissingScriptSales(1, [], '2026-12-01', '2026-12-14', []), 0);

// Attribution des ventes : en cas d'ambiguïté le revendeur le plus spécifique
// gagne — jamais un choix arbitraire.
const duel = [
  { id: 1, router_id: 7, hmp_name: 'KM', active: 1 },
  { id: 2, router_id: 7, hmp_name: 'A-KM', active: 1 },
];
const hit = (name) => ({ comment: `vc-1-01.01.26-${name}`, resellerLabel: name });
assert.equal(local.matchResellerForScript(hit('A-KM'), duel, 7).id, 2);
assert.equal(local.matchResellerForScript(hit('KM'), duel, 7).id, 1);
assert.equal(local.matchResellerForScript(hit('X'), duel, 7), null);
// Un vendeur suffixe du nom d'un autre ne vole pas sa vente.
const suffix = [
  { id: 1, router_id: 7, hmp_name: 'KABORE', active: 1 },
  { id: 2, router_id: 7, hmp_name: 'ISSOUF KABORE', active: 1 },
];
assert.equal(local.matchResellerForScript(hit('ISSOUF KABORE'), suffix, 7).id, 2);
assert.equal(local.matchResellerForScript(hit('KABORE'), suffix, 7).id, 1);
// Routeur différent : jamais d'attribution croisée.
assert.equal(local.matchResellerForScript(hit('KM'), duel, 9), null);
assert.deepEqual(j(local.monthCodesMap({ hmp_codes: { '2026-02': { '3h': '864' } } }, '2026-02')), { '3h': '864' });
assert.deepEqual(j(local.monthCodesMap({}, '2026-02')), {});

// Compta : parts revendeur/réseau, taux manquants, agrégats.
assert.equal(local.parseRatePercent(''), null);
assert.equal(local.parseRatePercent('101'), null);
assert.equal(local.parseRatePercent('-5'), null);
assert.equal(local.parseRatePercent('33,333'), 33.33);
assert.deepEqual(j(local.shareFromAmount(1000, 30)), { rate: 30, networkShare: 300, resellerShare: 700 });
assert.deepEqual(j(local.shareFromAmount(1000, '')), { rate: null, resellerShare: null, networkShare: null });
const split = local.shareFromAmount(333, 10);
assert.equal(split.resellerShare + split.networkShare, 333);

const testResellers = [
  { id: 1, hmp_name: 'ALICE', rate_percent: 30, router_id: 7 },
  { id: 2, hmp_name: 'BOB', rate_percent: 50, router_id: 7 },
];
const testRouters = [{ id: 7, name: 'HORIZON TEAM' }];
const testSales = [
  { reseller_id: 1, price: 1000, profile_name: '3h' },
  { reseller_id: 1, price: 500, profile_name: '24h' },
  { reseller_id: 2, price: 400, profile_name: '3h' },
];
const settle = local.settlementFromSales(testSales, testResellers, testRouters);
assert.equal(settle.total, 1900);
assert.equal(settle.resellerShare, 1250);
assert.equal(settle.networkShare, 650);
assert.equal(settle.rate, null);
assert.equal(settle.networkName, 'HORIZON TEAM');
assert.equal(settle.resellerName, '');
const missingSettle = local.settlementFromSales([{ reseller_id: 9, price: 100 }], testResellers, testRouters);
assert.equal(missingSettle.resellerShare, null);
assert.equal(missingSettle.missingRate, 1);

const report = local.recettesReport(testSales, testResellers, testRouters);
assert.equal(report.count, 3);
assert.equal(report.total, 1900);
assert.equal(report.resellerShare + report.networkShare, 1900);
assert.equal(report.byReseller.length, 2);
assert.equal(report.byReseller[0].name, 'ALICE');
assert.equal(report.missingRate, 0);
const missingReport = local.recettesReport([{ reseller_id: 9, price: 100 }], testResellers, testRouters);
assert.equal(missingReport.missingRate, 1);
assert.equal(missingReport.missingAmount, 100);

console.log('selfcheck ok');
