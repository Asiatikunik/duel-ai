// Sécurisation du Runner : identité des processus (PID réutilisés) et filtrage des secrets. Aucun appel réel, secrets fictifs.
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Runner, killTree} from '../src/runner.mjs';
import {createRunnerServer} from '../src/runner-http.mjs';
import {identify, verify} from '../src/procid.mjs';
import {pidAlive} from '../src/store.mjs';
import {ROOT, redact} from '../src/util.mjs';
import {FAUX} from './fixtures/faux-secrets.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'duel-sec-'));
const attendre = async (fn, ms = 20000) => {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('délai d\'attente dépassé');
    await new Promise((r) => setTimeout(r, 50));
  }
};
const LENT = [process.execPath, join(ROOT, 'tests', 'fixtures', 'duel-lent.mjs')];
const FUITE = [process.execPath, join(ROOT, 'tests', 'fixtures', 'duel-fuite.mjs')];
const optsDe = (d) => ({dir: join(d, 'r'), runsDir: join(d, 'runs'), pollMs: 50});

// Lance un job qui bloque, abandonne le Runner (panne brutale) et renvoie ce qu'il faut pour un redémarrage.
async function orphelin() {
  const d = tmp(), f = join(d, 'gc.pid');
  process.env.GC_PID_FILE = f;
  const r1 = new Runner({...optsDe(d), duelCmd: LENT});
  const j = r1.submit({question: 'Orphelin de test ?'});
  r1.approve(j.id);
  await attendre(() => existsSync(f));
  const pid = r1.load(j.id).pid;
  r1.children.get(j.id).child.removeAllListeners();
  r1.children.clear();
  return {d, id: j.id, pid, gc: Number(readFileSync(f, 'utf8')), r1};
}
const modifier = (r, id, fn) => { const j = r.load(id); fn(j); writeFileSync(r.jobFile(id), JSON.stringify(j)); };
const nettoyer = (o) => { killTree(o.pid); };

test('identité : identique, absent, différent (PID réutilisé), incertain', async () => {
  const o = await orphelin();
  try {
    const job = o.r1.load(o.id);
    assert.ok(job.identite?.start, 'empreinte enregistrée au lancement');
    assert.equal(verify(o.pid, job.identite, o.id), 'identique');
    assert.equal(verify(o.pid, {...job.identite, start: 'autre-instant'}, o.id), 'different');
    assert.equal(verify(o.pid, job.identite, 'r-autre-tache'), 'different', 'même PID et même instant mais autre tâche');
    assert.equal(verify(o.pid, undefined, o.id), 'incertain', 'aucune empreinte enregistrée');
    assert.equal(identify(2 ** 22 - 3), null);
  } finally { nettoyer(o); }
  await attendre(() => !pidAlive(o.pid), 5000);
  assert.equal(verify(o.pid, {start: 'x'}, o.id), 'absent');
});

test('PID réutilisé après redémarrage : le processus étranger n\'est ni adopté ni tué', async () => {
  const o = await orphelin();
  try {
    modifier(o.r1, o.id, (j) => { j.identite = {...j.identite, start: 'instant-d-un-autre-processus'}; });
    const r2 = new Runner({...optsDe(o.d), duelCmd: LENT});
    r2.recover();
    assert.equal(r2.get(o.id).statut, 'interrompu', 'tâche réglée d\'après le journal, pas adoptée');
    assert.equal(r2.get(o.id).orphelin, false);
    assert.equal(r2.actif(), null);
    assert.ok(pidAlive(o.pid), 'le processus portant ce PID n\'a pas été tué');
  } finally { nettoyer(o); }
});

test('annulation avec PID réutilisé : tâche annulée, processus étranger intact', async () => {
  const o = await orphelin();
  try {
    const r2 = new Runner({...optsDe(o.d), duelCmd: LENT});
    r2.recover();
    assert.equal(r2.get(o.id).orphelin, true);
    modifier(r2, o.id, (j) => { j.identite = {...j.identite, start: 'autre'}; }); // le PID « change de propriétaire » entre-temps
    const v = await r2.cancel(o.id);
    assert.equal(v.statut, 'annule');
    assert.match(v.raison, /aucun processus tué/);
    assert.ok(pidAlive(o.pid), 'processus étranger intact');
  } finally { nettoyer(o); }
});

test('identité incertaine : jamais de kill, la tâche reste active et l\'annulation est refusée', async () => {
  const o = await orphelin();
  try {
    modifier(o.r1, o.id, (j) => { delete j.identite; }); // ancienne tâche sans empreinte
    const r2 = new Runner({...optsDe(o.d), duelCmd: LENT});
    r2.recover();
    const v = r2.get(o.id);
    assert.equal(v.statut, 'en-cours');
    assert.equal(v.identite_incertaine, true);
    assert.equal(r2.actif()?.id, o.id, 'compte comme exécution active (aucune concurrence)');
    await assert.rejects(() => r2.cancel(o.id), /non vérifiable/);
    assert.ok(pidAlive(o.pid) && pidAlive(o.gc), 'rien n\'a été tué');
    assert.equal(r2.load(o.id).pid, o.pid);
    assert.equal('pid' in v && 'identite' in v, false, 'ni pid ni ligne de commande dans la vue publique');
  } finally { nettoyer(o); }
});

test('orphelin d\'identité vérifiée : annulation tue bien l\'arbre (régression)', async () => {
  const o = await orphelin();
  const r2 = new Runner({...optsDe(o.d), duelCmd: LENT});
  r2.recover();
  assert.equal((await r2.cancel(o.id)).statut, 'annule');
  await attendre(() => !pidAlive(o.pid) && !pidAlive(o.gc), 5000);
});

test('redact : motifs fictifs masqués, texte ordinaire intact', () => {
  const sec = [FAUX.cle, FAUX.gh, FAUX.bearer, 'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY3.c2lnbmF0dXJl', ['-----BEGIN ', '\nABC\n-----END '].join('PRIVATE KEY-----') + 'PRIVATE KEY-----', 'AIza' + 'B'.repeat(30)];
  for (const s of sec) assert.ok(!redact(`avant ${s} après`).includes(s.slice(8, 24)), s.slice(0, 12));
  assert.ok(!redact(FAUX.affect).includes('fake-value-123456'));
  assert.ok(!redact('password: hunter22222').includes('hunter22222'));
  assert.ok(!redact('le jeton Runner-secret-abcdef est ici', ['Runner-secret-abcdef']).includes('Runner-secret'));
  const normal = 'Un draw est-il plus long qu\'un fade ? Voir https://exemple.org/page et la section 3.2 (token ring, 12 appels).';
  assert.equal(redact(normal), normal);
});

test('fuites par stdout, stderr, état moteur et messages : rien en clair dans le disque du Runner ni en HTTP', async () => {
  const d = tmp();
  const jeton = 'jeton-runner-fictif-0123456789abcdef';
  const r = new Runner({...optsDe(d), duelCmd: FUITE, secrets: [jeton]});
  const srv = createRunnerServer(r, {token: jeton, chatIds: ['1']});
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const h = {authorization: `Bearer ${jeton}`, 'x-chat-id': '1', 'content-type': 'application/json'};
  const appel = async (m, p, b) => { const x = await fetch(base + p, {method: m, headers: h, body: b ? JSON.stringify(b) : undefined}); return {code: x.status, texte: await x.text()}; };
  try {
    const c = JSON.parse((await appel('POST', '/duel', {question: 'Fuite de test ?'})).texte);
    await appel('POST', `/duel/${c.id}/approve`, {});
    const fini = await attendre(() => r.load(c.id).statut === 'erreur' && r.load(c.id));
    await attendre(() => !existsSync(join(r.jobsDir, `${c.id}.raw`)), 5000); // brut supprimé après exécution
    const secrets = [FAUX.cle, FAUX.gh, 'fakeBearerValue0123456789', 'fake-value-123456', jeton];
    const tout = [JSON.stringify(fini), readFileSync(join(r.jobsDir, `${c.id}.log`), 'utf8'), (await appel('GET', `/duel/${c.id}`)).texte, (await appel('GET', '/duels')).texte];
    for (const t of tout) for (const s of secrets) assert.ok(!t.includes(s), `fuite de « ${s.slice(0, 10)}… »`);
    assert.match(fini.raison, /SECRET-MASQUÉ/, 'raison conservée mais masquée');
    assert.deepEqual(readdirSync(r.jobsDir).filter((f) => f.endsWith('.raw') || f.endsWith('.question.txt')), [], 'aucun fichier temporaire résiduel');

    // Rapport contenant un secret fictif : masqué à la restitution HTTP.
    process.env.FUITE_MODE = 'rapport';
    const c2 = JSON.parse((await appel('POST', '/duel', {question: 'Fuite par le rapport ?'})).texte);
    await appel('POST', `/duel/${c2.id}/approve`, {});
    await attendre(() => r.load(c2.id).statut === 'termine');
    const rap = await appel('GET', `/duel/${c2.id}/rapport`);
    assert.equal(rap.code, 200);
    for (const s of secrets) assert.ok(!rap.texte.includes(s), 'rapport servi sans secret');
    assert.match(rap.texte, /SECRET-MASQUÉ/);
    // Message d'erreur HTTP : aucune fuite non plus.
    const e = await appel('POST', '/duel', {question: `ma clé ${FAUX.cle}`});
    assert.equal(e.code, 422);
    assert.ok(!e.texte.includes(FAUX.cle));
  } finally { delete process.env.FUITE_MODE; srv.close(); r.stop(); }
});
