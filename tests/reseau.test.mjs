// Protection réseau du vérificateur de sources (DUEL-001, DUEL-016).
// [local] : vrai code réseau (node:http) contre un serveur sur 127.0.0.1, aucun accès à Internet.
// [simulé] : aucune connexion (contrôles statiques, résolveur et fetch simulés).
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {after, before, test} from 'node:test';
import {gzipSync} from 'node:zlib';
import {normUrl} from '../src/registry.mjs';
import {blockedAddress, checkUrl, fetchPage, guardedLookup} from '../src/sources.mjs';

let server;
let port;
before(async () => {
  server = createServer((req, res) => {
    const send = (code, headers, body = '') => { res.writeHead(code, headers); res.end(body); };
    if (req.url === '/ok') return send(200, {'content-type': 'text/html; charset=utf-8'}, '<p>Le draw roule davantage sur sol ferme.</p>');
    if (req.url === '/latin1') return send(200, {'content-type': 'text/html; charset=iso-8859-1'}, Buffer.from('<p>vitesse élevée</p>', 'latin1'));
    if (req.url === '/gzip') return send(200, {'content-type': 'text/plain', 'content-encoding': 'gzip'}, gzipSync('texte compressé lisible'));
    if (req.url === '/gros') return send(200, {'content-type': 'text/plain'}, 'x'.repeat(200_000));
    if (req.url === '/bombe') return send(200, {'content-type': 'text/plain', 'content-encoding': 'gzip'}, gzipSync(Buffer.alloc(50_000_000, 97)));
    if (req.url === '/vers-meta') return send(302, {location: 'http://169.254.169.254/latest/meta-data/'});
    if (req.url === '/vers-prive') return send(302, {location: `http://piege.example.com:${port}/ok`});
    if (req.url === '/boucle') return send(302, {location: '/boucle'});
    if (req.url === '/lent') return setTimeout(() => send(200, {'content-type': 'text/plain'}, 'tard'), 3000);
    return send(404, {'content-type': 'text/plain'}, 'non');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  opts.ports.push(port);
});
after(() => server.close());

// Résolveur simulé : pub.example.com et piege.example.com pointent tous deux vers 127.0.0.1.
let resolutions = 0;
const resolver = (host, opts, cb) => { resolutions += 1; cb(null, [{address: '127.0.0.1', family: 4}]); };
// Pour les tests du chemin réussi, SEUL 127.0.0.1 de pub.example.com est toléré ; tout le reste suit la règle réelle.
const allowLoopbackForPub = (a) => (a === '127.0.0.1' ? null : blockedAddress(a));
const pub = (path) => `http://pub.example.com:${port}${path}`;
const opts = {ports: [], resolver, _estBloquee: allowLoopbackForPub, timeoutMs: 2000};

test('[simulé] DUEL-001 : contrôle statique des URL (schéma, port, identifiants, IP écrites autrement)', () => {
  for (const u of ['http://127.0.0.1/', 'http://0x7f000001/', 'http://2130706433/', 'http://017700000001/', 'http://[::1]/',
    'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/latest/', 'http://10.1.2.3/', 'http://192.168.1.1/', 'http://100.64.0.1/',
    'http://[fd00::1]/', 'http://[fe80::1]/', 'http://0.0.0.0/', 'http://localhost/', 'http://routeur.local/', 'http://intranet/',
    'file:///etc/passwd', 'ftp://exemple.org/', 'http://user:pw@exemple.org/', 'http://exemple.org:8080/', 'http://exemple.org:22/']) {
    assert.ok(checkUrl(u).erreur, `doit être refusée : ${u}`);
  }
  for (const u of ['https://exemple.org/a', 'http://exemple.org/', 'https://exemple.org:443/x', 'https://8.8.8.8/']) {
    assert.equal(checkUrl(u).erreur, undefined, `doit être acceptée : ${u}`);
  }
});

test('[simulé] DUEL-001 : le lookup refuse si UNE des adresses résolues est privée', async () => {
  const run = (addrs) => new Promise((r) => guardedLookup((h, o, cb) => cb(null, addrs))('x.example.com', {all: true}, (err, res) => r(err ?? res)));
  assert.match((await run([{address: '93.184.216.34', family: 4}, {address: '10.0.0.1', family: 4}])).message, /privée|réservée/);
  assert.match((await run([{address: '::ffff:7f00:1', family: 6}])).message, /refusée/);
  assert.match((await run([{address: '64:ff9b::a9fe:a9fe', family: 6}])).message, /refusée/);
  assert.deepEqual((await run([{address: '93.184.216.34', family: 4}]))[0].address, '93.184.216.34');
});

test('[local] DUEL-001 : un nom qui résout vers 127.0.0.1 est refusé au moment de la connexion (vrai code réseau)', async () => {
  const r = await fetchPage(`http://piege.example.com:${port}/ok`, {ports: [port], resolver, timeoutMs: 2000});
  assert.equal(r.statut, 'refusee');
  assert.match(r.erreur, /127\.0\.0\.1/);
});

test('[local] DUEL-001 : une seule résolution DNS par connexion, faite par la socket (pas de seconde résolution exploitable)', async () => {
  resolutions = 0;
  const r = await fetchPage(pub('/ok'), opts);
  assert.equal(r.statut, 'accessible');
  assert.match(r.texte, /draw roule/);
  assert.equal(resolutions, 1);
});

test('[local] DUEL-001 : redirections revérifiées à chaque saut, nombre borné', async () => {
  const meta = await fetchPage(pub('/vers-meta'), opts);
  assert.equal(meta.statut, 'refusee');
  assert.match(meta.erreur, /169\.254\.169\.254/);
  // Redirection vers un nom « public » qui résout vers une adresse privée : refusée par le lookup.
  const prive = await fetchPage(pub('/vers-prive'), {ports: [port], resolver, timeoutMs: 2000, _estBloquee: (a) => (resolutions++ === 0 ? null : blockedAddress(a))});
  assert.equal(prive.statut, 'refusee');
  const boucle = await fetchPage(pub('/boucle'), opts);
  assert.equal(boucle.statut, 'inaccessible');
  assert.match(boucle.erreur, /plus de 5 redirections/);
});

test('[local] DUEL-001 : délai global, taille bornée (y compris après décompression), décodage', async () => {
  const lent = await fetchPage(pub('/lent'), {...opts, timeoutMs: 300});
  assert.equal(lent.statut, 'inaccessible');
  assert.match(lent.erreur, /délai/);
  const gros = await fetchPage(pub('/gros'), {...opts, maxBytes: 50_000});
  assert.equal(gros.tronque, true);
  assert.ok(gros.texte.length < 120_000);
  const bombe = await fetchPage(pub('/bombe'), {...opts, maxBytes: 100_000});
  assert.ok(bombe.statut !== 'accessible' || (bombe.tronque && bombe.texte.length < 300_000), 'bombe de décompression bornée');
  assert.match((await fetchPage(pub('/gzip'), opts)).texte, /compressé lisible/);
  assert.match((await fetchPage(pub('/latin1'), opts)).texte, /élevée/);
});

test('[simulé] DUEL-001 : avec un fetch simulé, les redirections sont aussi suivies à la main et revérifiées', async () => {
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push([url, init.redirect]);
    return new Response('', {status: 302, headers: {location: 'http://[::1]:80/admin'}});
  };
  const r = await fetchPage('https://exemple.org/a', {fetchImpl: fakeFetch});
  assert.equal(r.statut, 'refusee');
  assert.deepEqual(seen, [['https://exemple.org/a', 'manual']]);
});

test('[simulé] DUEL-016 : la normalisation des URL conserve un port non standard', () => {
  assert.notEqual(normUrl('https://exemple.org:8443/a'), normUrl('https://exemple.org/a'));
  assert.equal(normUrl('https://exemple.org:443/a'), normUrl('https://exemple.org/a'));
});
