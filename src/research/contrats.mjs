// Deep Research V1 — contrats : profils, spécialisations, statuts, schémas imposés aux agents.
// Même format strict que src/schemas.mjs (tous les champs requis, aucun champ libre, facultatif = null).
import {SOURCE_TYPES} from '../schemas.mjs';

const str = {type: 'string'};
const strN = {type: ['string', 'null']};
const intN = {type: ['integer', 'null']};
const arr = (items) => ({type: 'array', items});
const obj = (properties) => ({type: 'object', additionalProperties: false, required: Object.keys(properties), properties});
const en = (...values) => ({type: 'string', enum: values});

export const VERSION_CONTRAT = 1;
export const MODE = 'recherche';

export const SPECIALISATIONS = {
  officielle: 'Recherche de sources officielles (organismes, éditeurs, administrations, documentation de référence).',
  historique: 'Recherche historique et archives : dates, versions anciennes, annonces d’époque.',
  academique: 'Recherche académique : publications, thèses, actes de conférences.',
  multilingue: 'Recherche dans d’autres langues que le français, avec les termes propres à chaque langue.',
  technique: 'Recherche technique : code, spécifications, notes de version, discussions de développeurs.',
  economique: 'Recherche économique : chiffres, financements, marché, rapports d’activité.',
  contradictoire: 'Recherche contradictoire : démentis, critiques, versions divergentes des faits.',
  verification: 'Vérification factuelle d’affirmations précises auprès de sources indépendantes.',
  primaire: 'Recherche de la source primaire à l’origine d’une affirmation reprise ailleurs.',
};

export const TYPES_AFFIRMATION = ['fait', 'chiffre', 'date', 'temoignage', 'interpretation', 'hypothese'];
export const TYPES_ENTITE = ['personne', 'entreprise', 'organisation', 'lieu', 'evenement', 'document', 'produit', 'technologie', 'periode', 'autre'];
export const RELATIONS = ['travaille_pour', 'appartient_a', 'a_participe_a', 'a_publie', 'est_cite_dans', 'est_lie_a', 'succede_a', 'contredit'];
export const VERDICTS_REVUE = ['soutient', 'partiel', 'ne_soutient_pas', 'refute'];

// Statuts d'une affirmation. Ils sont attribués par le CODE (registre.mjs), jamais par le consensus des IA.
export const STATUTS = ['verifie', 'corrobore', 'partiel', 'hypothese', 'temoignage', 'contradictoire', 'refute', 'source_inaccessible'];
export const LIBELLES_STATUT = {
  verifie: 'Vérifié', corrobore: 'Corroboré', partiel: 'Partiellement vérifié', hypothese: 'Hypothèse',
  temoignage: 'Témoignage non confirmé', contradictoire: 'Contradictoire', refute: 'Réfuté', source_inaccessible: 'Source inaccessible',
};

// Profils : limites appliquées par le moteur (orchestrateur.mjs). `maxTokensNeufs` = entrée non relue depuis le cache + sortie, observées.
// Ils fixent un niveau de couverture, pas une promesse de qualité. Valeurs initiales non calibrées.
export const PROFILS = {
  light: {concurrence: 2, maxMissions: 4, missionsParVague: 3, maxVagues: 2, maxAppels: 12, maxAppelsParFournisseur: 8, maxTokensNeufs: 800_000, maxDureeMin: 30, maxSourcesVerifiees: 30, maxAffirmationsRevues: 25},
  standard: {concurrence: 3, maxMissions: 9, missionsParVague: 4, maxVagues: 3, maxAppels: 22, maxAppelsParFournisseur: 14, maxTokensNeufs: 2_000_000, maxDureeMin: 60, maxSourcesVerifiees: 80, maxAffirmationsRevues: 50},
  deep: {concurrence: 3, maxMissions: 16, missionsParVague: 5, maxVagues: 4, maxAppels: 36, maxAppelsParFournisseur: 22, maxTokensNeufs: 4_000_000, maxDureeMin: 120, maxSourcesVerifiees: 160, maxAffirmationsRevues: 90},
  intensive: {concurrence: 4, maxMissions: 26, missionsParVague: 6, maxVagues: 5, maxAppels: 60, maxAppelsParFournisseur: 36, maxTokensNeufs: 8_000_000, maxDureeMin: 240, maxSourcesVerifiees: 300, maxAffirmationsRevues: 150},
};

const source = obj({
  url: str, titre: str, auteur: strN, date_publication: strN,
  extrait: str, // citation EXACTE copiée de la page : vérifiée par le code
  type_source: en(...SOURCE_TYPES),
  origine: strN, // si la page reprend une autre source (dépêche, communiqué, étude), laquelle
});
const missionProposee = {
  specialisation: en(...Object.keys(SPECIALISATIONS)),
  question: str,
  sous_questions: arr(str),
  langues: arr(str),
  types_sources: arr(str),
};

export const SCHEMAS_RECHERCHE = {
  r_plan: obj({
    objectif: str,
    perimetre: str,
    sous_questions: arr(obj({id: str, texte: str})),
    axes: arr(str),
    entites_connues: arr(str),
    hypotheses: arr(str),
    types_preuves: arr(str),
    langues: arr(str),
    sources_prioritaires: arr(str),
    criteres_couverture: arr(str),
    criteres_arret: arr(str),
    risques: arr(str),
    missions: arr(obj(missionProposee)),
  }),
  r_mission: obj({
    resume: str,
    affirmations: arr(obj({
      texte: str, type: en(...TYPES_AFFIRMATION), sous_question: strN, date: strN, entites: arr(str), sources: arr(source),
    })),
    entites: arr(obj({nom: str, type: en(...TYPES_ENTITE), qualificatif: strN})), // qualificatif : ce qui distingue d'un homonyme
    relations: arr(obj({de: str, relation: en(...RELATIONS), vers: str, affirmation: intN})), // affirmation : index (0…) dans affirmations
    contradictions: arr(str),
    limites: arr(str),
    sources_inaccessibles: arr(obj({url: str, raison: str})),
    pistes: arr(obj({question: str, justification: str})),
  }),
  r_revue: obj({
    examens: arr(obj({affirmation: str, verdict: en(...VERDICTS_REVUE), preuves: arr(str), commentaire: str, contre_sources: arr(source)})), // preuves : P-… qui soutiennent
    contradictions: arr(obj({a: str, b: str, description: str})),
    doublons: arr(obj({ids: arr(str), justification: str})),
  }),
  r_lead: obj({
    analyse: str,
    couverture: arr(obj({sous_question: str, niveau: en('couverte', 'partielle', 'absente')})),
    missions: arr(obj({...missionProposee, cibles: arr(str), justification: str})),
    arreter: {type: 'boolean'},
    raison_arret: str,
  }),
  r_synthese: obj({
    resume: str,
    axes: arr(obj({titre: str, texte: str, affirmations: arr(str)})),
    chronologie: arr(obj({date: str, texte: str, affirmations: arr(str)})),
    hypotheses: arr(str),
    informations_manquantes: arr(str),
    limites: arr(str),
    prochaines_recherches: arr(str),
  }),
};

// Événements du journal (evenements.jsonl) propres à la recherche. Le registre des preuves en est une vue calculée.
//  recherche.plan                {version, plan}
//  recherche.vague               {vague, statut: 'debut'|'fin'}
//  recherche.mission             {mission: {id, vague, specialisation, question, sous_questions, langues, types_sources, agent, fournisseur, justification, cibles}}
//  recherche.mission.resultat    {mission (id), agent, fournisseur, appel_id, resultat (r_mission), sources_adaptateur: [{url, statut}]|null}
//  recherche.mission.echec       {mission (id), agent, raison}
//  recherche.source.verification {url (canonique), statut: 'accessible'|'inaccessible'|'bloquee'|'non_textuelle'|'refusee', http, erreur, empreinte, esquisse: [..]|null, consulte_le}
//  recherche.preuve.verification {preuve (id P-…), extrait: 'trouve'|'approx'|'absent'|'inaccessible'|'obstacle'|'non_verifiable', couverture, note}
//  recherche.revue               {agent, fournisseur, appel_id, vague, examens, contradictions, doublons}
//  recherche.decision            {vague, decision, raison, missions_acceptees: [ids], missions_refusees: [{question, raison}], couverture}
//  recherche.arret               {code, raison}
