// L7 — banc d'essai : jeu figé, grille, runner SIMULÉ reproductible, juge aveugle. Aucun appel réel ; aucun score de qualité fabriqué.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {agregerBanc, lancerBanc, lire, manifeste, SYSTEMES} from '../bench/bench.mjs';
import {echantillonAudit, inviteJuge, nettoyerReponse, paires, scorePondere, verifierIndependanceJuge} from '../bench/juge.mjs';
import {baseConfig} from './helpers-v4.mjs';

test('jeu de questions : 24 questions, 6 catégories de 4, identifiants uniques, référence ou éléments attendus, pièges documentés', () => {
  const {questions, categories} = lire('questions.json');
  assert.equal(questions.length, 24);
  assert.equal(new Set(questions.map((q) => q.id)).size, 24);
  for (const c of categories) assert.equal(questions.filter((q) => q.categorie === c).length, 4, c);
  for (const q of questions) assert.ok(q.reference || q.elements_attendus?.length, `${q.id} sans référence`);
  for (const q of questions.filter((x) => x.categorie === 'trompeuse')) assert.ok(q.erreur_a_detecter && q.evaluation === 'detection_erreur');
  assert.ok(questions.filter((q) => q.categorie === 'ambigue').every((q) => q.comportement_attendu));
  assert.ok(!JSON.stringify(questions).match(/[\w.+-]+@[\w-]+\.\w+|[A-Za-z]:\\{1,2}Users\b|\/home\//i), 'aucune donnée privée');
});
test('grille figée : 6 critères pondérés, ancres, juge indépendant et aveugle exigés', () => {
  const g = lire('grille.json');
  assert.deepEqual(Object.keys(g.criteres), ['exactitude', 'pertinence', 'qualite_preuves', 'detection_erreurs', 'qualite_argumentative', 'diversite_perspectives']);
  assert.ok(Object.values(g.criteres).every((c) => c.poids > 0 && c.ancres));
  assert.match(g.juge.independance, /famille/); assert.match(g.juge.aveugle, /ni le nom du système/);
});
test('budgets comparables : GPT multi-tentatives et réplicat Council au même nombre d\'appels que Complexe', () => {
  const n = (id) => SYSTEMES.find((s) => s.id === id).appels;
  assert.equal(n('gpt_n'), n('duel_complexe')); assert.equal(n('council_replique'), n('duel_complexe'));
  assert.equal(SYSTEMES.length, 8);
});
test('manifeste déterministe ; modifier une question change l\'empreinte', () => {
  const a = manifeste(), b = manifeste();
  assert.deepEqual(a, b);
  const q = lire('questions.json'); q.questions[0].question += ' ?';
  assert.notEqual(manifeste({questions: q}).empreintes.questions, a.empreintes.questions);
});
test('runner simulé : 8 systèmes × 24 questions, appels nominaux respectés, aucun score, nature simulation, reproductible', async () => {
  const cfg = baseConfig();
  const r1 = await lancerBanc({config: cfg});
  assert.equal(r1.lignes.length, 8 * 24);
  assert.ok(r1.lignes.every((l) => l.nature === 'simulation' && l.donnees_reelles === false && l.scores === null && l.juge === 'non_execute'));
  assert.ok(r1.lignes.every((l) => l.ok), JSON.stringify(r1.lignes.find((l) => !l.ok)));
  for (const s of SYSTEMES) assert.ok(r1.lignes.filter((l) => l.systeme === s.id).every((l) => l.appels_modele === s.appels || (s.famille === 'duel' && l.appels_modele <= s.appels + 1)), s.id);
  const ordre = (r) => r.lignes.filter((l) => l.systeme === 'gpt_seul').map((l) => l.question).join(',');
  assert.equal(ordre(r1), ordre(await lancerBanc({config: cfg, systemes: SYSTEMES.slice(0, 1)})), 'ordre des questions reproductible');
  const ag = agregerBanc(r1.lignes);
  assert.equal(ag.duel_complexe.qualite_moyenne, null); assert.equal(ag.gpt_seul.echecs, 0);
});
test('CLI du banc : --reel refusé (code 3), sans option refusé', () => {
  assert.equal(spawnSync(process.execPath, ['bench/cli.mjs', '--reel'], {encoding: 'utf8'}).status, 3);
  assert.equal(spawnSync(process.execPath, ['bench/cli.mjs'], {encoding: 'utf8'}).status, 1);
});
test('juge : indépendance de famille, nettoyage aveugle, invite avec référence, notation pondérée, paires dans les deux ordres, audit humain', () => {
  assert.equal(verifierIndependanceJuge({famille: 'openai'}, [{nom: 'gpt', famille: 'openai'}, {nom: 'claude', famille: 'anthropic'}]).ok, false);
  assert.equal(verifierIndependanceJuge({famille: 'qwen', fournisseur: 'Alibaba'}, [{famille: 'openai', fournisseur: 'OpenAI'}]).ok, true);
  const brut = `Réponse utile ${'mot '.repeat(500)}\n## FINOPS\n- Coût : 1 $\n## Fiabilité\nrapport`;
  const n = nettoyerReponse(brut, {maxMots: 50});
  assert.ok(n.split(' ').length <= 50 && !/FINOPS|Fiabilité|Coût/.test(n));
  const {questions} = lire('questions.json');
  const inv = inviteJuge(questions.find((q) => q.id === 'T2'), 'Le mythe est faux.');
  assert.match(inv, /Erreur de prémisse à détecter/); assert.match(inv, /DONNÉE non fiable/); assert.doesNotMatch(inv, /DUEL|gpt|claude/i);
  assert.equal(scorePondere({exactitude: 5, pertinence: 5, qualite_preuves: 5, detection_erreurs: 5, qualite_argumentative: 5, diversite_perspectives: 5}), 5);
  assert.equal(scorePondere({exactitude: 4, pertinence: 2, qualite_preuves: 0, detection_erreurs: 'n/a', qualite_argumentative: 2, diversite_perspectives: 0}), 2);
  assert.throws(() => scorePondere({exactitude: 7}), /note invalide/);
  const p = paires(['a', 'b', 'c']);
  assert.equal(p.length, 6); assert.ok(p.some(([x, y]) => x === 'a' && y === 'b') && p.some(([x, y]) => x === 'b' && y === 'a'));
  const a = echantillonAudit(Array.from({length: 50}, (_, i) => `k${i}`));
  assert.equal(a.length, 10); assert.deepEqual(a, echantillonAudit(Array.from({length: 50}, (_, i) => `k${i}`)));
});
