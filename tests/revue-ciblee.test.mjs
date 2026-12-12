// Revue ciblée (DUEL-020 à 022) : non-régression des trois scénarios exécutés par GPT. Tous [simulé] : registre en
// mémoire, vérifications de pages simulées, aucun réseau, aucun appel aux modèles.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Ingest, fold, viewContribution} from '../src/registry.mjs';
import {globalIndex, objectionStates, scoreAll} from '../src/scoring.mjs';

const evalNull = {faisabilite: null, interet: null, pertinence: null, conditions_validation: null, probabilite: null, horizon: null};
const C = (ref, extra = {}) => ({ref, type: 'fait', texte: `texte ${ref}`, porteuse: true, confiance: 50, depend_de: [], sources: [], evaluation: evalNull, ...extra});
const S = (url, extrait = 'une citation suffisamment longue pour être vérifiée') => ({url, titre: 't', extrait, type_source: 'scientifique', date: null, origine: null});

function lab() {
  let events = [];
  return {
    get reg() { return fold(events); },
    step(agent, fn) { const ing = new Ingest(fold(events), {etape: 'x', agent, modele: 'm'}); fn(ing); events = events.concat(ing.events); return ing; },
    verify() { // pages accessibles, citations retrouvées (la citation hors sujet est AUTHENTIQUE)
      const reg = fold(events);
      for (const s of Object.values(reg.sources)) if (!s.verification) events.push({type: 'verification.source', source: s.id, statut: 'accessible'});
      for (const p of Object.values(reg.preuves)) if (!p.verification) events.push({type: 'verification.preuve', preuve: p.id, extrait: 'trouve'});
    },
    score(id) { return scoreAll(fold(events))[id]; },
  };
}

test('[simulé] DUEL-020 : objection avec citation authentique mais hors sujet → aucune pénalité tant que la pertinence n\'est pas établie', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([C('a1', {texte: 'Le draw va plus loin en vol', sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]})]));
  L.verify();
  assert.equal(L.score('C-001').score, 90, 'avant objection');
  L.step('gpt', (i) => i.addObjections([{cible: 'C-001', categorie: 'factuel', force: 'refutation', argument: 'contredit',
    sources: [S('https://www.nature.com/hors-sujet', 'Les abeilles communiquent par une danse frétillante')], dependances_proposees: []}]));
  L.verify();
  assert.equal(L.score('C-001').score, 90, 'après objection : citation authentique, pertinence non établie');
  assert.equal(objectionStates(L.reg)['O-001'].etat, 'non_tranchee');
  L.step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'rejete', justification: 'citation sans rapport avec le golf', action: 'maintenir', nouveau_texte: null, sources: []}]));
  const sc = L.score('C-001');
  assert.equal(sc.score, 90, 'après rejet motivé pour absence de pertinence');
  assert.equal(sc.diagnostic, 'contestee', 'désaccord signalé');
  assert.ok(sc.regles.some((r) => /pertinence non établie/.test(r)));
  const st = objectionStates(L.reg)['O-001'];
  assert.equal(st.etat, 'contestee');
  assert.equal(st.effet, null);
  assert.ok(!st.demontree, 'preuve authentique ≠ réfutation démontrée');
  assert.deepEqual(globalIndex(L.reg, scoreAll(L.reg)).desaccords_porteurs, ['O-001'], 'désaccord conservé dans le registre');
  // Pertinence reconnue par l'auteur : la réfutation est démontrée et plafonne.
  const L2 = lab();
  L2.step('claude', (i) => i.addContributions([C('a1', {sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]})]));
  L2.step('gpt', (i) => i.addObjections([{cible: 'C-001', categorie: 'factuel', force: 'refutation', argument: 'x', sources: [S('https://www.nature.com/x')], dependances_proposees: []}]));
  L2.verify();
  L2.step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'accepte', justification: 'oui', action: 'maintenir', nouveau_texte: null, sources: []}]));
  assert.equal(L2.score('C-001').score, 30);
  assert.equal(L2.score('C-001').diagnostic, 'contredite');
});

const conso = (L, nouveau, recite) => {
  L.step('claude', (i) => i.addContributions([C('a1', {texte: 'La voiture consomme 6 litres aux 100 km',
    sources: [S('https://doi.org/10.1/a', 'consommation mesurée : 6 litres aux 100 km'), S('https://arxiv.org/abs/1', 'nous obtenons 6 litres aux 100 km')]})]));
  L.step('gpt', (i) => i.addObjections([{cible: 'C-001', categorie: 'chiffre', force: 'refutation', argument: 'erreur', sources: [S('https://www.nature.com/x', 'environ 8 litres aux 100 km')], dependances_proposees: []}]));
  L.verify();
  L.step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'accepte', justification: 'oui', action: 'corriger', nouveau_texte: nouveau, sources: recite}]));
  L.verify();
};

test('[simulé] DUEL-021 : correction 6 → 8 litres avec les anciennes preuves re-citées → écartées, pas 90', () => {
  const L = lab();
  assert.equal((() => { const L0 = lab(); L0.step('claude', (i) => i.addContributions([C('a1', {texte: 'La voiture consomme 6 litres aux 100 km',
    sources: [S('https://doi.org/10.1/a', 'consommation mesurée : 6 litres aux 100 km'), S('https://arxiv.org/abs/1', 'nous obtenons 6 litres aux 100 km')]})])); L0.verify(); return L0.score('C-001').score; })(), 90, 'v1 soutenue');
  conso(L, 'La voiture consomme 8 litres aux 100 km', [S('https://doi.org/10.1/a', 'consommation mesurée : 6 litres aux 100 km'), S('https://arxiv.org/abs/1', 'nous obtenons 6 litres aux 100 km')]);
  const sc = L.score('C-001');
  assert.equal(sc.score, 35, 'aucune preuve active pour la v2 (citations retrouvées mais incompatibles)');
  assert.equal(sc.diagnostic, 'preuve_insuffisante');
  assert.equal(sc.regles.filter((r) => /incompatible, non comptée/.test(r)).length, 2);
  assert.match(viewContribution(L.reg, L.reg.contributions['C-001']), /INCOMPATIBLE : la citation porte les valeurs de l'ancienne version \(6 litre\)/);
  // Un contrôle « pertinente » ne peut pas réactiver une preuve mécaniquement incompatible.
  L.step('gpt', (i) => i.addControles([{preuve: 'P-004', verdict: 'pertinente', justification: 'x'}]));
  assert.equal(L.reg.rejets.at(-1).raison, "contrôle d'une preuve qui n'est pas provisoire");
});

test('[simulé] DUEL-021 : ancienne citation sans chiffres re-citée → provisoire jusqu\'au contrôle contradictoire d\'un autre agent', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([C('a1', {texte: 'Le draw va plus loin que le fade',
    sources: [S('https://doi.org/10.1/a', 'le draw a moins de backspin'), S('https://arxiv.org/abs/1', 'spin plus faible pour le draw')]})]));
  L.step('gpt', (i) => i.addObjections([{cible: 'C-001', categorie: 'factuel', force: 'refutation', argument: 'conditions', sources: [S('https://www.nature.com/x')], dependances_proposees: []}]));
  L.verify();
  L.step('claude', (i) => i.addResponses([{objection: 'O-001', decision: 'partiel', justification: 'oui', action: 'corriger', nouveau_texte: 'Le draw roule plus loin que le fade sur sol ferme',
    sources: [S('https://doi.org/10.1/a', 'le draw a moins de backspin'), S('https://arxiv.org/abs/1', 'spin plus faible pour le draw')]}]));
  L.verify();
  assert.equal(L.score('C-001').score, 35, 'citations retrouvées mais provisoires : ne comptent pas');
  assert.match(viewContribution(L.reg, L.reg.contributions['C-001']), /PROVISOIRE/);
  // Contrôle refusé : l'auteur ne contrôle pas sa propre preuve.
  L.step('claude', (i) => i.addControles([{preuve: 'P-004', verdict: 'pertinente', justification: 'moi'}]));
  assert.match(L.reg.rejets.at(-1).raison, /sa propre preuve/);
  // Contrôle contradictoire par l'autre agent : une preuve jugée pertinente, l'autre non.
  L.step('gpt', (i) => i.addControles([{preuve: 'P-004', verdict: 'pertinente', justification: 'le moindre backspin explique le roulement'},
    {preuve: 'P-005', verdict: 'non_pertinente', justification: 'ne parle pas du roulement'}]));
  const sc = L.score('C-001');
  assert.equal(sc.score, 75, 'une seule preuve réactivée : une origine');
  assert.ok(sc.regles.some((r) => /P-005 non_pertinente/.test(r)));
  assert.equal(L.reg.preuves['P-004'].controle.agent, 'gpt');
});

test('[simulé] DUEL-022 : « va plus loin » / « va moins loin » proposés en doublon → tracés, sans effet sur les indices', () => {
  const L = lab();
  L.step('claude', (i) => i.addContributions([C('a1', {texte: 'Le draw va plus loin en vol.', sources: [S('https://doi.org/10.1/a'), S('https://arxiv.org/abs/1')]})]));
  L.step('claude', (i) => i.addContributions([C('a2', {texte: 'Le draw va moins loin en vol.'})]));
  L.verify();
  const before = globalIndex(L.reg, scoreAll(L.reg));
  L.step('gpt', (i) => i.addDoublons([{ids: ['C-001', 'C-002'], justification: 'même sujet'}]));
  const reg = L.reg;
  assert.equal(reg.doublons.length, 1, 'proposition conservée et tracée');
  assert.equal(reg.doublons[0].agent, 'gpt');
  assert.equal(reg.doublons[0].confirme, false);
  const after = globalIndex(reg, scoreAll(reg));
  assert.equal(after.doublons_fusionnes, 0);
  assert.deepEqual([after.indice, after.dossier.nb, after.reponse_principale.nb], [before.indice, before.dossier.nb, before.reponse_principale.nb], 'aucun effet sur le calcul');
  assert.equal(after.indice, 55, 'la contradictoire faible (35) reste comptée, pas masquée par la meilleure note');
  // Le même agent ne peut pas confirmer sa propre proposition.
  L.step('gpt', (i) => i.addDoublons([{ids: ['C-002', 'C-001'], justification: 'encore'}]));
  assert.equal(L.reg.doublons[0].confirme, false);
  assert.match(L.reg.rejets.at(-1).raison, /déjà proposé par cet agent/);
});
