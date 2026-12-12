import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Ingest, domainOf, emptyRegistry, fold, normUrl} from '../src/registry.mjs';
import {SCHEMAS, validate} from '../src/schemas.mjs';
import {DEFAULT_SCORING, globalIndex, scoreAll} from '../src/scoring.mjs';
import {htmlToText, matchExcerpt} from '../src/sources.mjs';
import {guard, retryAtOf} from '../src/util.mjs';

// Les tests historiques utilisent des domaines fictifs (a.org…) déclarés « scientifique » : ils sont déclarés
// reconnus ici pour conserver ce que ces tests vérifient. La qualification des sources est testée à part (lot B).
const CFG = {...DEFAULT_SCORING, domainesReconnus: {scientifique: ['.org']}};
const scoreT = (reg) => scoreAll(reg, CFG);

const evalNull = {faisabilite: null, interet: null, pertinence: null, conditions_validation: null, probabilite: null, horizon: null};
const C = (ref, extra = {}) => ({ref, type: 'fait', texte: `texte ${ref}`, porteuse: true, confiance: 50, depend_de: [], sources: [], evaluation: evalNull, ...extra});
const S = (url, extrait = 'une citation suffisamment longue', type_source = 'scientifique') => ({url, titre: 't', extrait, type_source, date: null, origine: null});

// Construit un registre à partir de lots d'ingestion successifs.
function build(steps) {
  let events = [];
  for (const [ctx, fn] of steps) {
    const ing = new Ingest(fold(events), {etape: ctx.etape ?? 'x', agent: ctx.agent, modele: 'm'});
    fn(ing);
    events = events.concat(ing.events);
  }
  return {events, reg: fold(events)};
}
const verify = (events, statuses) => {
  const reg = fold(events);
  const extra = [];
  for (const s of Object.values(reg.sources)) extra.push({type: 'verification.source', source: s.id, statut: 'accessible'});
  for (const p of Object.values(reg.preuves)) extra.push({type: 'verification.preuve', preuve: p.id, extrait: statuses[p.id] ?? 'trouve'});
  return fold(events.concat(extra));
};

test('schémas stricts : tout objet a additionalProperties=false et tous ses champs requis', () => {
  const walk = (s, path) => {
    if (s.type === 'object' || [s.type].flat().includes('object')) {
      assert.equal(s.additionalProperties, false, path);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), path);
      for (const [k, v] of Object.entries(s.properties)) walk(v, `${path}.${k}`);
    }
    if (s.items) walk(s.items, `${path}[]`);
  };
  for (const [k, s] of Object.entries(SCHEMAS)) walk(s, k);
});

test('validation : champ manquant, énumération, champ non prévu', () => {
  assert.ok(validate(SCHEMAS.audit, {conforme: true}).some((e) => e.includes('problemes')));
  assert.ok(validate(SCHEMAS.audit, {conforme: true, problemes: [{type: 'x', gravite: 'majeure', description: '', ids: [], correction: ''}]}).some((e) => e.includes('hors liste')));
  assert.ok(validate(SCHEMAS.audit, {conforme: true, problemes: [], autre: 1}).some((e) => e.includes('non prévu')));
  assert.deepEqual(validate(SCHEMAS.audit, {conforme: true, problemes: []}), []);
});

test('URL normalisée et domaine', () => {
  assert.equal(normUrl('https://WWW.Exemple.org/a/?utm_source=x#frag'), 'https://exemple.org/a');
  assert.equal(domainOf('https://news.bbc.co.uk/x'), 'bbc.co.uk');
  assert.equal(domainOf('https://a.b.lemonde.fr/x'), 'lemonde.fr');
});

test('sans source : plafond 35, même si deux IA sont d\'accord', () => {
  const {reg} = build([[{agent: 'claude'}, (i) => i.addContributions([C('a1')])]]);
  const sc = scoreT(reg);
  assert.equal(sc['C-001'].score, 35);
  assert.equal(sc['C-001'].tranche, 'non fiable');
});

test('deux origines scientifiques vérifiées : 90 ; une seule origine : plafond 75', () => {
  const {events} = build([[{agent: 'claude'}, (i) => i.addContributions([
    C('a1', {sources: [S('https://a.org/1'), S('https://b.org/2')]}),
    C('a2', {sources: [S('https://a.org/1'), S('https://a.org/3')]}),
  ])]]);
  const sc = scoreT(verify(events, {}));
  assert.equal(sc['C-001'].score, 90);
  assert.equal(sc['C-002'].score, 75);
  assert.equal(Object.keys(fold(events).sources).length, 3, 'source dédoublonnée');
});

test('citation introuvable : 45 ; page inaccessible : 30', () => {
  const {events} = build([[{agent: 'claude'}, (i) => i.addContributions([C('a1', {sources: [S('https://a.org/1')]}), C('a2', {sources: [S('https://b.org/1')]})])]]);
  let reg = verify(events, {'P-001': 'absent'});
  reg.sources['S-002'].verification.statut = 'inaccessible';
  const sc = scoreT(reg);
  assert.equal(sc['C-001'].score, 45);
  assert.equal(sc['C-002'].score, 30);
});

// Attendus mis à jour au lot B (§6 et DUEL-005) : contre-preuve authentique sans réponse = « non tranchée » (50, et non
// plus 30) ; réfutation sans source = non démontrée, sans pénalité (et non plus −15) ; après correction, la contre-preuve
// de l'ancienne version ne plafonne plus la nouvelle (et non plus 50), et seules les sources re-citées comptent.
// Attendus mis à jour par DUEL-020 : contre-preuve authentique sans réponse ou contestée = pertinence non établie, sans
// pénalité (et non plus 50) ; le désaccord reste tracé.
test('objections : réfutation sans source requalifiée, cible propre refusée, non tranchée et contestée sans pénalité, corrigée levée', () => {
  const {events, reg} = build([
    [{agent: 'claude'}, (i) => i.addContributions([C('a1', {sources: [S('https://a.org/1'), S('https://b.org/1')]}), C('a2', {sources: [S('https://c.org/1'), S('https://d.org/1')]}),
      C('a3', {sources: [S('https://e.org/1'), S('https://f.org/1')]})])],
    [{agent: 'gpt'}, (i) => i.addObjections([
      {cible: 'C-001', categorie: 'factuel', force: 'refutation', argument: 'x', sources: [S('https://g.org/1')]},
      {cible: 'C-002', categorie: 'chiffre', force: 'refutation', argument: 'sans source', sources: []},
      {cible: 'C-003', categorie: 'factuel', force: 'refutation', argument: 'y', sources: [S('https://h.org/1')]},
      {cible: 'C-999', categorie: 'factuel', force: 'doute', argument: 'inconnu', sources: []},
    ])],
    [{agent: 'claude'}, (i) => i.addObjections([{cible: 'C-001', categorie: 'factuel', force: 'doute', argument: 'soi', sources: []}])],
  ]);
  assert.equal(reg.objections['O-002'].force, 'affaiblissement');
  assert.equal(reg.objections['O-002'].force_declaree, 'refutation');
  assert.equal(reg.rejets.length, 2);
  let sc = scoreT(verify(events, {}));
  assert.equal(sc['C-001'].score, 90, 'contre-preuve authentique sans réponse : non tranchée, sans pénalité');
  assert.equal(sc['C-002'].score, 90, 'réfutation sans source : non démontrée, aucune pénalité');
  // Réponses : O-001 rejetée (désaccord), O-003 acceptée avec correction et re-citation des sources encore pertinentes.
  const ing = new Ingest(reg, {etape: 'r', agent: 'claude', modele: 'm'});
  ing.addResponses([
    {objection: 'O-001', decision: 'rejete', justification: 'non', action: 'maintenir', nouveau_texte: null, sources: []},
    {objection: 'O-003', decision: 'accepte', justification: 'oui', action: 'corriger', nouveau_texte: 'corrigé',
      sources: [S('https://e.org/1', 'citation pertinente pour le nouveau texte'), S('https://f.org/1', 'autre citation pertinente pour le nouveau texte')]},
  ]);
  const ing2 = new Ingest(reg, {etape: 'r', agent: 'gpt', modele: 'm'});
  ing2.addResponses([{objection: 'O-002', decision: 'accepte', justification: 'pas ma contribution', action: 'retirer', nouveau_texte: null, sources: []}]);
  assert.equal(ing2.events[0].type, 'rejet', 'seul l\'auteur répond');
  const all = events.concat(ing.events);
  const reg2 = verify(all, {});
  sc = scoreT(reg2);
  assert.equal(reg2.contributions['C-003'].versions.length, 2);
  assert.equal(sc['C-001'].score, 90, 'contre-preuve authentique contestée : désaccord tracé, sans pénalité');
  assert.equal(sc['C-001'].diagnostic, 'contestee');
  assert.equal(sc['C-003'].score, 90, 'correction faite : la contre-preuve de la version 1 ne plafonne plus la version 2');
  assert.ok(sc['C-003'].regles.some((r) => r.includes('version antérieure inactive')));
  assert.deepEqual(reg2.contributions['C-003'].preuves.map((p) => reg2.preuves[p].version), [1, 1, 2, 2], 'historique conservé');
});

test('déduction et recommandation bornées par la prémisse la plus faible', () => {
  const {events} = build([[{agent: 'claude'}, (i) => i.addContributions([
    C('a1', {sources: [S('https://a.org/1'), S('https://b.org/1')]}),
    C('a2'),
    C('a3', {type: 'deduction', depend_de: ['a1']}),
    C('a4', {type: 'deduction', depend_de: ['a1', 'a2']}),
    C('a5', {type: 'recommandation', depend_de: ['a2', 'inconnu']}),
  ])]]);
  const reg = verify(events, {});
  const sc = scoreT(reg);
  assert.equal(sc['C-003'].score, 70);
  assert.equal(sc['C-004'].score, 35);
  assert.equal(sc['C-005'].score, null);
  assert.equal(sc['C-005'].premisses, 35);
  assert.equal(reg.rejets.length, 1, 'dépendance inconnue signalée');
});

test('indice global : moyenne plafonnée par maillon faible + 20, couverture, pas d\'indice sans porteuse factuelle', () => {
  const {events} = build([[{agent: 'claude'}, (i) => i.addContributions([
    C('a1', {sources: [S('https://a.org/1'), S('https://b.org/1')]}), C('a2', {sources: [S('https://c.org/1'), S('https://d.org/1')]}),
    C('a3', {sources: [S('https://e.org/1'), S('https://f.org/1')]}), C('a4'),
  ])]]);
  const reg = verify(events, {});
  const g = globalIndex(reg, scoreT(reg), CFG);
  // moyenne (90×3 + 35)/4 = 76,25 ; plafond 35 + 20 = 55
  assert.equal(g.indice, 55);
  assert.equal(g.maillon_faible.id, 'C-004');
  assert.deepEqual([g.couverture.verifiees, g.couverture.total], [3, 4]);
  const {reg: r2} = build([[{agent: 'claude'}, (i) => i.addContributions([C('a1', {type: 'idee'})])]]);
  assert.equal(globalIndex(r2, scoreT(r2), CFG).indice, null);
});

test('vérification de citation : normalisation des accents et guillemets, approximatif, absent', () => {
  const page = htmlToText('<p>L&#8217;étude montre que le &laquo;&nbsp;draw&nbsp;&raquo; roule plus loin après l’impact, selon les mesures.</p><script>x</script>');
  assert.equal(matchExcerpt(page, "L'etude montre que le « draw » roule plus loin").extrait, 'trouve');
  assert.equal(matchExcerpt(page, 'montre que le draw roule plus loin après l’impact selon les experts').extrait, 'approx');
  assert.equal(matchExcerpt(page, 'le fade est toujours plus long que le draw chez les amateurs').extrait, 'absent');
  assert.equal(matchExcerpt(page, 'court').extrait, 'absent');
});

test('garde-fou et heure de reprise', () => {
  assert.deepEqual(guard('écris à jean.dupont@exemple.fr'), ['adresse e-mail']);
  assert.deepEqual(guard('Est-ce qu\'un draw est plus long qu\'un fade au golf ?'), []);
  const now = new Date('2026-11-25T08:00:00');
  assert.equal(new Date(retryAtOf('try again at 11:40 AM', now)).getHours(), 11);
  assert.equal(new Date(retryAtOf('try again at 1:05 PM', now)).getHours(), 13);
  assert.equal(retryAtOf('rien'), null);
});

test('registre vide', () => {
  assert.deepEqual(Object.keys(emptyRegistry()).sort(), ['confirmations', 'contributions', 'doublons', 'objections', 'preuves', 'rejets', 'remarques', 'sources']);
});
