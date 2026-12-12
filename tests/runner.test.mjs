// Tests [simulé] et [local] du DUEL Runner V0 : aucun appel à un modèle, aucun accès Internet, aucun identifiant.
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Runner, killTree} from '../src/runner.mjs';
import {createRunnerServer} from '../src/runner-http.mjs';
import {pidAlive} from '../src/store.mjs';
import {ROOT} from '../src/util.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'duel-runner-'));
const mk = (extra = {}) => { const d = tmp(); return new Runner({dir: join(d, 'r'), runsDir: join(d, 'runs'), pollMs: 50, ...extra}); };
const attendre = async (fn, ms = 20000) => {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('délai d\'attente dépassé');
    await new Promise((r) => setTimeout(r, 50));
  }
};
const FINIS = ['termine', 'termine-avec-reserves', 'erreur', 'annule', 'timeout', 'pause', 'interrompu'];
const fini = (r, id) => attendre(() => FINIS.includes(r.get(id).statut) && r.get(id));
const LENT = [process.execPath, join(ROOT, 'tests', 'fixtures', 'duel-lent.mjs')];
const VRAI = [process.execPath, join(ROOT, 'duel.mjs')];
const gcFile = () => { const f = join(tmp(), 'gc.pid'); process.env.GC_PID_FILE = f; return f; };
const lirePid = async (f) => Number(await attendre(() => existsSync(f) && readFileSync(f, 'utf8') || null));

test('nominal : soumission, approbation humaine, exécution simulée, rapport et mesures', async () => {
  const r = mk();
  const j = r.submit({question: 'Un draw est-il plus long qu\'un fade ?', mode: 'quick'});
  assert.equal(j.statut, 'en-attente-approbation');
  await new Promise((x) => setTimeout(x, 300));
  assert.equal(r.get(j.id).statut, 'en-attente-approbation', 'rien ne part sans approbation');
  assert.equal(r.load(j.id).pid, null);
  assert.throws(() => r.report(j.id), /indisponible/);
  r.approve(j.id, {par: 'test'});
  const f = await fini(r, j.id);
  assert.equal(f.statut, 'termine', JSON.stringify(f));
  assert.equal(f.progression.etapes_terminees.length, f.progression.etapes_total);
  assert.ok(f.progression.appels <= f.progression.plafond_appels);
  const rap = r.report(j.id);
  assert.ok(rap.rapport_md.startsWith('# DUEL'));
  assert.equal(rap.mesures_etat, 'ok');
  assert.equal(r.get(j.id).approuve_par, 'test');
});

test('entrées refusées : vide, trop longue, mode inconnu, secret', () => {
  const r = mk({maxQuestionChars: 60});
  assert.throws(() => r.submit({question: '  '}), /vide/);
  assert.throws(() => r.submit({question: 'x'.repeat(61)}), /limitée/);
  assert.throws(() => r.submit({question: 'ok ?', mode: 'turbo'}), /mode/);
  assert.throws(() => r.submit({question: ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-')}), /sensible/);
  assert.equal(r.list().length, 0);
});

test('doublons : même question ouverte ou même clé d\'idempotence', () => {
  const r = mk();
  const a = r.submit({question: 'Question A ?', mode: 'quick'});
  const b = r.submit({question: 'Question A ?', mode: 'quick'});
  assert.equal(b.id, a.id);
  assert.equal(b.doublon, true);
  assert.notEqual(r.submit({question: 'Question A ?', mode: 'standard'}).id, a.id, 'mode différent : pas un doublon');
  const d = r.submit({question: 'Autre texte ?', cle: 'k1'});
  assert.equal(r.submit({question: 'Texte différent encore ?', cle: 'k1'}).id, d.id);
  assert.equal(r.list().length, 3);
});

test('une seule exécution simultanée : la seconde attend (file) puis passe', async () => {
  const f = gcFile();
  const r = mk({duelCmd: LENT});
  const a = r.submit({question: 'Première ?'}), b = r.submit({question: 'Seconde ?'});
  r.approve(a.id); r.approve(b.id);
  await lirePid(f);
  assert.equal(r.get(a.id).statut, 'en-cours');
  assert.equal(r.get(b.id).statut, 'en-file');
  assert.equal(r.list().filter((j) => j.statut === 'en-cours').length, 1);
  rmSync(f);
  await r.cancel(a.id);
  await attendre(() => r.get(b.id).statut === 'en-cours');
  await r.cancel(b.id);
});

test('annulation : le processus enfant ET le petit-enfant sont tués', async () => {
  const f = gcFile();
  const r = mk({duelCmd: LENT});
  const j = r.submit({question: 'À annuler ?'});
  r.approve(j.id);
  const gcPid = await lirePid(f);
  const pid = r.load(j.id).pid;
  assert.ok(pidAlive(pid) && pidAlive(gcPid));
  assert.equal((await r.cancel(j.id)).statut, 'annule');
  await attendre(() => !pidAlive(pid) && !pidAlive(gcPid), 5000);
  assert.equal((await r.cancel(j.id)).deja_termine, true, 'annulation idempotente');
});

test('annulation avant exécution puis approbation refusée', async () => {
  const r = mk();
  const j = r.submit({question: 'Jamais lancée ?'});
  assert.equal((await r.cancel(j.id)).statut, 'annule');
  assert.throws(() => r.approve(j.id), /impossible/);
});

test('timeout : arbre tué, état « timeout », reprise possible', async () => {
  const f = gcFile();
  const r = mk({duelCmd: LENT, timeoutSec: {quick: 1, standard: 1, deep: 1}});
  const j = r.submit({question: 'Trop lente ?'});
  r.approve(j.id);
  const gcPid = await lirePid(f);
  assert.equal((await fini(r, j.id)).statut, 'timeout');
  await attendre(() => !pidAlive(gcPid), 5000);
  r.timeoutSec = {quick: 3600};
  r.duelCmd = VRAI;
  r.resume(j.id);
  assert.equal((await fini(r, j.id)).statut, 'termine', 'reprise : le vrai moteur termine');
});

test('échec partiel : quota → pause puis reprise ; panne dure → erreur sans rapport', async () => {
  const q = mk({fake: {claude: {fail: {synthese: 'quota'}}, gpt: {fail: {synthese: 'quota'}}}});
  const a = q.submit({question: 'Quota ?'});
  q.approve(a.id);
  const fa = await fini(q, a.id);
  assert.equal(fa.statut, 'pause', JSON.stringify(fa));
  assert.ok(fa.raison);
  assert.throws(() => q.report(a.id), /indisponible/);
  assert.throws(() => q.resume(a.id), /après/, 'quota non levé : reprise refusée sans demande explicite');
  q.fake = {}; // quota levé
  q.resume(a.id, {maintenant: true});
  assert.equal((await fini(q, a.id)).statut, 'termine');

  const e = mk({fake: {claude: {fail: {analyse: 'erreur'}}, gpt: {fail: {analyse: 'erreur'}}}});
  const b = e.submit({question: 'Panne ?'});
  e.approve(b.id);
  assert.notEqual((await fini(e, b.id)).statut, 'termine', 'panne dure : jamais de succès');
  assert.throws(() => e.report(b.id), /indisponible/);
});

test('rapport absent ou invalide : jamais de succès sans preuve (AL-0016)', async () => {
  const r = mk();
  const j = r.submit({question: 'Rapport ?'});
  r.approve(j.id);
  await fini(r, j.id);
  const run = r.run(j.id);
  const bon = run.read('rapport.md');
  writeFileSync(run.path('rapport.md'), 'vide');
  assert.throws(() => r.report(j.id), /rapport_invalide/);
  rmSync(run.path('rapport.md'));
  assert.throws(() => r.report(j.id), /rapport_absent/);
  writeFileSync(run.path('rapport.md'), bon);
  writeFileSync(run.path('mesures.json'), '{pas du json');
  const rep = r.report(j.id);
  assert.equal(rep.mesures_etat, 'invalides');
  assert.equal(rep.mesures, null);
  // Moteur qui sort en 0 sans rapport : erreur, pas succès.
  const r2 = mk({duelCmd: [process.execPath, join(ROOT, 'tests', 'fixtures', 'duel-sans-rapport.mjs')]});
  const k = r2.submit({question: 'Sans rapport ?'});
  r2.approve(k.id);
  const fk = await fini(r2, k.id);
  assert.equal(fk.statut, 'erreur');
  assert.match(fk.raison, /rapport/);
});

test('redémarrage : orphelin vivant adopté (compte comme actif) ; processus mort → interrompu puis reprise', async () => {
  const f = gcFile();
  const d = tmp();
  const opts = {dir: join(d, 'r'), runsDir: join(d, 'runs'), pollMs: 50};
  const r1 = new Runner({...opts, duelCmd: LENT});
  const j = r1.submit({question: 'Redémarrage ?'});
  r1.approve(j.id);
  await lirePid(f);
  const pid = r1.load(j.id).pid;
  // Panne brutale de r1 : on l'abandonne (l'enfant détaché survit sous Linux ; sous Windows il survit aussi, sans tuer r1).
  const h = r1.children.get(j.id);
  h.child.removeAllListeners();
  r1.children.clear();
  const r2 = new Runner({...opts, duelCmd: LENT});
  r2.recover();
  assert.equal(r2.get(j.id).orphelin, true);
  assert.equal(r2.actif()?.id, j.id, 'l\'orphelin vivant compte comme exécution active');
  const k = r2.submit({question: 'Doit attendre ?'});
  r2.approve(k.id);
  assert.equal(r2.get(k.id).statut, 'en-file');
  await r2.cancel(j.id); // tue l'orphelin adopté
  await attendre(() => !pidAlive(pid), 5000);
  assert.equal(r2.get(j.id).statut, 'annule');
  await r2.cancel(k.id);

  rmSync(f, {force: true});
  const j3 = r2.submit({question: 'Interrompue ?'});
  r2.approve(j3.id);
  await lirePid(f);
  const p3 = r2.load(j3.id).pid;
  const h3 = r2.children.get(j3.id);
  h3.child.removeAllListeners();
  r2.children.clear();
  killTree(p3); // mort sans fin propre
  await attendre(() => !pidAlive(p3), 5000);
  const r3 = new Runner({...opts, duelCmd: VRAI});
  r3.recover();
  assert.equal(r3.get(j3.id).statut, 'interrompu');
  r3.resume(j3.id);
  assert.equal((await fini(r3, j3.id)).statut, 'termine');
});

test('plafond de duels par jour', async () => {
  const r = mk({maxParJour: 1});
  const a = r.submit({question: 'Un ?'}), b = r.submit({question: 'Deux ?'});
  r.approve(a.id);
  assert.throws(() => r.approve(b.id), /plafond/);
  await fini(r, a.id);
});

test('HTTP : jeton, chat_id, routes, corps trop gros, aucune fuite de jeton', async () => {
  const r = mk();
  const TOKEN = ['jeton', 'de', 'test', '0123456789', 'abcdef'].join('-');
  assert.throws(() => createRunnerServer(r, {token: 'court', chatIds: ['1']}), /jeton/);
  assert.throws(() => createRunnerServer(r, {token: TOKEN, chatIds: []}), /chat_id/);
  const srv = createRunnerServer(r, {token: TOKEN, chatIds: ['42']});
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, {body, token = TOKEN, chat = '42', raw} = {}) => {
    const res = await fetch(base + path, {method, headers: {...(token ? {authorization: `Bearer ${token}`} : {}), ...(chat ? {'x-chat-id': chat} : {}), 'content-type': 'application/json'},
      body: raw ?? (body ? JSON.stringify(body) : undefined)});
    return {status: res.status, json: await res.json()};
  };
  try {
    assert.equal((await call('GET', '/sante', {token: null, chat: null})).status, 200);
    assert.equal((await call('GET', '/duels', {token: null})).status, 401);
    assert.equal((await call('GET', '/duels', {token: 'mauvais'})).status, 401);
    assert.equal((await call('GET', '/duels', {chat: '43'})).status, 403);
    assert.equal((await call('GET', '/duels', {chat: null})).status, 403);
    assert.equal((await call('POST', '/duel', {raw: 'x'.repeat(20000)})).status, 413);
    assert.equal((await call('POST', '/duel', {raw: '{pas json'})).status, 400);
    assert.equal((await call('POST', '/duel', {body: {question: '', mode: 'quick'}})).status, 400);
    const c = await call('POST', '/duel', {body: {question: 'Via HTTP ?', mode: 'quick'}});
    assert.equal(c.status, 201);
    const id = c.json.id;
    assert.equal((await call('POST', '/duel', {body: {question: 'Via HTTP ?', mode: 'quick'}})).status, 200, 'doublon rendu, pas recréé');
    assert.equal((await call('GET', `/duel/${id}/rapport`)).status, 409);
    assert.equal((await call('GET', '/duel/inconnu-123')).status, 404);
    assert.equal((await call('GET', '/duel/..%2Fetc')).status, 400);
    assert.equal((await call('POST', `/duel/${id}/approve`, {body: {}})).status, 200);
    await fini(r, id);
    const rep = await call('GET', `/duel/${id}/rapport`);
    assert.equal(rep.status, 200, JSON.stringify([rep.json, r.get(id)]));
    assert.ok(rep.json.rapport_md.startsWith('# DUEL'));
    assert.equal((await call('POST', `/duel/${id}/cancel`)).json.deja_termine, true);
    assert.equal((await call('GET', '/nimporte')).status, 404);
    assert.ok(!readFileSync(join(r.jobsDir, `${id}.log`), 'utf8').includes(TOKEN));
  } finally { srv.close(); }
});
