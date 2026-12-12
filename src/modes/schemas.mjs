// Schémas de sortie des modes V4 (format strict commun à Claude --json-schema et Codex --output-schema : tous champs requis,
// aucun champ libre, valeurs facultatives en « null »). Validés localement avec validate() de schemas.mjs.
const str = {type: 'string'};
const strN = {type: ['string', 'null']};
const int = {type: 'integer'};
const arr = (items) => ({type: 'array', items});
const obj = (properties) => ({type: 'object', additionalProperties: false, required: Object.keys(properties), properties});
const en = (...values) => ({type: 'string', enum: values});

export const VERDICTS = ['confirme', 'probablement_vrai', 'partiellement_vrai', 'trompeur', 'faux', 'non_verifiable'];
export const CRITERES_V4 = ['exactitude', 'pertinence', 'preuves', 'raisonnement', 'angles_morts', 'utilite'];

const source = obj({url: str, titre: str, extrait: str});

export const SCHEMAS_V4 = {
  v4_reponse: obj({reponse: str, points_cles: arr(str), incertitudes: arr(str), sources: arr(source)}),
  v4_synthese_simple: obj({reponse_retenue: str, accords: arr(str), divergences: arr(str), incertitudes: arr(str), recommandation: strN}),
  v4_verif_recherche: obj({reponse: str, affirmations: arr(obj({id: str, texte: str, statut_declare: en('etabli', 'probable', 'incertain', 'non_trouve'), sources: arr(source)})),
    limites: arr(str)}),
  v4_verif_verdict: obj({verdict_global: en(...VERDICTS), resume: str,
    verdicts: arr(obj({affirmation_id: str, verdict: en(...VERDICTS), argument: str, erreurs_detectees: arr(str), sources: arr(source)})),
    omissions: arr(str), sources_douteuses: arr(str), contre_exemples: arr(str)}),
  v4_synthese_normale: obj({conclusion: str, faits_demontres: arr(str), hypotheses: arr(str), accords: arr(str), desaccords: arr(str),
    apports_troisieme_ia: arr(str), sources_retenues: arr(source), limites: arr(str),
    // V4.1 : provenance des arguments (étiquette A/B/C + source) et contradictions entre sources, vérifiées par le code.
    provenance: arr(obj({point: str, origine: str, source_url: strN})), contradictions_sources: arr(str)}),
  // Rounds 2 et 3 fusionnés : critique croisée ET évaluation structurée dans UNE réponse (aucun appel redondant).
  v4_critique_eval: obj({
    critiques: arr(obj({cible: str, erreurs: arr(str), biais: arr(str), hypotheses_fragiles: arr(str), contre_exemples: arr(str),
      // V4.1 : extraits EXACTS de la contribution visée qui fondent la critique (vérifiés par le code).
      extraits: arr(obj({extrait: str, objection: str}))})),
    evaluations: arr(obj({cible: str, exactitude: int, pertinence: int, preuves: int, raisonnement: int, angles_morts: int, utilite: int})),
    position: en('maintenue', 'revisee'), position_revisee: strN}),
  v4_arbitrage: obj({decision: str, arguments_retenus: arr(obj({origine: str, argument: str, raison: str})), arguments_ecartes: arr(obj({origine: str, argument: str, raison: str})), desaccords_non_resolus: arr(str), limites: arr(str),
    confiance_indicative: int}),
};
