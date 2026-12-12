// L5 — Complexe v4.1 : critiques étayées, Borda, preuves transmises, trace de l'arbitre, anonymisation. Simulation uniquement.
import assert from 'node:assert/strict';
import test from 'node:test';
import {borda, comparerClassements, tracerArbitrage, verifierCritiques} from '../src/modes/complexe-qualite.mjs';
import {fuitesIdentite, motifsIdentite} from '../src/modes/anonymat.mjs';
import {appelsDe, baseConfig, go} from './helpers-v4.mjs';

const contrib = {gpt: {reponse: 'Le draw est plus stable pour un golfeur débutant sur parcours ouvert.'}, claude: {reponse: 'Le fade offre un contrôle supérieur à l\'approche des drapeaux.'}};
const crit = (cibleReelle, extraits, erreurs = ['e']) => ({cible: 'X', cibleReelle, erreurs, biais: [], hypotheses_fragiles: [], contre_exemples: [], extraits});

test('critiques : extrait retrouvé = étayée ; extrait inventé ou absent = non étayée ; sans contenu = ignorée', () => {
  const v = verifierCritiques([{evaluateur: 'claude', critiques: [
    crit('gpt', [{extrait: 'Le draw est plus stable pour un golfeur débutant', objection: 'o'}]),
    crit('gpt', [{extrait: 'phrase totalement inventée qui ne figure nulle part ici', objection: 'o'}]),
    crit('gpt', []),
    crit('gpt', [], [])]}], contrib);
  assert.equal(v.total, 4); assert.equal(v.etayees, 1); assert.equal(v.non_etayees, 2);
  assert.equal(v.items[3].non_etayee, false);
  assert.match(v.anomalies[0], /non étayée/);
});

const lignes = (spec) => ({classement: spec.map(([c, rang, notes]) => ({contribution: c, rang, nb_evaluateurs: notes.length, notes: notes.map(([e, n]) => ({evaluateur: e, note: n}))}))});
test('Borda : points par évaluateur, divergence avec la moyenne pondérée détectée', () => {
  // x : moyenne haute grâce à un seul 5 ; Borda le classe derrière y (battu par 2 évaluateurs sur 3)
  const agg = lignes([['x', 1, [['e1', 5.0], ['e2', 2.0], ['e3', 2.0]]], ['y', 2, [['e1', 3.0], ['e2', 3.0], ['e3', 3.0]]], ['z', 3, [['e1', 1.0], ['e2', 1.0], ['e3', 1.0]]]]);
  agg.classement[0].score = 3; agg.classement[1].score = 3; // inutile pour Borda
  const b = borda(agg);
  assert.equal(b.lignes[0].contribution, 'y');
  const cmp = comparerClassements(agg, b, {nbParticipants: 4});
  assert.equal(cmp.concordants, false); assert.equal(cmp.divergences.length, 2);
  assert.equal(cmp.significatif, true);
});
test('Borda : 3 participants → jamais présenté comme significatif ; égalités à demi-point', () => {
  const agg = lignes([['a', 1, [['b', 4], ['c', 4]]], ['b', 2, [['a', 4], ['c', 2]]], ['c', 3, [['a', 1], ['b', 1]]]]);
  const b = borda(agg);
  const cmp = comparerClassements(agg, b, {nbParticipants: 3});
  assert.equal(cmp.significatif, false); assert.match(cmp.avertissement, /ne pas présenter ce rang comme significatif/);
  assert.ok(b.lignes.every((l) => l.nb_evaluateurs === 2));
});
test('trace arbitrage : étiquette inconnue signalée ; aucune répartition imposée', () => {
  const t = tracerArbitrage({arguments_retenus: [{origine: 'Contribution A', argument: 'a1', raison: 'r'}, {origine: 'Contribution A', argument: 'a2', raison: 'r'}, {origine: 'Contribution Z', argument: 'a3', raison: 'r'}], arguments_ecartes: [{origine: 'Contribution B', argument: 'b1', raison: 'moins pertinent'}]},
    {labels: {'Contribution A': 'claude', 'Contribution B': 'gpt'}});
  assert.deepEqual(t.distribution_origines, {claude: 2});
  assert.ok(t.anomalies.some((x) => /inconnue/.test(x)));
  assert.equal(t.ecartes[0].origine_reelle, 'gpt');
});
test('anonymisation renforcée : noms de familles locales masqués, fuite résiduelle et signature détectées', () => {
  const motif = motifsIdentite({});
  const masque = JSON.stringify('Qwen et Llama, Ollama, DeepSeek, gpt-oss').replace(motif, '[m]');
  assert.doesNotMatch(masque, /Qwen|Llama|Ollama|DeepSeek/i);
  assert.deepEqual(fuitesIdentite({t: 'rien'}, motif).noms, []);
  const f = fuitesIdentite({t: 'Je suis un modèle entraîné par Qwen'}, motif);
  assert.ok(f.noms.includes('Qwen') && f.signatures);
});

test('Complexe intégré : 7 appels, Borda et positions et trace dans les artefacts et le rapport', async () => {
  const r = await go('complexe', 'Draw ou fade ?');
  assert.equal(r.res.statut, 'termine'); assert.equal(appelsDe(r.adapters).length, 7);
  for (const f of ['critiques-verification', 'classement-borda', 'positions', 'arbitrage-trace', 'preuves-verifiees']) assert.ok(r.run.has(`artefacts/${f}.json`), f);
  const rap = r.run.read('rapport.md');
  assert.match(rap, /Classement de Borda comparé/); assert.match(rap, /Trace de l'arbitrage/); assert.match(rap, /ne pas présenter ce rang comme significatif/);
  assert.equal(r.run.readJson('artefacts/critiques-verification.json').non_etayees, 0);
});
test('Complexe intégré : critiques sans extrait → non étayées signalées ; prompt d\'arbitrage sans consigne d\'équilibrage artificiel', async () => {
  const r = await go('complexe', 'Question.', {fake: {gpt: {critiquesSansExtrait: true}, claude: {critiquesSansExtrait: true}, recherche: {critiquesSansExtrait: true}}});
  assert.equal(r.run.readJson('artefacts/critiques-verification.json').non_etayees, 6);
  assert.match(r.run.read('rapport.md'), /6 non étayée/);
  const arb = appelsDe(r.adapters).find((c) => c.role === 'v4_arbitrage').prompt;
  assert.match(arb, /N'équilibre PAS artificiellement/);
});
test('Complexe intégré : sources de la R1 vérifiées par le code et transmises aux évaluateurs par étiquette, sans nom', async () => {
  const page = `<p>La tour mesure 330 metres de hauteur totale depuis 2022.</p>${'<p>remplissage neutre. </p>'.repeat(60)}`;
  const f = async (u) => (new URL(u).hostname === 'bon.example.org' ? new Response(page, {status: 200, headers: {'content-type': 'text/html'}}) : new Response('', {status: 404}));
  const s = (url) => ({reponse: 'reponse', points_cles: ['p'], incertitudes: [], sources: [{url, titre: 't', extrait: 'La tour mesure 330 metres de hauteur totale'}]});
  const r = await go('complexe', 'Tour ?', {fetchImpl: f, fake: {gpt: {sorties: {v4_reponse: s('https://bon.example.org/t')}}, claude: {sorties: {v4_reponse: s('https://invente.example.org/q')}}}});
  const pv = r.run.readJson('artefacts/preuves-verifiees.json');
  assert.equal(pv.verification_sources, 'effectuee');
  assert.ok(pv.resultats.some((x) => x.extrait_statut === 'trouve') && pv.resultats.some((x) => x.source !== 'accessible'));
  const p = appelsDe(r.adapters).find((c) => c.role === 'v4_critique_eval').prompt;
  assert.match(p, /Preuves déjà vérifiées par le code/);
  assert.match(p, /"Contribution [AB]"/);
  assert.doesNotMatch(p.replace(/https?:\/\/\S+/g, ''), /\b(gpt|claude)\b/i);
});
test('Complexe intégré : plafond de neuf appels conservé, aucun round supplémentaire', async () => {
  const r = await go('complexe', 'Plafond.', {fake: {gpt: {failOnce: {v4_critique_eval: 'erreur'}}}});
  assert.equal(r.res.statut, 'termine');
  assert.ok(appelsDe(r.adapters).length <= 9);
});
