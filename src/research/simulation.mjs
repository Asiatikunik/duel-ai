// Agents et web SIMULÉS pour la recherche : aucun appel réel, aucun accès réseau. Les adaptateurs portent le nom « fake » :
// l'exécution est donc de nature « simulation » (bandeau dans le rapport, aucune mesure réelle).
const page = (phrases) => `<html><body>${phrases.map((p) => `<p>${p}</p>`).join('')}${'<p>Texte de remplissage de la page simulée pour dépasser le seuil de page presque vide.</p>'.repeat(8)}</body></html>`;

export const PAGES = {
  'https://officiel.example.org/histoire': page(['Le projet Aurore a été publié en 2015 par la fondation Boréale.', 'La version 2.0 est sortie en mars 2018.']),
  'https://presse.example.net/aurore': page(['Le projet Aurore a été publié en 2015 par la fondation Boréale.', 'La fondation Boréale compte 40 contributeurs.']),
  'https://archive.example.com/aurore-v2': page(['La version 2.0 est sortie en mars 2018.']),
};

export const fetchSimule = async (url) => {
  const corps = PAGES[String(url)];
  return corps ? new Response(corps, {status: 200, headers: {'content-type': 'text/html; charset=utf-8'}}) : new Response('absent', {status: 404, headers: {'content-type': 'text/html'}});
};

const src = (url, extrait, type_source = 'institutionnel') => ({url, titre: 'Page simulée', auteur: null, date_publication: null, extrait, type_source, origine: null});
const affirmation = (texte, sources, sq = 'sq1', type = 'fait', entites = []) => ({texte, type, sous_question: sq, date: null, entites, sources});

export const SORTIES = {
  r_plan: () => ({objectif: 'Retracer l\'histoire du projet Aurore (sujet synthétique)', perimetre: 'projet fictif Aurore', sous_questions: [{id: 'sq1', texte: 'Quand et par qui le projet a-t-il été publié ?'}, {id: 'sq2', texte: 'Quand est sortie la version 2.0 ?'}],
    axes: ['origine', 'versions'], entites_connues: ['Aurore'], hypotheses: [], types_preuves: ['annonces'], langues: ['fr'], sources_prioritaires: ['site officiel'], criteres_couverture: ['une preuve vérifiée par sous-question'], criteres_arret: ['couverture'], risques: ['sujet synthétique'],
    missions: [{specialisation: 'officielle', question: 'Date et auteur de la première publication du projet Aurore', sous_questions: ['sq1'], langues: ['fr'], types_sources: ['officiel']},
      {specialisation: 'historique', question: 'Date de sortie de la version 2.0 du logiciel Aurore dans les archives', sous_questions: ['sq2'], langues: ['fr'], types_sources: ['archive']}]}),
  r_mission: (prompt) => {
    const v2 = /version 2\.0 du logiciel/.test(prompt);
    return {resume: 'résultat simulé', affirmations: v2
      ? [affirmation('La version 2.0 du projet Aurore est sortie en mars 2018', [src('https://archive.example.com/aurore-v2', 'La version 2.0 est sortie en mars 2018.', 'primaire')], 'sq2', 'date', ['Aurore'])]
      : [affirmation('Le projet Aurore a été publié en 2015 par la fondation Boréale', [src('https://officiel.example.org/histoire', 'Le projet Aurore a été publié en 2015 par la fondation Boréale.'),
        src('https://presse.example.net/aurore', 'Le projet Aurore a été publié en 2015 par la fondation Boréale.', 'presse')], 'sq1', 'fait', ['Aurore', 'fondation Boréale'])],
    entites: [{nom: 'Aurore', type: 'produit', qualificatif: 'logiciel fictif'}, {nom: 'fondation Boréale', type: 'organisation', qualificatif: null}],
    relations: [{de: 'fondation Boréale', relation: 'a_publie', vers: 'Aurore', affirmation: v2 ? null : 0}], contradictions: [], limites: [], sources_inaccessibles: [], pistes: []};
  },
  r_revue: (prompt) => ({examens: prompt.split(/^(?=A-\d+ \[)/m).filter((b) => /^A-\d+ \[/.test(b)).map((b) => ({affirmation: /^A-\d+/.exec(b)[0], verdict: 'soutient', preuves: [...b.matchAll(/^ +(P-\d+) /gm)].map((m) => m[1]),
    commentaire: 'extrait concordant (simulé)', contre_sources: []})), contradictions: [], doublons: []}),
  r_lead: () => ({analyse: 'rien de plus à chercher (simulé)', couverture: [], missions: [], arreter: true, raison_arret: 'simulation'}),
  r_synthese: (prompt) => {
    const ids = [...new Set(prompt.match(/\bA-\d{3}\b/g) ?? [])];
    return {resume: 'Synthèse simulée.', axes: [{titre: 'Origine et versions', texte: 'Voir les affirmations citées.', affirmations: ids}], chronologie: [{date: '2015', texte: 'Première publication', affirmations: ids.slice(0, 1)}],
      hypotheses: [], informations_manquantes: [], limites: ['simulation'], prochaines_recherches: []};
  },
};

// `scenario(role, {agent, prompt, n})` peut renvoyer {sortie} ou {errorKind, retryAt, latenceMs} pour les tests de pannes.
export function adaptateursSimules(config, {scenario = null, appels = []} = {}) {
  return Object.fromEntries(Object.entries(config.agents).filter(([, a]) => a.enabled).map(([nom]) => [nom, {
    name: 'fake',
    async run({prompt, role, web}) {
      appels.push({agent: nom, role, web, prompt});
      const s = scenario?.(role, {agent: nom, prompt, n: appels.length}) ?? {};
      if (s.latenceMs) await new Promise((r) => setTimeout(r, s.latenceMs));
      const base = {modele: `${nom}-simule`, durationSec: 0.1, anomalies: [], retryAt: s.retryAt ?? null, raw: {stdout: '', stderr: '', code: 0},
        usage: {entree: 1000, entree_neuve: 1000, cache_lu: 0, cache_ecrit: 0, sortie: 200, raisonnement: null, recherches_web: web ? 2 : 0}};
      if (s.errorKind) return {...base, ok: false, errorKind: s.errorKind, error: `panne simulée (${s.errorKind})`, output: null, usage: null};
      return {...base, ok: true, errorKind: null, error: null, output: s.sortie ?? SORTIES[role](prompt)};
    },
  }]));
}
