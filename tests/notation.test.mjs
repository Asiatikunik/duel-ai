// Lot B — notation, preuves versionnées, objections, dépendances, qualification des sources, doublons.
// Tous [simulé] : registre construit en mémoire, vérifications de pages simulées, aucun réseau.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Ingest, fold, quantities} from '../src/registry.mjs';
import {DEFAULT_SCORING, globalIndex, objectionStates, scoreAll} from '../src/scoring.mjs';
import {inaccessibleObstacle, matchExcerpt, pageObstacle} from '../src/sources.mjs';

const evalNull = {faisabilite: null, interet: null, pertinence: null, conditions_validation: null, probabilite: null, horizon: null};
const C = (ref, extra = {}) => ({ref, type: 'fait', texte: `texte ${ref}`, porteuse: true, confiance: 50, depend_de: [], sources: [], evaluation: evalNull, ...extra});
const S = (url, type_source = 'scientifique', extra = {}) => ({url, titre: 't', extrait: 'une citation suffisamment longue pour être vérifiée', type_source, date: null, origine: null, ...extra});
const O = (cible, extra = {}) => ({cible, categorie: 'factuel', force: 'refutation', argument: 'argument', sources: [], dependances_proposees: [], ...extra});

// Registre incrémental : ingestion par lots, puis vérifications simulées (par défaut page accessible, citation trouvée).
function lab() {
  let events = [];
  const api = {
    get reg() { return fold(events); },
    step(agent, fn) { const ing = new Ingest(fold(events), {etape: 'x', agent, modele: 'm'}); fn(ing); events = events.concat(ing.events); return ing; },
    verify({sources = {}, preuves = {}} = {}) {
      const reg = fold(events);
      for (const s of Object.values(reg.sources)) if (!s.verification) events.push({type: 'verification.source', source: s.id, statut: 'accessible', ...sources[s.id]});
      for (const p of Object.values(reg.preuves)) if (!p.verification) events.push({type: 'verification.preuve', preuve: p.id, extrait: 'trouve', ...(preuves[p.id] ? {extrait: preuves[p.id]} : {})});
      return api;
    },
    scores(cfg = DEFAULT_SCORING) { return scoreAll(fold(events), cfg); },
  };
  return api;
}

// --- DUEL-005 : preuves liées à la version exacte -------------------------------------------------------
test('[simulé] DUEL-005 : preuves pour et contre liées à la version ; après correction, inactives sauf re-citation vérifiée', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([C('a1', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]})]));
  L.step('gpt', (i) => i.addObjections([O('C-001', {sources: [S('https://www.nature.com/x')]})]));
  L.verify();
  assert.equal(L.scores()['C-001'].score, 90, 'contre-preuve authentique sans réponse (v1) : pertinence non établie, sans pénalité (DUEL-020)');
  // Correction SANS re-citation : les preuves de la v1 (pour et contre) sont inactives ; la v2 n'a aucune source.
  L.step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'accepte', justification: 'j', action: 'corriger', nouveau_texte: 'texte v2', sources: []}]));
  let sc = L.scores()['C-001'];
  assert.equal(sc.score, 35, 'v2 sans preuve active');
  assert.ok(sc.regles.some((r) => /2 preuve\(s\) d'une version antérieure inactive/.test(r)));
  assert.ok(!sc.regles.some((r) => /O-001/.test(r)), 'la contre-preuve de la v1 ne vise plus la v2');
  // Soutien de la v2 : nouvelle citation liée à la v2, revérifiée par le code (une ancienne citation re-citée telle quelle
  // reste provisoire : voir revue-ciblee.test.mjs, DUEL-021).
  const L2 = lab();
  L2.step('claude', (i) => i.addContributions([C('a1', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]})]));
  L2.step('gpt', (i) => i.addObjections([O('C-001', {sources: [S('https://www.nature.com/x')]})]));
  L2.verify();
  L2.step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'accepte', justification: 'j', action: 'corriger', nouveau_texte: 'texte v2',
    sources: [S('https://doi.org/10.1/a', 'scientifique', {extrait: 'nouvelle citation qui énonce le texte v2'}), S('https://arxiv.org/abs/1', 'scientifique', {extrait: 'autre citation qui énonce le texte v2'})]}]));
  const pending = L2.scores()['C-001'];
  assert.equal(pending.score, 60, 'avant vérification de la re-citation : obstacle technique (vérification non faite)');
  assert.equal(pending.diagnostic, 'obstacle_technique');
  L2.verify({preuves: {'P-005': 'absent'}});
  assert.equal(L2.scores()['C-001'].score, 75, 'une seule re-citation retrouvée : une origine');
  const reg = L2.reg;
  assert.deepEqual(reg.contributions['C-001'].preuves.map((p) => reg.preuves[p].version), [1, 1, 2, 2]);
  assert.equal(reg.preuves['P-003'].version, 1, 'contre-preuve liée à la v1, conservée');
});

// Attendu modifié par DUEL-020 : une contre-preuve authentique contestée ne plafonne plus (désaccord tracé, sans pénalité).
test('[simulé] DUEL-005 / DUEL-020 : une contre-preuve authentique contestée reste un désaccord tracé, sans effet sur la note', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([C('a1', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]})]));
  L.step('gpt', (i) => i.addObjections([O('C-001', {sources: [S('https://www.nature.com/x')]})]));
  L.verify();
  L.step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'rejete', justification: 'non pertinent', action: 'maintenir', nouveau_texte: null, sources: []}]));
  assert.equal(L.scores()['C-001'].score, 90);
  assert.equal(L.scores()['C-001'].diagnostic, 'contestee');
  assert.equal(objectionStates(L.reg)['O-001'].etat, 'contestee');
  assert.deepEqual(globalIndex(L.reg, L.scores()).desaccords_porteurs, ['O-001'], 'désaccord conservé');
});

// --- §6 : objections ---------------------------------------------------------------------------------
test('[simulé] §6 : seule une objection démontrée pénalise ; acceptation seule, contre-preuve introuvable, affaiblissement sans preuve : sans effet', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((r, k) => C(r, {sources: [S(`https://doi.org/10.1/${k}`), S(`https://arxiv.org/abs/${k}`)]}))));
  L.step('gpt', (i) => i.addObjections([
    O('C-001', {sources: [S('https://www.nature.com/1')]}), // authentique, acceptée, non corrigée → démontrée
    O('C-002', {sources: []}), // factuelle sans source (requalifiée), acceptée → non démontrée
    O('C-003', {sources: [S('https://www.nature.com/3')]}), // contre-preuve introuvable → invalidée
    O('C-004', {categorie: 'raisonnement'}), // erreur de raisonnement reconnue → établie sans source
    O('C-005', {categorie: 'raisonnement'}), // raisonnement contesté, sans démonstration → sans effet
    O('C-006', {force: 'affaiblissement'}), // affaiblissement sans preuve (X3) → sans effet
  ]));
  L.verify({preuves: {'P-014': 'absent'}});
  L.step('claude', (i) => i.addResponses(['O-001', 'O-002', 'O-003', 'O-004', 'O-005', 'O-006'].map((o, k) => ({objection: o,
    decision: k === 4 || k === 5 ? 'rejete' : 'accepte', justification: 'j', action: 'maintenir', nouveau_texte: null, sources: []}))));
  const sc = L.scores();
  const st = objectionStates(L.reg);
  assert.deepEqual(['O-001', 'O-002', 'O-003', 'O-004', 'O-005', 'O-006'].map((o) => st[o].etat),
    ['demontree', 'acceptee_non_demontree', 'refutee', 'reconnue', 'rejetee_non_demontree', 'rejetee_non_demontree']);
  assert.equal(sc['C-001'].score, 30);
  assert.equal(sc['C-001'].diagnostic, 'contredite');
  assert.equal(sc['C-002'].score, 90, 'acceptation seule : information, pas une preuve');
  assert.equal(sc['C-003'].score, 90, 'contre-preuve introuvable : objection invalidée');
  assert.equal(sc['C-004'].score, 30, 'erreur logique établie sans source externe');
  assert.equal(sc['C-005'].score, 90);
  assert.equal(sc['C-006'].score, 90, 'X3 : affaiblissement non démontré sans pénalité');
});

test('[simulé] §6 : une citation retrouvée n\'est pas une réfutation valide si l\'auteur en conteste la pertinence (non tranché, pas démontré)', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([C('a1', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]})]));
  L.step('gpt', (i) => i.addObjections([O('C-001', {sources: [S('https://www.nature.com/x')]})]));
  L.verify();
  L.step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'rejete', justification: 'autre périmètre', action: 'maintenir', nouveau_texte: null, sources: []}]));
  const st = objectionStates(L.reg)['O-001'];
  assert.equal(st.demontree, undefined);
  assert.equal(L.scores()['C-001'].diagnostic, 'contestee');
});

// --- DUEL-006 : dépendances --------------------------------------------------------------------------
test('[simulé] DUEL-006 : prémisse retirée, circulaire ou non factuelle → plafond 35 ; dépendances corrigées par objection acceptée', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([
    C('a1', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]}),
    C('a2', {type: 'deduction', depend_de: ['a1']}),
    C('a3', {type: 'hypothese'}),
    C('a4', {type: 'deduction', depend_de: ['a3']}),
    C('a5', {type: 'recommandation', depend_de: ['a1']}),
    C('a6', {sources: [S('https://doi.org/10.1/b'), S('https://arxiv.org/abs/2')]}),
  ]));
  L.verify();
  assert.equal(L.scores()['C-002'].score, 70);
  assert.equal(L.scores()['C-004'].score, 35, 'prémisse non factuelle (hypothèse)');
  L.step('gpt', (i) => i.addObjections([O('C-001', {sources: [S('https://www.nature.com/x')]})]));
  L.step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'accepte', justification: 'j', action: 'retirer', nouveau_texte: null, sources: []}]));
  L.verify();
  let sc = L.scores();
  assert.equal(sc['C-002'].score, 35, 'prémisse retirée');
  assert.equal(sc['C-002'].diagnostic, 'premisse_invalide');
  assert.ok(sc['C-002'].regles.some((r) => r.includes('C-001 : prémisse retirée')));
  assert.equal(sc['C-005'].premisses, 35, 'recommandation fondée sur une prémisse retirée');
  // Objection « dependance » acceptée : C-002 dépend désormais de C-006.
  L.step('gpt', (i) => i.addObjections([O('C-002', {categorie: 'dependance', force: 'affaiblissement', dependances_proposees: ['C-006', 'C-999']})]));
  L.step('claude', (i) => i.addResponses([{objection: 'O-002', decision: 'accepte', justification: 'j', action: 'maintenir', nouveau_texte: null, sources: []}]));
  const reg = L.reg;
  assert.deepEqual(reg.contributions['C-002'].depend_de, ['C-006']);
  assert.deepEqual(reg.contributions['C-002'].dependances_historique[0].avant, ['C-001']);
  assert.ok(reg.rejets.some((r) => r.element === 'C-999'), 'dépendance proposée inexistante refusée');
  assert.equal(L.scores()['C-002'].score, 70);
  // Cycle : deux déductions qui dépendent l'une de l'autre.
  const Lc = lab();
  Lc.step('claude', (i) => i.addContributions([C('x1', {type: 'deduction', depend_de: ['x2']}), C('x2', {type: 'deduction', depend_de: ['x1']})]));
  assert.ok(Lc.scores()['C-001'].score <= 35 && Lc.scores()['C-002'].score <= 35);
});

// --- DUEL-007 / §5 : qualification des sources ---------------------------------------------------------
test('[simulé] DUEL-007 : type déclaré non confirmé par le domaine → 70 au plus ; domaine d\'un autre type → valeur la plus basse', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([
    C('a1', {sources: [S('https://blog.example.com/a'), S('https://monsite.example.net/b')]}),
    C('a2', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]}),
    C('a3', {sources: [S('https://www.nasa.gov/a'), S('https://www.energy.gov/b')]}),
  ]));
  L.verify();
  const sc = L.scores();
  assert.equal(sc['C-001'].score, 70);
  assert.ok(sc['C-001'].regles.some((r) => r.includes('non confirmé')));
  assert.equal(sc['C-002'].score, 90);
  assert.equal(sc['C-003'].score, 85, 'déclaré scientifique sur un .gov : niveau institutionnel');
});

test('[simulé] §5 : exception « origine unique » (85) seulement avec domaine reconnu ET autorité attestée par un autre agent ET pertinence non contestée', () => {
  const build = ({url = 'https://doi.org/10.1/a', attest = 'gpt', sourceObjection = false} = {}) => {
    const L = lab();
    L.step('claude', (i) => i.addContributions([C('a1', {sources: [S(url)]})]));
    L.verify();
    if (attest) L.step(attest, (i) => i.addConfirmations([{cible: 'C-001', argument: 'a', sources: [], autorite_sources: [{source: 'S-001', justification: 'revue de référence du domaine'}]}]));
    if (sourceObjection) L.step('gpt', (i) => i.addObjections([O('C-001', {categorie: 'source', force: 'doute'}), O('C-001', {categorie: 'source', force: 'affaiblissement'})]));
    return L;
  };
  assert.equal(build({attest: null}).scores()['C-001'].score, 75, 'domaine reconnu seul : pas d\'exception');
  assert.equal(build().scores()['C-001'].score, 85);
  assert.equal(build({url: 'https://blog.example.com/a', attest: 'gpt'}).scores()['C-001'].score, 75, 'attestation sans domaine reconnu : type retenu, mais pas d\'exception');
  const own = build({attest: 'claude'});
  assert.equal(own.scores()['C-001'].score, 75);
  assert.ok(own.reg.rejets.some((r) => r.raison.includes('confirmation de sa propre contribution')));
  assert.equal(build({sourceObjection: true}).scores()['C-001'].score, 75, 'pertinence contestée : pas d\'exception');
});

// --- DUEL-008 / DUEL-014 : indépendance des origines ---------------------------------------------------
test('[simulé] DUEL-008 : une preuve non vérifiable ne compte pas comme origine indépendante', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([C('a1', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/pdf/1.pdf')]})]));
  L.verify({sources: {'S-002': {statut: 'non_verifiable', obstacle: 'contenu non textuel (application/pdf)'}}, preuves: {'P-002': 'non_verifiable'}});
  assert.equal(L.scores()['C-001'].score, 75);
});

test('[simulé] DUEL-014 : même domaine avec deux origines déclarées = une origine ; domaines différents de même origine déclarée = une origine', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([
    C('a1', {sources: [S('https://doi.org/10.1/a', 'scientifique', {origine: 'Étude A'}), S('https://doi.org/10.1/b', 'scientifique', {origine: 'Étude B'})]}),
    C('a2', {sources: [S('https://doi.org/10.2/a', 'scientifique', {origine: 'Étude C'}), S('https://arxiv.org/abs/9', 'scientifique', {origine: 'étude c'})]}),
    C('a3', {sources: [S('https://doi.org/10.3/a'), S('https://arxiv.org/abs/3')]}),
  ]));
  L.verify();
  const sc = L.scores();
  assert.equal(sc['C-001'].score, 75);
  assert.equal(sc['C-002'].score, 75);
  assert.equal(sc['C-003'].score, 90);
});

// --- X2 / X6 : obstacle technique, preuve insuffisante, affirmation fausse ----------------------------------
test('[simulé] X2/X6 : obstacle technique (60, statut explicite) distinct de la page introuvable (30) et de la citation absente (45)', () => {
  assert.match(inaccessibleObstacle({statut: 'inaccessible', http: null, erreur: 'délai dépassé'}), /délai/);
  assert.match(inaccessibleObstacle({statut: 'inaccessible', http: 503}), /503/);
  assert.equal(inaccessibleObstacle({statut: 'inaccessible', http: 404}), null);
  assert.equal(inaccessibleObstacle({statut: 'inaccessible', http: null, erreur: 'getaddrinfo ENOTFOUND x.example'}), null);
  assert.match(pageObstacle({texte: '<div id="root"></div> Please enable JavaScript'}), /JavaScript/);
  assert.equal(pageObstacle({texte: 'contenu '.repeat(200)}), null);
  const L = lab();
  L.step('claude', (i) => i.addContributions(['a', 'b', 'c', 'd'].map((r, k) => C(r, {sources: [S(`https://doi.org/10.9/${k}`, 'scientifique')]}))));
  L.verify({sources: {'S-001': {statut: 'inaccessible', erreur: 'délai dépassé', obstacle: 'délai dépassé'}, 'S-002': {statut: 'inaccessible', http: 404}},
    preuves: {'P-003': 'obstacle', 'P-004': 'absent'}});
  const sc = L.scores();
  assert.deepEqual(['C-001', 'C-002', 'C-003', 'C-004'].map((id) => [sc[id].score, sc[id].diagnostic]),
    [[60, 'obstacle_technique'], [30, 'preuve_insuffisante'], [60, 'obstacle_technique'], [45, 'preuve_insuffisante']]);
  assert.ok(sc['C-001'].regles[0].includes('obstacle technique : délai dépassé'));
});

// --- DUEL-017 : normalisation des citations -------------------------------------------------------------
test('[simulé] DUEL-017 : signe, comparateurs et décimales conservés ; un chiffre changé n\'est jamais « approximatif »', () => {
  const page = 'Au driver, un angle d\'attaque de 3° vers le haut et un spin loft de 12,5° maximisent la distance de vol pour ce joueur testé.';
  assert.equal(matchExcerpt(page, 'un angle d\'attaque de -3° vers le haut').extrait, 'absent');
  assert.equal(matchExcerpt(page, 'un angle d\'attaque de 3° vers le haut').extrait, 'trouve');
  assert.equal(matchExcerpt(page, 'un spin loft de 12.5° maximisent la distance').extrait, 'trouve', 'virgule ou point décimal');
  assert.equal(matchExcerpt('la vitesse est < 100 mph dans ce cas précis observé', 'la vitesse est > 100 mph dans ce cas').extrait, 'absent');
  const long = 'Au driver, un angle d\'attaque de -3° vers le haut et un spin loft de 12,5° maximisent la distance de vol pour ce joueur testé.';
  const r = matchExcerpt(page, long);
  assert.equal(r.extrait, 'absent');
  assert.match(r.note ?? '', /-3/);
});

// --- §7 : doublons ---------------------------------------------------------------------------------------
// Attendu modifié par DUEL-022 : un groupe proposé ne compte qu'une fois qu'après confirmation par un autre agent.
test('[simulé] §7 : doublons équivalents comptés une fois après confirmation, originaux conservés ; nuances chiffrées, types différents refusés', () => {
  assert.deepEqual(quantities('carry de 230 yards à 2 500 tr/min'), ['230 yard', '2500 tr/min']);
  const L = lab();
  L.step('claude', (i) => i.addContributions([
    C('a1', {texte: 'Le draw roule plus de 10 m sur sol ferme', sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]}),
    C('a2', {texte: 'Carry identique à paramètres égaux'}),
  ]));
  L.step('gpt', (i) => i.addContributions([
    C('b1', {texte: 'Sur sol ferme, le draw roule de plus de 10 m'}),
    C('b2', {texte: 'Le draw roule plus de 15 m sur sol ferme'}),
    C('b3', {type: 'estimation', texte: 'Carry identique à paramètres égaux, environ'}),
  ]));
  L.verify();
  const before = globalIndex(L.reg, L.scores());
  L.step('claude', (i) => i.addDoublons([
    {ids: ['C-001', 'C-003'], justification: 'même affirmation, mêmes conditions'},
    {ids: ['C-001', 'C-004'], justification: 'chiffre différent'},
    {ids: ['C-002', 'C-005'], justification: 'types différents'},
  ]));
  const reg = L.reg;
  assert.equal(reg.doublons.length, 1);
  assert.ok(reg.rejets.some((r) => r.raison.includes('chiffres, unités ou dates différents')));
  assert.ok(reg.rejets.some((r) => r.raison.includes('types différents')));
  assert.ok(reg.contributions['C-003'] && reg.contributions['C-003'].agent === 'gpt', 'contribution d\'origine conservée');
  assert.equal(globalIndex(reg, scoreAll(reg)).doublons_fusionnes, 0, 'proposé seulement : sans effet');
  L.step('gpt', (i) => i.addDoublons([{ids: ['C-003', 'C-001'], justification: 'équivalence confirmée'}]));
  assert.ok(L.reg.doublons[0].confirme);
  const after = globalIndex(L.reg, L.scores());
  assert.equal(after.doublons_fusionnes, 1);
  assert.equal(after.nb_porteuses_factuelles, before.nb_porteuses_factuelles - 1);
});
