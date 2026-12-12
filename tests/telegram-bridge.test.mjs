// Pont Telegram → Runner : événements Telegram FICTIFS, Runner simulé réel (HTTP local). Aucun jeton, aucun appel IA, aucun réseau externe.
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Runner} from '../src/runner.mjs';
import {createRunnerServer} from '../src/runner-http.mjs';
import {BANDEAU_REPLAY, Bridge, RunnerClient, MAX_TG} from '../src/telegram-bridge.mjs';
import {pidAlive} from '../src/store.mjs';
import {ROOT} from '../src/util.mjs';
import {FAUX} from './fixtures/faux-secrets.mjs';

const JETON = 'jeton-runner-fictif-0123456789abcdef', CHAT = '4242';
const attendre = async (fn, ms = 20000) => {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('délai d\'attente dépassé'); await new Promise((r) => setTimeout(r, 50)); }
};
const LENT = [process.execPath, join(ROOT, 'tests', 'fixtures', 'duel-lent.mjs')];

async function monde({duelCmd, maxEnAttente, jeton = JETON, stateFile = null, d = mkdtempSync(join(tmpdir(), 'duel-tg-')), fetchImpl} = {}) {
  const r = new Runner({dir: join(d, 'r'), runsDir: join(d, 'runs'), pollMs: 50, ...(duelCmd ? {duelCmd} : {}), secrets: [JETON]});
  const srv = createRunnerServer(r, {token: JETON, chatIds: [CHAT]});
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const envoyes = [], appels = {n: 0};
  const f = fetchImpl ?? ((...a) => { appels.n++; return fetch(...a); });
  const client = new RunnerClient({base: `http://127.0.0.1:${srv.address().port}`, token: jeton, fetch: f});
  const b = new Bridge({client, chatIds: [CHAT], send: async (chat, t) => { envoyes.push({chat, t}); }, stateFile, replayDir: join(d, 'runs'), maxEnAttente});
  let uid = 100;
  const dit = (texte, chat = CHAT, extra = {}) => b.handle({update_id: extra.uid ?? ++uid, message: {chat: {id: Number(chat), type: 'private'}, text: texte}});
  const derniere = () => envoyes.at(-1)?.t ?? '';
  const id = () => /DUEL préparé : (\S+)/.exec(envoyes.map((e) => e.t).join('\n'))?.[1];
  return {r, srv, b, dit, envoyes, derniere, id, appels, d, fin: () => { srv.close(); r.stop(); }};
}

test('parcours complet : création, approbation humaine, suivi, notification de fin unique, rapport', async () => {
  const m = await monde();
  try {
    await m.dit('/duel Un draw est-il plus long qu\'un fade ?');
    const id = m.id();
    assert.ok(id, m.derniere());
    assert.match(m.derniere(), /Rien n'est lancé/);
    await new Promise((x) => setTimeout(x, 300));
    assert.equal(m.r.get(id).statut, 'en-attente-approbation', 'rien ne part sans /ok');
    assert.equal(await m.b.notifier(), 0, 'pas de notification avant la fin');
    await m.dit('/rapport'); assert.match(m.derniere(), /Action impossible/); // 409 : pas terminé
    await m.dit('/ok');                                                       // un seul DUEL en attente : résolu sans id
    assert.match(m.derniere(), /Approuvé/);
    await attendre(() => m.r.get(id).statut === 'termine');
    await m.dit('/suivi'); assert.match(m.derniere(), /terminé[\s\S]*Étapes : \d+\/\d+/);
    assert.equal(await m.b.notifier(), 1);
    assert.match(m.derniere(), /terminé[\s\S]*\/rapport/);
    assert.equal(await m.b.notifier(), 0, 'notification de fin envoyée une seule fois');
    const n0 = m.envoyes.length;
    await m.dit(`/rapport ${id}`);
    assert.match(m.envoyes[n0].t, /^# DUEL/, 'premier message = début du rapport');
    await m.dit('/duels'); assert.match(m.derniere(), new RegExp(id));
    assert.equal(m.appels.n > 0, true);
  } finally { m.fin(); }
});

test('sécurité d\'accès : chat inconnu, groupe, texte absent ; aucune réponse et aucune tâche créée', async () => {
  const m = await monde();
  try {
    assert.equal(await m.dit('/duel Intrus ?', '999'), false);
    assert.equal(await m.b.handle({update_id: 1, message: {chat: {id: Number(CHAT), type: 'group'}, text: '/duel Groupe ?'}}), false);
    assert.equal(await m.b.handle({update_id: 2, message: {chat: {id: Number(CHAT), type: 'private'}}}), false);
    assert.equal(await m.b.handle({update_id: 3}), false);
    assert.equal(m.envoyes.length, 0);
    assert.equal(m.r.list().length, 0);
  } finally { m.fin(); }
});

test('rejeu d\'un update_id et redémarrage du pont : aucun doublon de tâche', async () => {
  const d = mkdtempSync(join(tmpdir(), 'duel-tg-')), stateFile = join(d, 'pont.json');
  const m = await monde({d, stateFile});
  try {
    await m.dit('/duel Question unique ?', CHAT, {uid: 7});
    const n = m.envoyes.length;
    assert.equal(await m.dit('/duel Question unique ?', CHAT, {uid: 7}), false, 'même update_id ignoré');
    const b2 = new Bridge({client: m.b.client, chatIds: [CHAT], send: async () => {}, stateFile});
    assert.equal(await b2.handle({update_id: 7, message: {chat: {id: Number(CHAT), type: 'private'}, text: '/duel Question unique ?'}}), false, 'mémorisé après redémarrage');
    assert.equal(m.envoyes.length, n);
    assert.equal(m.r.list().length, 1);
  } finally { m.fin(); }
});

test('concurrence : rafale de demandes, plafond d\'attente, /ok ambigu, un seul duel actif', async () => {
  const m = await monde({duelCmd: LENT, maxEnAttente: 2});
  process.env.GC_PID_FILE = join(m.d, 'gc.pid');
  try {
    await Promise.all(['/duel Première ?', '/duel Deuxième ?', '/duel Troisième ?'].map((t) => m.dit(t)));
    assert.equal(m.r.list().length, 2, 'la troisième demande est refusée');
    assert.ok(m.envoyes.some((e) => /Déjà 2 DUEL en attente/.test(e.t)));
    await m.dit('/ok'); assert.match(m.derniere(), /Précisez l'identifiant/, 'ambigu : jamais d\'approbation implicite');
    assert.ok(m.r.list().every((j) => j.statut === 'en-attente-approbation'));
    const [a, b] = m.r.list().map((j) => j.id);
    await m.dit(`/ok ${a}`); await m.dit(`/ok ${b}`);
    await attendre(() => m.r.get(a).statut === 'en-cours');
    assert.equal(m.r.get(b).statut, 'en-file', 'second duel en file, jamais en parallèle');
    await m.dit('/duel Quatrième pendant l\'exécution ?');
    assert.match(m.derniere(), /déjà en cours/);
    await m.dit(`/annuler ${a}`); await m.dit(`/annuler ${b}`);
    await attendre(() => ['annule'].includes(m.r.get(a).statut) && m.r.get(b).statut === 'annule');
  } finally { m.fin(); }
});

test('annulation depuis le chat : arbre de processus tué, une seule notification', async () => {
  const m = await monde({duelCmd: LENT});
  const f = join(m.d, 'gc.pid'); process.env.GC_PID_FILE = f;
  try {
    await m.dit('/duel Duel à annuler ?'); const id = m.id();
    await m.dit(`/ok ${id}`);
    await attendre(() => existsSync(f));
    const pid = m.r.load(id).pid;
    await m.dit(`/annuler ${id}`); assert.match(m.derniere(), /Annulé/);
    assert.equal(m.r.get(id).statut, 'annule');
    await attendre(() => !pidAlive(pid), 5000);
    assert.equal(await m.b.notifier(), 0, 'annulation demandée par l\'utilisateur : pas de notification redondante');
    await m.dit(`/ok ${id}`); assert.match(m.derniere(), /Action impossible/);
  } finally { m.fin(); }
});

test('erreurs : Runner injoignable, jeton refusé, secret refusé, identifiants invalides, commande inconnue', async () => {
  const m = await monde();
  try {
    await m.dit(`/duel ma clé ${FAUX.cle}`); assert.match(m.derniere(), /Refusé/); assert.ok(!m.derniere().includes(FAUX.cle));
    assert.equal(m.r.list().length, 0);
    await m.dit('/suivi ../../etc'); assert.match(m.derniere(), /Aucun DUEL à suivre/);
    await m.dit('/rapport zzzzzz-inconnu'); assert.match(m.derniere(), /introuvable/);
    await m.dit('/nimporte'); assert.match(m.derniere(), /Commande inconnue/);
    await m.dit('/duel'); assert.match(m.derniere(), /Usage/);
  } finally { m.fin(); }
  const mauvais = await monde({jeton: 'autre-jeton-fictif-0123456789abcdef'});
  try { await mauvais.dit('/duel Test ?'); assert.match(mauvais.derniere(), /Accès au Runner refusé/); } finally { mauvais.fin(); }
  const mort = await monde({fetchImpl: () => Promise.reject(new Error('ECONNREFUSED'))});
  try {
    await mort.dit('/duel Test ?'); assert.match(mort.derniere(), /injoignable/);
    assert.equal(await mort.b.notifier(), 0, 'la notification n\'échoue pas bruyamment');
  } finally { mort.fin(); }
});

test('messages : jamais plus de 4096 caractères, texte brut, secrets masqués', async () => {
  const m = await monde();
  try {
    await m.dit('/duel Rapport long ?'); const id = m.id(); await m.dit(`/ok ${id}`);
    await attendre(() => m.r.get(id).statut === 'termine');
    const run = m.r.run(id);
    run.write('rapport.md', `# DUEL \`${id}\`\n\n${'ligne de rapport. '.repeat(1500)}\nfuite ${FAUX.cle}\n`);
    m.envoyes.length = 0;
    await m.dit(`/rapport ${id}`);
    assert.ok(m.envoyes.length >= 2 && m.envoyes.length <= 3);
    for (const e of m.envoyes) assert.ok(e.t.length <= MAX_TG + 120);
    assert.match(m.envoyes.at(-1).t, /tronquée/);
  } finally { m.fin(); }
});

test('REPLAY : rapport archivé rejoué avec bandeau, sans appel du Runner ni du moteur ; chemins hostiles refusés', async () => {
  const m = await monde();
  try {
    const archive = join(m.d, 'runs', 'demo-archive-001'); mkdirSync(archive, {recursive: true});
    writeFileSync(join(archive, 'rapport.md'), `# DUEL \`demo-archive-001\`\n\n${'Contenu archivé de démonstration. '.repeat(5)}\nclé ${FAUX.cle}\n`);
    const avant = m.appels.n, taches = m.r.list().length;
    await m.dit('/replay demo-archive-001');
    const txt = m.envoyes.map((e) => e.t).join('\n');
    assert.ok(txt.startsWith(BANDEAU_REPLAY) && txt.trimEnd().endsWith(BANDEAU_REPLAY), 'bandeau en tête et en queue');
    assert.match(txt, /Aucun appel IA/);
    assert.ok(!txt.includes(FAUX.cle), 'secrets masqués aussi en REPLAY');
    assert.equal(m.appels.n, avant, 'aucun appel au Runner');
    assert.equal(m.r.list().length, taches, 'aucune tâche créée');
    for (const hostile of ['../../config', '..\\..\\config.json', 'inexistant-xyz', 'a/b']) {
      m.envoyes.length = 0; await m.dit(`/replay ${hostile}`);
      assert.match(m.derniere(), /introuvable/, hostile);
    }
  } finally { m.fin(); }
});
