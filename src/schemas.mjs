// Schémas JSON imposés aux agents (format strict compatible Codex --output-schema et Claude --json-schema :
// tous les champs requis, aucun champ libre, valeurs facultatives en « null »).
// Ils sont aussi la source des validations locales (validate).

const str = {type: 'string'};
const strN = {type: ['string', 'null']};
const intN = {type: ['integer', 'null']};
const arr = (items) => ({type: 'array', items});
const obj = (properties) => ({type: 'object', additionalProperties: false, required: Object.keys(properties), properties});
const en = (...values) => ({type: 'string', enum: values});

export const TYPES = ['fait', 'estimation', 'deduction', 'hypothese', 'idee', 'recommandation', 'prevision', 'opinion'];
export const FACTUAL = ['fait', 'estimation', 'deduction'];
export const SOURCE_TYPES = ['scientifique', 'institutionnel', 'primaire', 'specialisee', 'presse', 'commercial', 'blog', 'forum', 'inconnu'];
export const CATEGORIES = ['factuel', 'raisonnement', 'source', 'citation', 'hypothese_cachee', 'chiffre', 'omission',
  'conclusion_abusive', 'recommandation_inadaptee', 'dependance'];
// Objections qui peuvent être établies sans source externe (erreur logique, mathématique ou de dépendance).
export const LOGIC_CATEGORIES = ['raisonnement', 'conclusion_abusive', 'hypothese_cachee', 'dependance'];
export const FORCES = ['refutation', 'affaiblissement', 'doute'];

const source = obj({
  url: str, titre: str,
  extrait: str, // citation EXACTE copiée de la page : vérifiée par le code
  type_source: en(...SOURCE_TYPES),
  date: strN,
  origine: strN, // si la page reprend une autre source (étude, dépêche), laquelle
});

const contribution = obj({
  ref: str, // identifiant local (a1, a2…) ; les dépendances peuvent citer ces refs ou des C-xxx existants
  type: en(...TYPES),
  texte: str,
  porteuse: {type: 'boolean'},
  confiance: {type: 'integer'}, // déclarée par l'agent, jamais utilisée dans l'indice de solidité
  depend_de: arr(str),
  sources: arr(source),
  evaluation: obj({
    faisabilite: strN, interet: strN, pertinence: strN, conditions_validation: strN,
    probabilite: intN, horizon: strN,
  }),
});

const objection = obj({
  cible: str, // identifiant C-xxx visé
  categorie: en(...CATEGORIES),
  force: en(...FORCES),
  argument: str,
  sources: arr(source),
  dependances_proposees: arr(str), // catégorie « dependance » : prémisses correctes proposées (C-xxx) ; [] sinon
});

export const SCHEMAS = {
  cadrage_critique: obj({
    verdict: str,
    points_forts: arr(str),
    problemes: arr(obj({aspect: str, probleme: str, proposition: str})),
    angles_manquants: arr(str),
    questions_utiles: arr(str),
  }),
  analyse: obj({
    analyse: str,
    contributions: arr(contribution),
    incertitudes: arr(str),
    angles_morts: arr(str),
  }),
  confrontation: obj({
    objections: arr(objection),
    confirmations: arr(obj({cible: str, argument: str, sources: arr(source),
      // Autorité réelle d'une source DÉJÀ citée (S-xxx) sur ce sujet précis, attestée par un autre agent que celui qui l'a apportée.
      autorite_sources: arr(obj({source: str, justification: str}))})),
    nouvelles_contributions: arr(contribution),
    // Affirmations réellement équivalentes (même périmètre, mêmes conditions, mêmes chiffres, unités et dates).
    doublons: arr(obj({ids: arr(str), justification: str})),
    // Contrôle contradictoire de la pertinence des preuves PROVISOIRES (re-citées après correction) d'un autre agent.
    controle_preuves: arr(obj({preuve: str, verdict: en('pertinente', 'non_pertinente'), justification: str})),
    commentaire: str,
  }),
  // V3, étape 7 : contre-recherche indépendante (mêmes objets que la confrontation, ingérés de la même façon).
  contre_recherche: obj({
    objections: arr(objection),
    confirmations: arr(obj({cible: str, argument: str, sources: arr(source),
      autorite_sources: arr(obj({source: str, justification: str}))})),
    commentaire: str,
  }),
  reconstruction: obj({
    reponses: arr(obj({
      objection: str, // identifiant O-xxx
      decision: en('accepte', 'partiel', 'rejete'),
      justification: str,
      action: en('maintenir', 'corriger', 'retirer'),
      nouveau_texte: strN,
      sources: arr(source),
    })),
    nouvelles_contributions: arr(contribution),
  }),
  redteam: obj({
    attaques: arr(objection),
    conclusions_alternatives: arr(str),
    erreurs_communes: arr(str),
    angles_morts: arr(str),
    // Contrôle contradictoire de la pertinence des preuves PROVISOIRES (re-citées après correction) d'un autre agent.
    controle_preuves: arr(obj({preuve: str, verdict: en('pertinente', 'non_pertinente'), justification: str})),
  }),
  synthese: obj({
    reponse_courte: str,
    dossier: str,
    ids_cites: arr(str),
    desaccords_persistants: arr(str),
    limites: arr(str),
  }),
  audit: obj({
    conforme: {type: 'boolean'},
    problemes: arr(obj({
      type: en('omission', 'deformation', 'affirmation_nouvelle', 'source_mal_attribuee', 'desaccord_efface',
        'certitude_injustifiee', 'autre'),
      gravite: en('majeure', 'mineure'),
      description: str,
      ids: arr(str),
      correction: str,
    })),
  }),
};

// V3, option config.v3.classement : la confrontation du premier cycle renvoie en plus une évaluation structurée des
// réponses anonymisées (classement + cinq notes entières 0-5 par réponse). Variante du schéma : le schéma
// « confrontation » n'est pas modifié, donc rien ne change tant que l'option est désactivée.
const noteEval = obj({reponse: str, exactitude_factuelle: {type: 'integer'}, qualite_argumentation: {type: 'integer'}, pertinence: {type: 'integer'},
  qualite_sources: {type: 'integer'}, gestion_incertitude: {type: 'integer'}});
SCHEMAS.confrontation_eval = obj({...SCHEMAS.confrontation.properties, evaluation: obj({classement: arr(str), notes: arr(noteEval), commentaire: str})});

// Cadrage rédigé par Claude (session hôte) et validé par l'utilisateur : validé localement, jamais envoyé
// comme schéma à un agent.
export const CADRAGE = obj({
  reformulation: str,
  intention: str,
  problematique: str,
  ambiguites: arr(str),
  hypotheses_par_defaut: arr(str),
  perimetre: obj({inclus: arr(str), exclus: arr(str)}),
  angles: arr(str),
  informations_manquantes: arr(str),
  profil_utilisateur: strN,
  criteres_reussite: arr(str),
  mode: en('quick', 'standard', 'deep', 'simple', 'verif', 'normal', 'complexe'), // V4 : les quatre derniers sont portés par src/modes/
  criteres_arret: arr(str),
  confidentialite: str,
});

// Validation minimale d'un objet selon les schémas ci-dessus (types, champs requis, énumérations).
export function validate(schema, value, path = '$') {
  const errors = [];
  const types = [schema.type].flat();
  const t = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
  const ok = types.some((x) => x === t || (x === 'number' && t === 'integer'));
  if (!ok) return [`${path} : ${types.join('|')} attendu, ${t} reçu`];
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path} : valeur « ${value} » hors liste`);
  if (t === 'object') {
    for (const k of schema.required ?? []) if (!(k in value)) errors.push(`${path}.${k} : manquant`);
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties?.[k]) errors.push(...validate(schema.properties[k], v, `${path}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${k} : champ non prévu`);
    }
  }
  if (t === 'array' && schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${path}[${i}]`)));
  return errors;
}
