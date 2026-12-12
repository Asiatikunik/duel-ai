// DUEL V3, étapes 2 (déduplication des sources) et 3 (cache documentaire par URL).
// Tout est simulé : fetch factice, horloge factice, dossier temporaire ; aucun appel réseau.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Ingest, fold, normUrl} from '../src/registry.mjs';
import {verifySources} from '../src/sources.mjs';
import {pageCache} from '../src/cache.mjs';

const S = (url, extrait) => ({url, titre: 't', extrait, type_source: 'presse', date: null, origine: null});
const contribution = (ref, sources) => ({ref, type: 'fait', texte: `fait ${ref}`, porteuse: true, confiance: 80, depend_de: [], sources,
  evaluation: {faisabilite: null, interet: null, pertinence: null, conditions_validation: null, probabilite: null, horizon: null}});
const CITATION = 'la citation exacte attendue dans la page simulée';
const PAGE = `<html><p>${CITATION}</p>${' Texte de remplissage de la page simulée, sans rapport avec la citation.'.repeat(10)}</html>`;

test('étape 2 : formes équivalentes d\'une même page ramenées à une seule URL canonique', () => {
  const canon = 'https://exemple.org/article?id=7';
  for (const u of [
    'https://exemple.org/article?id=7',
    'http://exemple.org/article?id=7',
    'HTTPS://WWW.Exemple.org/article/?id=7#section',
    'https://exemple.org/article?utm_source=x&id=7&fbclid=y&gclid=z',
    'https://amp.exemple.org/article?id=7',
    'https://exemple.org/article/amp/?id=7',
    'https://exemple.org/article?id=7&amp=1',
    'https://www.google.com/amp/s/exemple.org/article?id=7',
    'https://exemple-org.cdn.ampproject.org/c/s/exemple.org/article?id=7',
  ]) assert.equal(normUrl(u), canon, u);
});

test('étape 2 : ce qui distingue vraiment deux pages est conservé', () => {
  assert.notEqual(normUrl('https://exemple.org:8443/a'), normUrl('https://exemple.org/a'), 'port non standard (DUEL-016)');
  assert.equal(normUrl('http://exemple.org:80/a'), normUrl('https://exemple.org/a'));
  assert.notEqual(normUrl('https://exemple.org/a?id=1'), normUrl('https://exemple.org/a?id=2'));
  assert.equal(normUrl('https://exemple.org/a?b=2&a=1'), normUrl('https://exemple.org/a?a=1&b=2'), 'ordre des paramètres');
  assert.notEqual(normUrl('https://exemple.org/amplitude'), normUrl('https://exemple.org'), '« amp » seulement en segment final');
  assert.equal(normUrl('pas une url'), null);
});

test('étape 2 : deux agents citant la même page sous deux formes → une seule source, vérifiée une fois', async () => {
  let events = [];
  for (const [agent, url] of [['claude', 'https://www.exemple.org/page?utm_medium=mail'], ['gpt', 'http://exemple.org/page/amp']]) {
    const ing = new Ingest(fold(events), {etape: 'analyse-1', agent, modele: 'm'});
    ing.addContributions([contribution('a1', [S(url, CITATION)])]);
    events = events.concat(ing.events);
  }
  const reg = fold(events);
  assert.equal(Object.keys(reg.sources).length, 1);
  assert.equal(Object.keys(reg.preuves).length, 2, 'chaque agent garde sa preuve');
  const fetched = [];
  const fetchImpl = async (url) => { fetched.push(url); return new Response(PAGE, {status: 200, headers: {'content-type': 'text/html'}}); };
  const {events: v} = await verifySources(reg, {fetchImpl});
  assert.equal(fetched.length, 1, 'une seule lecture réseau');
  assert.deepEqual(v.filter((e) => e.type === 'verification.preuve').map((e) => e.extrait), ['trouve', 'trouve']);
});

function registreUneSource(url = 'https://exemple.org/page') {
  const ing = new Ingest(fold([]), {etape: 'analyse-1', agent: 'claude', modele: 'm'});
  ing.addContributions([contribution('a1', [S(url, CITATION)])]);
  return fold(ing.events);
}

test('étape 3 : un deuxième passage ne fait aucun appel réseau', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duel-cache-'));
  let appels = 0;
  const fetchImpl = async () => { appels += 1; return new Response(PAGE, {status: 200, headers: {'content-type': 'text/html'}}); };
  const cache = pageCache({dir});
  const r1 = await verifySources(registreUneSource(), {fetchImpl, cache});
  const r2 = await verifySources(registreUneSource(), {fetchImpl, cache});
  assert.equal(appels, 1);
  assert.equal(cache.stats.hits, 1);
  const v2 = r2.events.find((e) => e.type === 'verification.source');
  assert.ok(v2.depuis_cache, 'la lecture depuis le cache est tracée');
  assert.equal(r1.events.find((e) => e.type === 'verification.preuve').extrait, r2.events.find((e) => e.type === 'verification.preuve').extrait);
  assert.equal(readdirSync(join(dir, 'pages')).length, 1);
});

test('étape 3 : une entrée expirée est relue sur le réseau', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duel-cache-'));
  let t = Date.parse('2026-11-01T00:00:00Z');
  const cache = pageCache({dir, ttlDays: 7, now: () => t});
  let appels = 0;
  const fetchImpl = async () => { appels += 1; return new Response(PAGE, {status: 200, headers: {'content-type': 'text/html'}}); };
  await verifySources(registreUneSource(), {fetchImpl, cache});
  t += 8 * 86400_000;
  await verifySources(registreUneSource(), {fetchImpl, cache});
  assert.equal(appels, 2);
  assert.equal(cache.stats.expired, 1);
});

test('étape 3 : une entrée corrompue ou falsifiée est ignorée', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duel-cache-'));
  const cache = pageCache({dir});
  const fetchImpl = async () => new Response(PAGE, {status: 200, headers: {'content-type': 'text/html'}});
  await verifySources(registreUneSource(), {fetchImpl, cache});
  const f = join(dir, 'pages', readdirSync(join(dir, 'pages'))[0]);
  writeFileSync(f, '{pas du json');
  assert.equal(cache.get('https://exemple.org/page'), null);
  // Texte modifié sans mettre à jour l'empreinte : refusé.
  cache.set('https://exemple.org/page', {statut: 'accessible', texte: 'original'});
  const e = JSON.parse(readFileSync(f, 'utf8'));
  writeFileSync(f, JSON.stringify({...e, texte: `${e.texte} ${CITATION}`}));
  assert.equal(cache.get('https://exemple.org/page'), null);
  assert.equal(cache.stats.corrupt, 2);
});

test('étape 3 : seules les pages lues avec succès sont gardées', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duel-cache-'));
  const cache = pageCache({dir});
  let appels = 0;
  const fetchImpl = async () => { appels += 1; return new Response('', {status: 503, headers: {'content-type': 'text/html'}}); };
  await verifySources(registreUneSource(), {fetchImpl, cache});
  await verifySources(registreUneSource(), {fetchImpl, cache});
  assert.equal(appels, 2, 'une page inaccessible est retentée');
  assert.equal(cache.stats.writes, 0);
});
