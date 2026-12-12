// Lot C — contre-preuves transmises, Red Team tracée, contrôle de la synthèse, quatre indicateurs, non-régression.
// Tous [simulé] : agents et pages simulés, aucun appel réel.
// Attention : la « non-régression logicielle » ci-dessous (instantané de référence) vérifie que le CODE donne les
// mêmes résultats sur un scénario figé. Elle ne détecte PAS les bonnes idées abandonnées à tort au fil des rounds :
// c'est le futur mécanisme d'anti-régression INTELLECTUELLE (seul un premier signal expérimental existe, testé ici).
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fakeAdapter} from '../src/adapters/fake.mjs';
import {approveRun, execute, mechanicalChecks, scoringConfig} from '../src/pipeline.mjs';
import {Ingest, fold} from '../src/registry.mjs';
import {suspiciousAbandons} from '../src/report.mjs';
import {globalIndex, objectionStates, scoreAll} from '../src/scoring.mjs';
import {Run} from '../src/store.mjs';
import {ROOT} from '../src/util.mjs';

const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const cadrage = (mode) => ({reformulation: 'r', intention: 'i', problematique: 'Le draw est-il plus long que le fade ?', ambiguites: [], hypotheses_par_defaut: [],
  perimetre: {inclus: [], exclus: []}, angles: [], informations_manquantes: [], profil_utilisateur: null, criteres_reussite: [], mode, criteres_arret: [], confidentialite: 'x'});
const filler = ' Texte de remplissage de la page simulée, sans rapport avec la citation.'.repeat(10);
const fakeFetch = async (url) => {
  const m = /exemple\.org\/(\w+)\/source-(\d+)/.exec(url);
  return new Response(m && Number(m[2]) % 2 ? `<p>Citation exacte numéro ${m[2]} fournie par ${m[1]} pour le test</p>${filler}` : `<p>autre chose</p>${filler}`,
    {status: 200, headers: {'content-type': 'text/html'}});
};
async function standardRun(fake = {}) {
  const run = new Run('essai-c', mkdtempSync(join(tmpdir(), 'duel-c-')));
  run.create();
  run.write('prompt-initial.md', 'Question ?\n');
  run.writeJson('cadrage.json', cadrage('standard'));
  approveRun(run, {config, cadrage: cadrage('standard'), agents: ['claude', 'gpt']});
  const res = await execute(run, {adapters: {claude: fakeAdapter(fake.claude ?? {}, 'claude'), gpt: fakeAdapter(fake.gpt ?? {}, 'gpt')}, fetchImpl: fakeFetch});
  return {run, res};
}
const evalNull = {faisabilite: null, interet: null, pertinence: null, conditions_validation: null, probabilite: null, horizon: null};
const C = (ref, extra = {}) => ({ref, type: 'fait', texte: `texte ${ref}`, porteuse: true, confiance: 50, depend_de: [], sources: [], evaluation: evalNull, ...extra});
const S = (url) => ({url, titre: 't', extrait: 'une citation suffisamment longue pour être vérifiée', type_source: 'scientifique', date: null, origine: null});

test('[simulé] DUEL-009 : la synthèse et l\'audit reçoivent les contre-preuves (URL, citation, vérification) et l\'état des objections', async () => {
  const {run} = await standardRun();
  for (const f of ['brut/synthese-1.gpt.prompt.md', 'brut/audit-1.claude.prompt.md']) {
    const p = run.read(f);
    assert.match(p, /contre-preuve P-\d{3} ← S-\d{3} https:\/\/exemple\.org\/\w+\/source-9 .* — vérification du code : accessible \/ extrait (trouve|absent)/, f);
    assert.match(p, /état calculé : \w+/, f);
  }
  assert.match(run.read('brut/reconstruction-1.claude.prompt.md'), /vérification du code : accessible \/ extrait/);
});

test('[simulé] DUEL-010 : conclusions alternatives et remarques de la Red Team identifiées, transmises et contrôlées', async () => {
  const {run} = await standardRun();
  const reg = fold(run.events());
  const alt = Object.values(reg.contributions).find((c) => c.etape === 'redteam-1' && c.type === 'hypothese');
  assert.ok(alt && !alt.porteuse);
  assert.deepEqual(Object.values(reg.remarques).map((r) => [r.id, r.nature]), [['R-001', 'angle_mort']]);
  const sp = run.read('brut/synthese-1.gpt.prompt.md');
  assert.ok(sp.includes(`[${alt.id}] alternative simulée`) && sp.includes('[R-001]'));
  assert.ok(scoreAll(reg)[alt.id].score === null, 'hypothèse : non notée');
  const flags = run.readJson('brut/audit-1.mecanique.json');
  assert.ok(flags.some((f) => f.gravite === 'mineure' && /Red Team non traités.*R-001/.test(f.description)), 'apport non traité signalé');
  assert.match(run.read('rapport.md'), /## Red Team : apports tracés/);
});

test('[simulé] DUEL-015 : affirmation contredite citée sans réserve dans la réponse courte → signalement majeur', () => {
  let events = [];
  const step = (agent, fn) => { const ing = new Ingest(fold(events), {etape: 'x', agent, modele: 'm'}); fn(ing); events = events.concat(ing.events); };
  step('claude', (i) => i.addContributions([C('a1', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]})]));
  step('gpt', (i) => i.addObjections([{cible: 'C-001', categorie: 'factuel', force: 'refutation', argument: 'x', sources: [S('https://www.nature.com/x')], dependances_proposees: []}]));
  const reg0 = fold(events);
  for (const s of Object.values(reg0.sources)) events.push({type: 'verification.source', source: s.id, statut: 'accessible'});
  for (const p of Object.values(reg0.preuves)) events.push({type: 'verification.preuve', preuve: p.id, extrait: 'trouve'});
  step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'accepte', justification: 'oui', action: 'maintenir', nouveau_texte: null, sources: []}]));
  const reg = fold(events);
  const ctx = {scores: scoreAll(reg), ostates: objectionStates(reg)};
  const bad = mechanicalChecks(reg, {reponse_courte: 'Oui, C-001 établit que le draw est plus long.', dossier: 'C-001', ids_cites: []}, ctx);
  assert.ok(bad.some((f) => f.gravite === 'majeure' && f.description.includes('sans réserve')));
  const ok = mechanicalChecks(reg, {reponse_courte: 'C-001 a été réfutée : on ne peut pas conclure.', dossier: 'C-001', ids_cites: []}, ctx);
  assert.ok(!ok.some((f) => f.description.includes('sans réserve')));
});

test('[simulé] §8 : quatre indicateurs ; la réponse principale ne peut pas être gonflée en ne citant que les mieux notées', () => {
  let events = [];
  const step = (agent, fn) => { const ing = new Ingest(fold(events), {etape: 'x', agent, modele: 'm'}); fn(ing); events = events.concat(ing.events); };
  step('claude', (i) => i.addContributions([
    C('a1', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]}), // 90
    C('a2'), // porteuse sans source : 35
    C('a3', {porteuse: false}), // non porteuse sans source : 35
    C('a4', {porteuse: false, sources: [S('https://doi.org/10.4/a')]}), // obstacle technique
  ]));
  const reg0 = fold(events);
  for (const s of Object.values(reg0.sources)) events.push({type: 'verification.source', source: s.id, statut: s.id === 'S-003' ? 'non_verifiable' : 'accessible', ...(s.id === 'S-003' ? {obstacle: 'PDF'} : {})});
  for (const p of Object.values(reg0.preuves)) events.push({type: 'verification.preuve', preuve: p.id, extrait: p.id === 'P-003' ? 'non_verifiable' : 'trouve'});
  const reg = fold(events);
  const sc = scoreAll(reg);
  const cherry = globalIndex(reg, sc, undefined, {citesReponse: ['C-001']});
  const honest = globalIndex(reg, sc, undefined, {citesReponse: ['C-001', 'C-002']});
  assert.equal(cherry.indice, honest.indice, 'ne citer que la meilleure ne change rien');
  assert.equal(cherry.indice, 55);
  assert.equal(globalIndex(reg, sc, undefined, {citesReponse: ['C-003']}).reponse_principale.nb, 3, 'une non porteuse citée entre dans la réponse principale');
  assert.equal(cherry.dossier.nb, 4);
  assert.deepEqual([cherry.couverture.verifiees, cherry.couverture.total], [1, 2]);
  assert.deepEqual([cherry.verifiabilite.n, cherry.verifiabilite.total], [2, 3], 'le PDF non lisible ne compte pas comme vérifiable');
});

test('[simulé] anti-régression intellectuelle (signal expérimental) : abandon après une objection sans contre-preuve authentique signalé, pas l\'inverse', async () => {
  // Scénario standard : les corrections suivent des contre-preuves authentiques (source 9 retrouvée) → aucun signal.
  const {run} = await standardRun();
  assert.deepEqual(suspiciousAbandons(fold(run.events())), []);
  assert.doesNotMatch(run.read('rapport.md'), /Abandons à vérifier/);
  // Correction et retrait après des objections factuelles sans contre-preuve authentique → signalés.
  let events = [];
  const step = (agent, fn) => { const ing = new Ingest(fold(events), {etape: 'x', agent, modele: 'm'}); fn(ing); events = events.concat(ing.events); };
  step('claude', (i) => i.addContributions([C('a1'), C('a2'), C('a3')]));
  step('gpt', (i) => i.addObjections([
    {cible: 'C-001', categorie: 'factuel', force: 'refutation', argument: 'x', sources: [], dependances_proposees: []},
    {cible: 'C-002', categorie: 'factuel', force: 'refutation', argument: 'y', sources: [], dependances_proposees: []},
    {cible: 'C-003', categorie: 'raisonnement', force: 'refutation', argument: 'erreur de calcul', sources: [], dependances_proposees: []}]));
  step('claude', (i) => i.addResponses([
    {objection: 'O-001', decision: 'accepte', justification: 'j', action: 'corriger', nouveau_texte: 'v2', sources: []},
    {objection: 'O-002', decision: 'accepte', justification: 'j', action: 'retirer', nouveau_texte: null, sources: []},
    {objection: 'O-003', decision: 'accepte', justification: 'j', action: 'corriger', nouveau_texte: 'v2', sources: []}]));
  assert.deepEqual(suspiciousAbandons(fold(events)).map((a) => [a.contribution, a.quoi]), [['C-001', 'corrigée (v2)'], ['C-002', 'retirée']]);
});

// Non-régression LOGICIELLE : scénario simulé figé → notes, règles, diagnostics, états d'objections et indicateurs
// identiques à l'instantané versionné. Mise à jour volontaire : DUEL_MAJ_REFERENCE=1 npm test (puis relire le diff).
test('[simulé] non-régression logicielle : instantané de référence du mode standard simulé', async () => {
  const {run} = await standardRun();
  const {scores, global, registre} = run.readJson('registre.json');
  const snap = {scores, global, objections: Object.fromEntries(Object.entries(objectionStates(registre, scoringConfig(config))).map(([k, v]) => [k, v.etat])),
    contributions: Object.values(registre.contributions).map((c) => [c.id, c.type, c.statut, c.versions.length]), rejets: registre.rejets.length,
    appels: run.calls().map((c) => `${c.etape}.${c.agent}:${c.ok}`)};
  const f = join(ROOT, 'tests', 'reference', 'standard-simule.json');
  if (process.env.DUEL_MAJ_REFERENCE) writeFileSync(f, JSON.stringify(snap, null, 2) + '\n');
  assert.ok(existsSync(f), 'instantané de référence absent : le créer volontairement avec DUEL_MAJ_REFERENCE=1');
  assert.deepEqual(snap, JSON.parse(readFileSync(f, 'utf8')));
});
