// Deep Research V1 — rapport et vue : sections, bandeaux, traçabilité, honnêteté des coûts, neutralisation du texte hostile.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderRapport} from '../src/research/rapport.mjs';
import {renderVue} from '../src/research/vue.mjs';
import {PROFILS} from '../src/research/contrats.mjs';
import {buildMesure} from '../src/finops/mesures.mjs';

const PIEGE = '<script>alert(1)</script> [x](javascript:alert(1)) ![i](http://e.vil/p.png)\n# Titre\n```\n<img src=x onerror=alert(1)> "\'';

const source = (id, extra = {}) => ({id, url: `https://exemple.org/${id}`, urls: [], titre: id, auteur: null, date_publication: null, type_source: 'primaire',
  origine_declaree: null, statut_acces: 'accessible', consulte_le: null, ...extra});
const claim = (id, statut, extra = {}) => ({id, texte: `texte ${id}`, type: 'fait', date: null, preuves: [], statut, revues: [], fusionnee_dans: null, ...extra});

const reg = () => ({
  sources: {'S-001': source('S-001'), 'S-002': source('S-002', {url: 'javascript:alert(2)', titre: PIEGE, statut_acces: 'inaccessible'})},
  preuves: {'P-001': {id: 'P-001', source: 'S-001', sens: 'appui', extrait: PIEGE, extrait_statut: 'trouve', note: PIEGE},
    'P-002': {id: 'P-002', source: 'S-002', sens: 'contre', extrait: 'non', extrait_statut: 'inaccessible', note: null}},
  affirmations: {'A-001': claim('A-001', 'verifie', {texte: PIEGE, preuves: ['P-001', 'P-002'], date: '2020'}), 'A-002': claim('A-002', 'hypothese'),
    'A-003': claim('A-003', 'verifie', {fusionnee_dans: 'A-001'})},
  entites: {'E-001': {id: 'E-001', nom: PIEGE, type: 'personne', qualificatif: null, homonymes: [], affirmations: ['A-001']}},
  relations: [{id: 'R-1', de: 'E-001', relation: 'est_lie_a', vers: PIEGE, affirmation: 'A-001', statut: 'verifie'}],
  contradictions: [{id: 'C-1', a: 'A-001', b: 'A-002', description: PIEGE, source: 'revue', resolue: false}],
  inaccessibles: [{url: 'file:///etc/passwd', raison: PIEGE}], pistes: [{question: PIEGE, justification: 'j'}],
});

const ctx = (extra = {}) => ({
  runId: 'run-1', question: PIEGE, nature: 'reel', profil: 'light', limites: PROFILS.light,
  plan: {version: 1, objectif: PIEGE, perimetre: 'p', sous_questions: [{id: 'Q1', texte: PIEGE}], risques: []},
  vagues: [{vague: 1, missions: [{id: 'M-1', specialisation: 'officielle', question: PIEGE, agent: 'a', fournisseur: 'X', etat: 'echec', raison: PIEGE}], decision: {decision: 'arret', raison: PIEGE}}],
  couverture: [{sous_question: 'Q1', texte: PIEGE, niveau: 'partielle', affirmations: ['A-001']}],
  reg: reg(), mesures: [], agents: {a: {fournisseur: 'X', modele: 'm', label: PIEGE}, b: {fournisseur: 'X', modele: 'm', label: 'B'}},
  roles: {coordinateur: 'a', relecteur: 'b'}, arret: null, statut: 'complet', synthese: null, dureeSec: 12, ...extra,
});

test('17 sections numérotées, titre avec identifiant, registre vide', () => {
  const {markdown, json} = renderRapport(ctx({reg: {}, plan: null, vagues: [], couverture: [], agents: {}, question: 'q'}));
  assert.ok(markdown.startsWith('# DUEL'));
  assert.match(markdown, /`run-1`/);
  assert.deepEqual([...markdown.matchAll(/^## (\d+)\. /gm)].map((m) => Number(m[1])), Array.from({length: 17}, (_, i) => i + 1));
  assert.equal(json.format, 'duel-recherche/1');
  assert.doesNotMatch(markdown, /PARTIEL|SIMULATION|undefined|null/);
  assert.ok(renderVue({reg: {}, plan: null}).includes('Planification non terminée'));
  assert.ok(renderVue({}).includes('<!doctype html>'));
});

test('traçabilité et sources citées non lues', () => {
  const {markdown, json} = renderRapport(ctx());
  assert.match(markdown, /\*\*A-001\*\* \[Vérifié\]/);
  assert.ok(markdown.includes('S-001 (appui) : <https://exemple.org/S-001>'));
  assert.match(markdown.split('### Citée, non lue')[1].split('## 14.')[0], /S-002/);
  assert.doesNotMatch(markdown, /\*\*A-003\*\*/);
  assert.equal(json.affirmations[0].preuves[0].source.url, 'https://exemple.org/S-001');
  assert.equal(json.affirmations[0].preuves[1].source.url, null);
  assert.match(markdown, /2 agent\(s\) pour 1 fournisseur\(s\) distinct/);
});

test('injections neutralisées en markdown et en HTML', () => {
  const synthese = {resume: PIEGE, axes: [{titre: PIEGE, texte: PIEGE, affirmations: []}], chronologie: [], hypotheses: [PIEGE],
    informations_manquantes: [PIEGE], limites: [PIEGE], prochaines_recherches: [PIEGE]};
  const {markdown} = renderRapport(ctx({synthese}));
  assert.doesNotMatch(markdown, /<script|<img|(?<!\\)\]\(|(?<!\\)```|^# Titre/m);
  assert.doesNotMatch(markdown, /<(javascript|file):/);
  const html = renderVue({...ctx(), consommation: {par_fournisseur: {[PIEGE]: 1}}, arret: {code: 'x', raison: PIEGE}});
  assert.doesNotMatch(html, /<script|<img|href="(?!https?:)/);
  assert.ok(html.includes(`content="default-src 'none'; style-src 'unsafe-inline'"`));
  assert.ok(html.includes('prefers-color-scheme'));
  assert.doesNotMatch(html, /\d\s?%/);
});

test('bandeaux partiel et simulation', () => {
  const o = {statut: 'partiel', nature: 'simulation', arret: {code: 'budget_appels', raison: 'limite atteinte'}};
  const {markdown} = renderRapport(ctx(o));
  assert.match(markdown, /SIMULATION/);
  assert.match(markdown, /RAPPORT PARTIEL.*NON exhaustive.*budget\\_appels — limite atteinte/);
  assert.match(markdown, /non applicable \(simulation\)/);
  const html = renderVue({...ctx(o)});
  assert.match(html, /SIMULATION/);
  assert.match(html, /PARTIEL/);
});

test('synthèse : identifiants inconnus ou fusionnés écartés, non étayé signalé', () => {
  const synthese = {resume: 'r', axes: [{titre: 'Axe A', texte: 't', affirmations: ['A-999', 'A-003', '__proto__', 'A-002']},
    {titre: 'Axe B', texte: 't', affirmations: ['A-001']}], chronologie: [{date: '2021', texte: 'évt', affirmations: ['A-999']}],
  hypotheses: [], informations_manquantes: [], limites: [], prochaines_recherches: []};
  const {markdown, json} = renderRapport(ctx({synthese}));
  assert.deepEqual(json.synthese.axes.map((x) => x.affirmations), [['A-002'], ['A-001']]);
  assert.match(markdown, /### Axe A \*\*\(non étayé\)\*\*/);
  assert.doesNotMatch(markdown, /### Axe B \*\*\(non étayé/);
  assert.match(markdown, /2021 : évt \*\*\(non étayé\)\*\*/);
  assert.doesNotMatch(markdown, /A-999/);
  assert.match(markdown, /Rédigé par l'IA coordinatrice/);
});

test('coûts : inconnu jamais 0, abonnement et local distingués', () => {
  assert.match(renderRapport(ctx()).markdown, /marginal\) : inconnu/);
  const base = {duelId: 'd', mode: 'recherche', ok: true, debut: null};
  const mesures = [
    buildMesure({...base, appelId: '1', agent: 'a', agentCfg: {fournisseur: 'X', facturation: {mode: 'abonnement'}}}),
    buildMesure({...base, appelId: '2', agent: 'b', agentCfg: {fournisseur: 'Alibaba (Qwen, local)'}}),
  ];
  const {markdown} = renderRapport(ctx({mesures}));
  assert.match(markdown, /prix catalogue \(PAS une facture\) : inconnu/);
  assert.match(markdown, /marginal\) : 0 \$ \(1 appel\(s\) sans mesure/);
  assert.match(markdown, /Appels sous abonnement[^\n]*: 1\n/);
  assert.match(markdown, /entrée neuve : inconnu ; cache lu : inconnu ; sortie : inconnu/);
  assert.match(markdown, /Appels locaux : 1/);
  assert.match(renderVue({nature: 'reel', consommation: {usd: null}}), /Coût facturé \(\$\)<\/dt><dd>inconnu/);
});
