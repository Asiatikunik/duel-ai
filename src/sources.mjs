// Vérifications mécaniques des sources : la page répond-elle, la citation y figure-t-elle ?
// Une page accessible et une citation présente ne prouvent PAS que l'affirmation est vraie :
// l'adéquation est jugée par l'agent adverse pendant la confrontation.
// Seules des requêtes GET de lecture sont faites, sans cookie ni donnée de l'utilisateur.
import {lookup as dnsLookup} from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import {BlockList, isIP} from 'node:net';
import {createBrotliDecompress, createGunzip, createInflate} from 'node:zlib';

const UA = 'Mozilla/5.0 (compatible; duel-verificateur/0.2; verification de citations)';

// Ponctuation et guillemets ignorés des deux côtés, mais les signes qui changent le sens d'un chiffre sont gardés
// (DUEL-017) : signe moins devant un chiffre (« -3° » ≠ « 3° »), <, >, ±, +, °, et la virgule décimale (2,5 = 2.5).
export function normText(s) {
  return String(s ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[‘’‚′`´]/g, "'").replace(/[“”„«»″]/g, '"')
    .replace(/[‐-―−]/g, '-').replace(/…/g, '...').replace(/≤/g, '<=').replace(/≥/g, '>=')
    .toLowerCase()
    .replace(/(\d)[.,](?=\d)/g, '$1\u0001') // séparateur décimal
    .replace(/(^|[^a-z0-9])-(?=\d)/g, '$1\u0002') // signe moins
    .replace(/[°<>±+]/g, (m) => ` ${m} `)
    .replace(/[^a-z0-9%€$°<>±+\u0001\u0002]+/g, ' ')
    .replace(/\u0001/g, '.').replace(/\u0002/g, '-')
    .replace(/\s+/g, ' ').trim();
}
const numbersOf = (norm) => norm.split(' ').filter((w) => /^-?\d/.test(w));

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘',
  ldquo: '“', rdquo: '”', hellip: '…', ndash: '–', mdash: '—', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê'};
export function htmlToText(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

// trouve : citation présente telle quelle (après normalisation) ;
// approx : au moins `seuil` des fragments de 6 mots présents ; absent sinon.
export function matchExcerpt(pageText, excerpt, seuil = 0.7) {
  const page = normText(pageText);
  const ex = normText(excerpt);
  if (ex.length < 12) return {extrait: 'absent', couverture: 0, note: 'extrait trop court pour être vérifié'};
  if (page.includes(ex)) return {extrait: 'trouve', couverture: 1};
  const words = ex.split(' ');
  const size = 6;
  const chunks = [];
  for (let i = 0; i < words.length; i += size) {
    const c = words.slice(i, i + size).join(' ');
    if (c.split(' ').length >= 3) chunks.push(c);
  }
  if (!chunks.length) return {extrait: 'absent', couverture: 0};
  const hit = chunks.filter((c) => page.includes(c)).length / chunks.length;
  // Correspondance approximative : chaque chiffre de la citation (avec son signe) doit figurer sur la page.
  const pageNumbers = new Set(numbersOf(page));
  const missing = numbersOf(ex).filter((n) => !pageNumbers.has(n));
  if (hit >= seuil && missing.length) return {extrait: 'absent', couverture: Math.round(hit * 100) / 100, note: `chiffre(s) absent(s) de la page : ${missing.join(', ')}`};
  return {extrait: hit >= seuil ? 'approx' : 'absent', couverture: Math.round(hit * 100) / 100};
}

// ---------------------------------------------------------------------------------------------------
// Protection réseau (DUEL-001) : les URL viennent des agents, donc potentiellement de pages piégées.
// - schémas http/https seulement, ports autorisés seulement (80 et 443 par défaut), pas d'identifiants dans l'URL ;
// - adresses locales, privées, réservées ou de métadonnées refusées, y compris écrites autrement (0x7f000001, [::ffff:…]) ;
// - le contrôle d'adresse est fait dans le `lookup` de la socket elle-même : l'adresse vérifiée est celle à laquelle
//   on se connecte (aucune seconde résolution DNS, donc pas de « DNS rebinding ») ;
// - redirections suivies à la main (au plus `maxRedirects`), chaque saut revérifié ;
// - délai global (toutes redirections comprises) et taille bornée APRÈS décompression.
// Deux listes séparées : un BlockList de Node qui contient ::ffff:0:0/96 considère TOUTE adresse IPv4 comme bloquée.
const V4 = new BlockList();
const V6 = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) V4.addSubnet(net, bits, 'ipv4');
// IPv6 : boucle, non spécifiée, IPv4 mappée ou traduite (NAT64, 6to4, Teredo : peuvent viser une IPv4 privée),
// documentation, ULA, lien local, multidiffusion.
for (const [net, bits] of [['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) V6.addSubnet(net, bits, 'ipv6');

export function blockedAddress(address) {
  const a = String(address).replace(/^\[|\]$/g, '');
  const fam = isIP(a);
  if (!fam) return 'adresse IP invalide';
  return (fam === 4 ? V4.check(a, 'ipv4') : V6.check(a, 'ipv6')) ? `adresse locale, privée ou réservée refusée : ${a}` : null;
}

// Contrôle statique d'une URL (avant toute connexion et à chaque redirection).
export function checkUrl(u, {ports = [80, 443]} = {}) {
  let x;
  try { x = new URL(u); } catch { return {erreur: 'URL invalide'}; }
  if (!['http:', 'https:'].includes(x.protocol)) return {erreur: `schéma refusé : ${x.protocol}`};
  if (x.username || x.password) return {erreur: 'identifiants dans l\'URL refusés'};
  const host = x.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) { const b = blockedAddress(host); if (b) return {erreur: b}; }
  else if (!host.includes('.') || /\.(local|localhost|internal|lan|home|arpa)$/i.test(host)) return {erreur: `nom d'hôte non public refusé : ${host}`};
  const port = Number(x.port || (x.protocol === 'https:' ? 443 : 80));
  if (!ports.includes(port)) return {erreur: `port refusé : ${port}`};
  return {url: x, port};
}

// `lookup` de socket : résout, puis refuse si UNE des adresses est interdite (`resolver` remplaçable pour les tests).
export function guardedLookup(resolver = dnsLookup, isBlocked = blockedAddress) {
  return (hostname, options, cb) => {
    resolver(hostname, {...options, all: true}, (err, addresses) => {
      if (err) return cb(err);
      const list = [addresses].flat().map((a) => (typeof a === 'string' ? {address: a, family: isIP(a)} : a));
      const bad = list.map((a) => isBlocked(a.address)).find(Boolean);
      if (!list.length || bad) return cb(Object.assign(new Error(bad ?? 'aucune adresse'), {code: 'EDUELBLOCKED'}));
      if (options?.all) return cb(null, list);
      cb(null, list[0].address, list[0].family);
    });
  };
}

// Une requête GET (sans redirection) via node:http(s) et le lookup protégé ; renvoie {status, headers, body: AsyncIterable}.
function nodeRequest(u, {signal, headers, resolver, isBlocked}) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {method: 'GET', headers, signal, lookup: guardedLookup(resolver, isBlocked), agent: false}, (res) => {
      resolve({status: res.statusCode, headers: {get: (k) => res.headers[k.toLowerCase()] ?? null}, body: res, raw: res});
    });
    req.on('error', reject);
    req.end();
  });
}

// Adaptateur `fetch` (tests et simulations) : redirections manuelles, corps lu en flux.
async function fetchRequest(fetchImpl, u, {signal, headers}) {
  const res = await fetchImpl(u.href, {redirect: 'manual', signal, headers});
  return {status: res.status, headers: res.headers, body: res.body ?? (async function* () { yield new TextEncoder().encode(await res.text()); })()};
}

function decoded(res, maxBytes) {
  const enc = String(res.headers.get('content-encoding') ?? '').toLowerCase().trim();
  const z = {gzip: createGunzip, 'x-gzip': createGunzip, deflate: createInflate, br: createBrotliDecompress}[enc];
  if (!z || !res.raw) return res.body;
  return res.raw.pipe(z({maxOutputLength: maxBytes * 2}));
}

const HEADERS = {'user-agent': UA, accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'accept-language': 'fr,en;q=0.8',
  'accept-encoding': 'gzip, deflate, br'};

// Récupère une page. Statuts : accessible | bloquee | inaccessible | non_textuelle | refusee (protection réseau).
// `resolver` et `_estBloquee` servent uniquement aux tests (serveur local) : verifySources ne les transmet jamais.
export async function fetchPage(url, {timeoutMs = 15000, maxBytes = 3_000_000, maxRedirects = 5, ports = [80, 443], fetchImpl = null, resolver,
  _estBloquee} = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const chemin = [];
  try {
    let current = url;
    for (let hop = 0; ; hop++) {
      const chk = checkUrl(current, {ports});
      if (chk.erreur) return {statut: 'refusee', http: null, erreur: chk.erreur, redirections: chemin};
      const res = fetchImpl ? await fetchRequest(fetchImpl, chk.url, {signal: ctrl.signal, headers: HEADERS})
        : await nodeRequest(chk.url, {signal: ctrl.signal, headers: HEADERS, resolver, isBlocked: _estBloquee});
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        res.raw?.resume();
        const loc = res.headers.get('location');
        if (!loc) return {statut: 'inaccessible', http: res.status, erreur: 'redirection sans destination'};
        if (hop >= maxRedirects) return {statut: 'inaccessible', http: res.status, erreur: `plus de ${maxRedirects} redirections`, redirections: chemin};
        current = new URL(loc, chk.url).href;
        chemin.push(current);
        continue;
      }
      const type = res.headers.get('content-type') ?? '';
      const base = {http: res.status, type_contenu: type, ...(chemin.length ? {redirections: chemin} : {})};
      if ([401, 403, 429, 451].includes(res.status) || res.status === 999) { res.raw?.resume(); return {statut: 'bloquee', ...base}; }
      if (res.status < 200 || res.status >= 300) { res.raw?.resume(); return {statut: 'inaccessible', ...base}; }
      if (!/text|html|xml|json/i.test(type)) { res.raw?.destroy(); return {statut: 'non_textuelle', ...base}; }
      const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1];
      let dec;
      try { dec = new TextDecoder(charset || 'utf-8'); } catch { dec = new TextDecoder(); }
      let text = '';
      let size = 0;
      let tronque = false;
      for await (const chunk of decoded(res, maxBytes)) {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        size += buf.length;
        text += dec.decode(buf, {stream: true});
        if (size > maxBytes) { tronque = true; break; }
      }
      res.raw?.destroy();
      return {statut: 'accessible', ...base, ...(tronque ? {tronque: true} : {}), texte: /html|xml/i.test(type) ? htmlToText(text) : text};
    }
  } catch (e) {
    if (e.code === 'EDUELBLOCKED') return {statut: 'refusee', http: null, erreur: e.message, redirections: chemin};
    return {statut: 'inaccessible', http: null, erreur: e.name === 'AbortError' || ctrl.signal.aborted ? 'délai dépassé' : String(e.message ?? e).slice(0, 200)};
  } finally {
    clearTimeout(timer);
  }
}

// Obstacle technique (X2, X6) : ce n'est ni une preuve absente ni une affirmation fausse. Une page introuvable
// (404, 410, domaine inexistant) reste « inaccessible » sans obstacle : l'URL peut être inventée.
const ANTI_ROBOT = /enable javascript|activer (?:le )?javascript|javascript (?:is )?(?:required|disabled)|please enable cookies|just a moment|verify you are human|captcha|access denied|cloudflare/i;
export function inaccessibleObstacle(page) {
  if ([404, 410].includes(page.http)) return null;
  if (/ENOTFOUND|n'existe pas/i.test(page.erreur ?? '')) return null;
  if (page.statut === 'refusee') return null;
  return page.http ? `réponse HTTP ${page.http}` : page.erreur ?? 'erreur réseau';
}
export function pageObstacle(page) {
  const len = normText(page.texte).length;
  if (len < 400) return 'page presque vide (contenu probablement chargé par JavaScript)';
  if (len < 5000 && ANTI_ROBOT.test(page.texte.slice(0, 8000))) return 'page de contrôle anti-robot ou JavaScript requis';
  if (page.tronque) return 'page tronquée à la taille maximale : la citation peut se trouver au-delà';
  return null;
}

// Vérifie les sources et preuves encore non vérifiées ; renvoie des événements.
// cache (V3, étape 3) : objet {get(url), set(url, page)} de src/cache.mjs, consulté avant le réseau.
export async function verifySources(reg, {max = 40, concurrency = 4, fetchImpl, timeoutMs, maxBytes, maxRedirects, ports, cache = null} = {}) {
  // Source jamais vérifiée, ou déjà vérifiée mais citée depuis avec un nouvel extrait.
  const pending = new Set(Object.values(reg.preuves).filter((p) => !p.verification).map((p) => p.source));
  const all = Object.values(reg.sources).filter((s) => !s.verification || pending.has(s.id));
  const todo = all.slice(0, max);
  const skipped = all.length - todo.length;
  const events = [];
  const pages = new Map();
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const s = todo[i++];
      let page = cache?.get(s.url) ?? null;
      if (!page) {
        page = await fetchPage(s.url, {fetchImpl, timeoutMs, maxBytes, maxRedirects, ports});
        cache?.set(s.url, page);
      }
      pages.set(s.id, page);
      const statut = page.statut === 'non_textuelle' || page.statut === 'bloquee' ? 'non_verifiable' : page.statut;
      const obstacle = statut === 'non_verifiable' ? (page.statut === 'bloquee' ? `accès refusé aux robots (HTTP ${page.http})` : `contenu non textuel (${page.type_contenu || 'inconnu'})`)
        : statut === 'inaccessible' ? inaccessibleObstacle(page) : null;
      events.push({type: 'verification.source', source: s.id, statut, http: page.http ?? null, type_contenu: page.type_contenu ?? null, erreur: page.erreur ?? null,
        ...(obstacle ? {obstacle} : {}), ...(page.redirections?.length ? {redirections: page.redirections} : {}), ...(page.tronque ? {tronque: true} : {}), ...(page.depuis_cache ? {depuis_cache: page.depuis_cache} : {})});
    }
  };
  await Promise.all(Array.from({length: Math.min(concurrency, todo.length)}, worker));
  for (const p of Object.values(reg.preuves)) {
    if (p.verification || !pages.has(p.source)) continue;
    const page = pages.get(p.source);
    let m;
    if (page.statut === 'accessible') {
      m = matchExcerpt(page.texte, p.extrait);
      const obstacle = m.extrait === 'absent' ? pageObstacle(page) : null;
      if (obstacle) m = {extrait: 'obstacle', couverture: m.couverture, note: obstacle};
    } else m = {extrait: ['inaccessible', 'refusee'].includes(page.statut) ? 'inaccessible' : 'non_verifiable', couverture: null};
    events.push({type: 'verification.preuve', preuve: p.id, extrait: m.extrait, couverture: m.couverture, ...(m.note ? {note: m.note} : {})});
  }
  return {events, skipped};
}
