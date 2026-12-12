// Tests [simulé] et [local] : anonymisation, classement agrégé, parallélisation mesurée, exécutions dégradées.
// Aucun appel à un modèle, aucun accès Internet.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fakeAdapter} from '../src/adapters/fake.mjs';
import {etiquettesParticipants, etiquettesReponses, shuffled} from '../src/anonymisation.mjs';
import {CRITERES, agreger, normaliserEvaluation} from '../src/classement.mjs';
import {approveRun, execute} from '../src/pipeline.mjs';
import {Run} from '../src/store.mjs';
import {ROOT} from '../src/util.mjs';

const base = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const v3 = (extra) => ({...base, sources: {...base.sources, verifier: false}, v3: {...base.v3, ...extra}});
const ON = {anonymisation: {enabled: true}, classement: {enabled: true, maxCharsParReponse: 8000, ecartContradiction: 3}};
const cadrage = (mode) => ({reformulation: 'r', intention: 'i', problematique: 'Le draw est-il plus long que le fade ?', ambiguites: [], hypotheses_par_defaut: ['golfeur amateur'],
  perimetre: {inclus: ['physique'], exclus: []}, angles: ['physique'], informations_manquantes: [], profil_utilisateur: null,
  criteres_reussite: ['réponse sourcée'], mode, criteres_arret: [], confidentialite: 'aucune donnée personnelle'});
function setup(mode, cfg) {
  const run = new Run(`essai-${mode}`, mkdtempSync(join(tmpdir(), 'duel-clas-')));
  run.create();
  run.write('prompt-initial.md', 'Est-ce qu\'un draw est plus long qu\'un fade ?\n');
  run.writeJson('cadrage.json', cadrage(mode));
  approveRun(run, {config: cfg, cadrage: cadrage(mode), agents: ['claude', 'gpt']});
  return run;
}
const adapters = (fake = {}) => ({claude: fakeAdapter(fake.claude ?? {}, 'claude'), gpt: fakeAdapter(fake.gpt ?? {}, 'gpt')});
const evalOf = (evaluateur, classement, totals) => normaliserEvaluation({evaluateur, mapping: {'Réponse A': 'claude', 'Réponse B': 'gpt'}, classement,
  notes: Object.entries(totals).map(([reponse, t]) => ({reponse, ...Object.fromEntries(CRITERES.map((c) => [c, t]))}))});

// ---------- B. Anonymisation ----------

test('[local] anonymisation : étiquettes neutres, permutation complète, reproductible, variable selon la graine', () => {
  const agents = ['claude', 'gpt', 'autre', 'quatrieme'];
  const a = etiquettesReponses(agents, 'g1');
  assert.deepEqual([...a.ordre].sort(), [...agents].sort(), 'chaque agent apparaît une fois');
  assert.deepEqual(Object.keys(a.agent).sort(), ['Réponse A', 'Réponse B', 'Réponse C', 'Réponse D']);
  for (const lab of Object.keys(a.agent)) assert.doesNotMatch(lab, /claude|gpt/i, 'l\'étiquette ne contient aucun nom de modèle');
  assert.deepEqual(etiquettesReponses(agents, 'g1'), a, 'même graine, même résultat');
  const ordres = new Set(Array.from({length: 40}, (_, i) => etiquettesReponses(agents, `g${i}`).ordre.join()));
  assert.ok(ordres.size > 8, `l'ordre varie selon la graine (${ordres.size} ordres distincts sur 40)`);
  // Répartition grossière de la première place : aucun agent n'est systématiquement premier.
  const premiers = {};
  for (let i = 0; i < 400; i++) { const p = etiquettesReponses(agents, `s${i}`).ordre[0]; premiers[p] = (premiers[p] ?? 0) + 1; }
  for (const ag of agents) assert.ok(premiers[ag] > 50 && premiers[ag] < 150, `${ag} premier ${premiers[ag]} fois sur 400`);
  assert.deepEqual(shuffled([1, 2, 3], 'x'), shuffled([1, 2, 3], 'x'));
  const p = etiquettesParticipants(['claude', 'gpt'], 'claude', 's');
  assert.deepEqual(p, {claude: 'toi', gpt: 'Participant-A'});
});

// ---------- C. Agrégation déterministe ----------

test('[local] agrégation : rang moyen, critères séparés, indépendante de l\'ordre des évaluations', () => {
  const e1 = evalOf('claude', ['Réponse A', 'Réponse B'], {'Réponse A': 4, 'Réponse B': 3});
  const e2 = evalOf('gpt', ['Réponse A', 'Réponse B'], {'Réponse A': 3, 'Réponse B': 2});
  const r1 = agreger([e1, e2], {reponses: ['claude', 'gpt'], attendus: ['claude', 'gpt']});
  const r2 = agreger([e2, e1], {reponses: ['gpt', 'claude'], attendus: ['gpt', 'claude']});
  assert.deepEqual(r1.classement, r2.classement, 'déterministe, quel que soit l\'ordre d\'entrée');
  assert.equal(r1.degrade, false);
  assert.deepEqual(r1.classement.map((l) => l.agent), ['claude', 'gpt']);
  const c = r1.classement[0];
  assert.deepEqual(c.evaluateurs, ['gpt'], 'rang principal : évaluateurs autres que l\'auteur');
  assert.equal(c.sur_autres_seulement, true);
  assert.equal(c.rang_auto, 1);
  assert.equal(c.criteres.pertinence.moyenne, 3, 'critères moyennés séparément, selon le seul évaluateur autre que l auteur');
  assert.equal(Object.keys(c.criteres).length, 5);
  assert.match(r1.avertissement, /pas preuve de vérité/);
  assert.match(r1.biais, /reconnaître son propre style/);
});

test('[local] agrégation : auto-préférence isolée (chacun se classe premier, l\'autre le contredit)', () => {
  const e1 = evalOf('claude', ['Réponse A', 'Réponse B'], {'Réponse A': 5, 'Réponse B': 1});
  const e2 = evalOf('gpt', ['Réponse B', 'Réponse A'], {'Réponse A': 1, 'Réponse B': 5});
  const r = agreger([e1, e2], {reponses: ['claude', 'gpt'], attendus: ['claude', 'gpt']});
  // Hors auteur : claude est classé 2e par gpt, gpt 2e par claude → égalité de rang, départagée par les notes puis le nom.
  assert.deepEqual(r.classement.map((l) => l.rang_moyen), [2, 2]);
  assert.equal(r.classement.every((l) => l.rang_auto === 1), true, 'les rangs auto-attribués sont publiés à part');
  assert.equal(r.classement.every((l) => l.ex_aequo === false), false);
  assert.equal(r.desaccord_sur_le_premier, true);
  assert.deepEqual(r.classement.map((l) => l.agent), ['claude', 'gpt'], 'départage final par le nom : déterministe');
});

test('[local] évaluation incomplète, invalide, hors bornes, contradictoire : identifiées, jamais silencieuses', () => {
  const inc = evalOf('gpt', ['Réponse A'], {'Réponse A': 2, 'Réponse B': 2});
  assert.equal(inc.statut, 'incomplete');
  const inv = normaliserEvaluation({evaluateur: 'gpt', mapping: {'Réponse A': 'claude', 'Réponse B': 'gpt'}, classement: ['Réponse A', 'Réponse A', 'Réponse Z'], notes: []});
  assert.equal(inv.statut, 'invalide');
  assert.ok(inv.problemes.some((p) => /inconnus/.test(p)) && inv.problemes.some((p) => /répétés/.test(p)));
  const vide = normaliserEvaluation({evaluateur: 'gpt', mapping: {'Réponse A': 'claude'}, classement: [], notes: []});
  assert.equal(vide.statut, 'invalide');
  const bornes = normaliserEvaluation({evaluateur: 'gpt', mapping: {'Réponse A': 'claude', 'Réponse B': 'gpt'}, classement: ['Réponse A', 'Réponse B'],
    notes: [{reponse: 'Réponse A', ...Object.fromEntries(CRITERES.map((c) => [c, 9]))}, {reponse: 'Réponse B', ...Object.fromEntries(CRITERES.map((c) => [c, 2.5]))}]});
  assert.equal(Object.keys(bornes.total).length, 0, 'notes hors bornes ou non entières écartées');
  assert.ok(bornes.problemes.some((p) => /hors bornes/.test(p)));
  const contra = evalOf('gpt', ['Réponse B', 'Réponse A'], {'Réponse A': 5, 'Réponse B': 1});
  assert.equal(contra.contradictoire, true);
  const ok = evalOf('claude', ['Réponse A', 'Réponse B'], {'Réponse A': 4, 'Réponse B': 3});
  const r = agreger([ok, inc, contra], {reponses: ['claude', 'gpt'], attendus: ['claude', 'gpt']});
  assert.equal(r.degrade, false, 'claude et gpt ont chacun un classement complet (contra) : contradiction signalée, pas une dégradation');
  assert.deepEqual(r.evaluations_contradictoires, ['gpt']);
  assert.equal(r.evaluations_ecartees.length, 1);
  const r2 = agreger([ok, inc], {reponses: ['claude', 'gpt'], attendus: ['claude', 'gpt']});
  assert.equal(r2.degrade, true);
  assert.match(r2.raisons_degradation.join(' '), /gpt/);
});

// ---------- Pipeline : intégration simulée ----------

test('[simulé] quick avec anonymisation + classement : aucun appel ajouté, noms masqués, ordre propre à chaque évaluateur, rapport complet', async () => {
  const cfg = v3(ON);
  const ref = setup('quick', v3({}));
  await execute(ref, {config: v3({}), adapters: adapters(), fetchImpl: async () => new Response('x')});
  const run = setup('quick', cfg);
  const res = await execute(run, {config: cfg, adapters: adapters(), fetchImpl: async () => new Response('x')});
  assert.equal(res.statut, 'termine');
  assert.equal(run.calls().length, ref.calls().length, 'budget d\'appels inchangé');
  for (const ag of ['claude', 'gpt']) {
    const prompt = run.read(`brut/confrontation-1.${ag}.prompt.md`);
    const autre = ag === 'claude' ? 'gpt' : 'claude';
    assert.match(prompt, /ÉVALUATION DES RÉPONSES \(anonymisées\)/);
    assert.match(prompt, /--- Réponse A ---/);
    assert.doesNotMatch(prompt, new RegExp(`\\((?:fait|recommandation)[^)]*par ${autre}\\b`), `le nom de l'autre agent (${autre}) n'apparaît pas comme auteur d'une contribution`);
    assert.match(prompt, /par Participant-A/);
    assert.match(prompt, /par toi/);
    const m = run.readJson(`brut/confrontation-1.${ag}.anonymisation.json`);
    assert.deepEqual(Object.values(m.reponses).sort(), ['claude', 'gpt'], 'correspondance conservée en interne');
    assert.ok(m.seed.includes(ag));
  }
  // L'ordre de présentation est propre à chaque évaluateur (graine distincte) : au moins vérifié sur la correspondance enregistrée.
  const ev = run.events().filter((e) => e.type === 'evaluation');
  assert.equal(ev.length, 2);
  const c = run.readJson('classement.json');
  assert.equal(c.degrade, false);
  assert.equal(c.classement.length, 2);
  const rapport = run.read('rapport.md');
  assert.match(rapport, /## Classement des réponses/);
  assert.match(rapport, /Exactitude factuelle/);
  assert.match(rapport, /pas preuve de vérité/);
  assert.doesNotMatch(rapport, /ÉVALUATION COMPARATIVE DÉGRADÉE/);
  // Désactivé : aucun bloc d'évaluation, aucun fichier de classement, aucun nom masqué.
  assert.equal(ref.has('classement.json'), false);
  assert.doesNotMatch(ref.read('brut/confrontation-1.claude.prompt.md'), /ÉVALUATION DES RÉPONSES/);
  assert.match(ref.read('brut/confrontation-1.claude.prompt.md'), /, par gpt/);
});

test('[simulé] évaluation incomplète d\'un participant : exécution DÉGRADÉE signalée en tête du rapport', async () => {
  const cfg = v3(ON);
  const run = setup('quick', cfg);
  await execute(run, {config: cfg, adapters: adapters({gpt: {evaluation: 'incomplete'}}), fetchImpl: async () => new Response('x')});
  const c = run.readJson('classement.json');
  assert.equal(c.degrade, true);
  assert.match(c.raisons_degradation.join(' '), /gpt/);
  const rapport = run.read('rapport.md');
  assert.ok(rapport.indexOf('ÉVALUATION COMPARATIVE DÉGRADÉE') > 0 && rapport.indexOf('ÉVALUATION COMPARATIVE DÉGRADÉE') < rapport.indexOf('## Réponse'), 'bandeau avant le contenu');
  assert.match(rapport, /Évaluations écartées du rang/);
});

test('[simulé] évaluation vide ou contradictoire : tracée, jamais présentée comme complète', async () => {
  for (const [mode, attendu] of [['vide', /ÉVALUATION DÉGRADÉE/], ['contradictoire', /classement contredit les notes/]]) {
    const cfg = v3(ON);
    const run = setup('quick', cfg);
    await execute(run, {config: cfg, adapters: adapters({gpt: {evaluation: mode}}), fetchImpl: async () => new Response('x')});
    const c = run.readJson('classement.json');
    assert.equal(c.degrade, mode === 'vide', mode);
    if (mode === 'contradictoire') assert.deepEqual(c.evaluations_contradictoires, ['gpt']);
    assert.match(run.read('rapport.md'), attendu);
  }
});

test('[simulé] fournisseur indisponible puis reprise : une seule évaluation par participant, résultat non dégradé', async () => {
  const cfg = v3(ON);
  const run = setup('quick', cfg);
  const r1 = await execute(run, {config: cfg, adapters: adapters({gpt: {fail: {confrontation: 'quota'}}}), fetchImpl: async () => new Response('x')});
  assert.equal(r1.statut, 'pause');
  assert.equal(run.has('classement.json'), false, 'pas de classement tant que la confrontation est incomplète');
  const r2 = await execute(run, {config: cfg, adapters: adapters(), fetchImpl: async () => new Response('x'), maintenant: true});
  assert.equal(r2.statut, 'termine');
  const ev = run.events().filter((e) => e.type === 'evaluation');
  assert.deepEqual(ev.map((e) => e.evaluateur).sort(), ['claude', 'gpt'], 'aucun doublon après reprise');
  assert.equal(run.readJson('classement.json').degrade, false);
  assert.equal(run.readJson('mesures.json').reprises, 1);
});

test('[simulé] plafond d\'appels respecté avec le classement activé (maxAppels réduit → pause, pas de dépassement)', async () => {
  const cfg = v3(ON);
  cfg.modes = {...cfg.modes, quick: {...cfg.modes.quick, maxAppels: 3}};
  const run = setup('quick', cfg);
  const res = await execute(run, {config: cfg, adapters: adapters(), fetchImpl: async () => new Response('x')});
  assert.equal(res.statut, 'pause');
  assert.ok(run.calls().filter((e) => e.ok).length <= 3);
  assert.equal(run.has('classement.json'), false);
});

// ---------- A. Parallélisation ----------

test('[simulé] parallélisation : une étape à deux appels dure ~1 appel, pas 2 (horodatages mesurés)', async () => {
  const DELAY = 300;
  const slow = (name) => {
    const inner = fakeAdapter({}, name);
    return {...inner, family: inner.family, async run(args) { const t = Date.now(); await new Promise((r) => setTimeout(r, DELAY)); const out = await inner.run(args); return {...out, durationSec: (Date.now() - t) / 1000}; }};
  };
  const cfg = v3({});
  const run = setup('quick', cfg);
  const t0 = Date.now();
  await execute(run, {config: cfg, adapters: {claude: slow('claude'), gpt: slow('gpt')}, fetchImpl: async () => new Response('x')});
  const m = run.readJson('mesures.json');
  const analyse = m.parallelisme.find((p) => p.etape === 'analyse-1');
  assert.ok(analyse, 'étape analyse mesurée');
  assert.equal(analyse.appels, 2);
  assert.ok(analyse.mur_s < analyse.cumul_s * 0.75, `mur ${analyse.mur_s}s < cumul ${analyse.cumul_s}s`);
  assert.ok(analyse.gain_s >= DELAY / 1000 * 0.6, `gain ${analyse.gain_s}s`);
  assert.ok(Date.now() - t0 < 5000);
  assert.match(run.read('rapport.md'), /Parallélisation \(horodatages d'appel, mesurés\)/);
});

test('[simulé] échec partiel d\'une étape parallèle : l\'appel réussi est conservé, la reprise ne le refait pas', async () => {
  const cfg = v3({});
  const run = setup('quick', cfg);
  const a = adapters({claude: {fail: {analyse: 'erreur'}}});
  const r = await execute(run, {config: cfg, adapters: a, fetchImpl: async () => new Response('x')});
  assert.equal(r.statut, 'pause');
  assert.ok(run.stepDone('analyse-1:gpt'));
  assert.equal(a.gpt.calls.length, 1);
  const a2 = adapters();
  await execute(run, {config: cfg, adapters: a2, fetchImpl: async () => new Response('x'), forcer: true});
  assert.equal(a2.gpt.calls.filter((c) => c === 'analyse').length, 0, 'l\'analyse réussie de gpt n\'est pas refaite');
  assert.equal(run.readJson('mesures.json').erreurs_par_nature.erreur, 1, 'erreur comptée par nature');
});

// ---------- E. Observabilité / compatibilité FINOPS ----------

test('[simulé] export des mesures : provenance par valeur, simulation marquée non réelle, aucune dépendance FINOPS', async () => {
  const {exportFinops} = await import('../src/finops-export.mjs');
  const cfg = v3({});
  const run = setup('quick', cfg);
  await execute(run, {config: cfg, adapters: adapters(), fetchImpl: async () => new Response('x')});
  const e = exportFinops(run, cfg);
  assert.equal(e.format, 'duel-mesures/1');
  assert.equal(e.nature, 'simulation', 'la nature vient des adaptateurs (simulés ici), pas d\'un paramètre modifiable');
  assert.equal(e.donnees_reelles, false, 'une simulation n\'est jamais présentée comme une mesure réelle');
  assert.equal(e.appels.length, run.calls().length);
  for (const a of e.appels) {
    assert.equal(a.tokens.source, 'simule', 'valeurs simulées : jamais étiquetées « mesure »');
    assert.equal(a.estimations.source, 'simule');
    assert.equal(a.cout.source, 'simule');
    assert.equal(a.cout.usd, null, 'coût absent : null, jamais 0 inventé');
  }
  const src = readFileSync(join(ROOT, 'src', 'finops-export.mjs'), 'utf8');
  assert.doesNotMatch(src, /^import .*finops/im, 'aucun import de FINOPS');
  // Une exécution réelle (journal avec nature « reel ») serait marquée donnees_reelles: true.
  assert.equal(exportFinops({id: 'x', events: () => [{type: 'execution.debut', nature: 'reel', mode: 'quick'}]}, cfg).donnees_reelles, true);
});

// ---------- Séparation évaluation / classement agrégé (décision du 02/12) ----------

test('[simulé] évaluation seule : notes et commentaires conservés, aucun classement agrégé, anonymisation indépendante', async () => {
  for (const anon of [false, true]) {
    const cfg = v3({anonymisation: {enabled: anon}, evaluation: {enabled: true, maxCharsParReponse: 8000, ecartContradiction: 3}, classement: {enabled: false}});
    const run = setup('quick', cfg);
    await execute(run, {config: cfg, adapters: adapters(), fetchImpl: async () => new Response('x')});
    assert.equal(run.has('classement.json'), false, 'aucun classement agrégé');
    const ev = run.readJson('evaluations.json');
    assert.equal(ev.evaluations.length, 2);
    for (const e of ev.evaluations) { assert.equal(e.statut, 'complete'); assert.equal(e.commentaire, 'évaluation simulée'); assert.equal(Object.keys(e.notes).length, 2); }
    const rapport = run.read('rapport.md');
    assert.match(rapport, /Évaluations critiques des réponses/);
    assert.doesNotMatch(rapport, /## Classement des réponses/);
    const prompt = run.readJson('brut/confrontation-1.claude.json');
    assert.ok(JSON.stringify(prompt).length > 0);
    const anonFile = run.readJson('brut/confrontation-1.claude.anonymisation.json');
    assert.equal(anonFile.anonymisation_contributions, anon, 'l\'anonymisation des contributions suit son option propre');
  }
});

test('[simulé] options par défaut : ni évaluation ni classement ni anonymisation (comportement validé inchangé)', async () => {
  const cfg = v3({});
  const run = setup('quick', cfg);
  await execute(run, {config: cfg, adapters: adapters(), fetchImpl: async () => new Response('x')});
  assert.equal(run.has('evaluations.json'), false);
  assert.equal(run.has('classement.json'), false);
  assert.equal(base.v3.evaluation.enabled, false);
  assert.equal(base.v3.classement.enabled, false);
  assert.equal(base.v3.anonymisation.enabled, false);
});

test('[simulé] classement activé : produit aussi evaluations.json (le classement implique l\'évaluation)', async () => {
  const cfg = v3(ON);
  const run = setup('quick', cfg);
  await execute(run, {config: cfg, adapters: adapters(), fetchImpl: async () => new Response('x')});
  assert.ok(run.has('classement.json') && run.has('evaluations.json'));
  assert.match(run.read('rapport.md'), /## Classement des réponses/);
});
