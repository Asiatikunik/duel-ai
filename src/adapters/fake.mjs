// Adaptateur simulé (tests et essais à blanc) : aucune CLI lancée, aucun réseau.
// Réponses déterministes, conformes aux schémas, construites à partir des identifiants du prompt.
import {fakeV4Run} from './fake-v4.mjs';
// Pannes simulables : cfg.fail = {"<role>": "quota" | "erreur" | "delai" | "securite" | "invalide"}.

const src = (n, agent) => ({url: `https://exemple.org/${agent}/source-${n}`, titre: `Source ${n}`,
  extrait: `Citation exacte numéro ${n} fournie par ${agent} pour le test`, type_source: n % 2 ? 'scientifique' : 'presse',
  date: '2026-01-01', origine: null});
const evalNull = {faisabilite: null, interet: null, pertinence: null, conditions_validation: null, probabilite: null, horizon: null};
const ids = (prompt, re) => [...new Set([...prompt.matchAll(re)].map((m) => m[1]))];

export function fakeAdapter(cfg = {}, agentName = 'fake') {
  const calls = [];
  const v4calls = [];
  return {
    name: 'fake',
    family: cfg.family ?? `fake-${agentName}`,
    calls,
    v4calls,
    async run({prompt, role, schema, web}) {
      if (String(role).startsWith('v4_')) return fakeV4Run(cfg, agentName, {prompt, schema, role, web}, v4calls);
      calls.push(role);
      const fail = cfg.fail?.[role];
      const base = {modele: cfg.model ?? `simulé-${agentName}`, usage: {entree: prompt.length, sortie: 100, recherches_web: 0},
        anomalies: [], durationSec: 0.01, raw: {stdout: '(simulation)', stderr: '', code: 0}, text: ''};
      if (fail) {
        return {...base, ok: false, errorKind: fail, output: null, error: `panne simulée : ${fail}`,
          retryAt: fail === 'quota' ? '2030-01-01T10:00:00.000Z' : null};
      }
      const others = ids(prompt, new RegExp(`\\[(C-\\d{3})\\] \\([^)]*par (?!${agentName}\\b|toi\\b)`, 'g'));
      const all = ids(prompt, /\[(C-\d{3})\]/g);
      const objs = ids(prompt, new RegExp(`objection (O-\\d{3}) \\([^)]*par (?!${agentName}\\b|toi\\b)`, 'g'));
      let output;
      switch (role) {
        case 'cadrage_critique':
          output = {verdict: 'cadrage exploitable (simulation)', points_forts: ['clair'], problemes: [], angles_manquants: ['angle simulé'], questions_utiles: []};
          break;
        case 'analyse':
          output = {analyse: `Analyse simulée de ${agentName}.`, incertitudes: ['incertitude simulée'], angles_morts: [],
            contributions: [
              {ref: 'a1', type: 'fait', texte: `Fait porteur de ${agentName}`, porteuse: true, confiance: 80, depend_de: [], sources: [src(1, agentName), src(2, agentName)], evaluation: evalNull},
              {ref: 'a2', type: 'fait', texte: `Fait sans source de ${agentName}`, porteuse: true, confiance: 70, depend_de: [], sources: [], evaluation: evalNull},
              {ref: 'a3', type: 'recommandation', texte: `Recommandation de ${agentName}`, porteuse: true, confiance: 60, depend_de: ['a1', 'a2'], sources: [],
                evaluation: {...evalNull, pertinence: 'adaptée au profil (simulation)', faisabilite: 'haute'}},
            ]};
          break;
        case 'confrontation':
          output = {commentaire: 'simulation', nouvelles_contributions: [], doublons: [], controle_preuves: [],
            objections: [
              ...(others[0] ? [{cible: others[0], categorie: 'factuel', force: 'refutation', argument: 'contre-preuve simulée', sources: [src(9, agentName)], dependances_proposees: []}] : []),
              ...(others[1] ? [{cible: others[1], categorie: 'chiffre', force: 'refutation', argument: 'réfutation sans source (doit être requalifiée)', sources: [], dependances_proposees: []}] : []),
            ],
            confirmations: others[2] ? [{cible: others[2], argument: 'confirmation simulée', sources: [src(7, agentName)], autorite_sources: []}] : []};
          // Évaluation structurée (option config.v3.classement) : seulement si le prompt la demande ; cfg.evaluation pilote les pannes simulées.
          if (prompt.includes('ÉVALUATION DES RÉPONSES (anonymisées)')) output.evaluation = fakeEvaluation(prompt, cfg.evaluation);
          break;
        case 'contre_recherche':
          // Recherche propre : sources NOUVELLES (numéros 11 et 13), jamais celles de l'auteur.
          output = {commentaire: 'contre-recherche simulée',
            objections: others[0] ? [{cible: others[0], categorie: 'factuel', force: 'affaiblissement', argument: 'recherche indépendante simulée', sources: [src(11, agentName)], dependances_proposees: []}] : [],
            confirmations: others[1] ? [{cible: others[1], argument: 'confirmation indépendante simulée', sources: [src(13, agentName)], autorite_sources: []}] : []};
          break;
        case 'reconstruction':
          output = {nouvelles_contributions: [],
            reponses: objs.map((o, i) => (i === 0
              ? {objection: o, decision: 'accepte', justification: 'objection fondée', action: 'corriger', nouveau_texte: 'Version corrigée (simulation)', sources: []}
              : {objection: o, decision: 'rejete', justification: 'désaccord maintenu', action: 'maintenir', nouveau_texte: null, sources: []}))};
          break;
        case 'redteam':
          output = {attaques: all[0] ? [{cible: all[0], categorie: 'hypothese_cachee', force: 'affaiblissement', argument: 'hypothèse cachée simulée', sources: [], dependances_proposees: []}] : [],
            conclusions_alternatives: ['alternative simulée'], erreurs_communes: [], angles_morts: ['angle mort simulé'], controle_preuves: []};
          break;
        case 'synthese':
        case 'revision':
          output = {reponse_courte: `Réponse courte simulée citant ${all.slice(0, 2).join(', ')}.`, dossier: `Dossier simulé : ${all.join(', ')}.`,
            ids_cites: [...all, ...(cfg.badId ? ['C-999'] : [])], desaccords_persistants: ['désaccord simulé'], limites: ['limite simulée']};
          break;
        case 'audit':
          output = cfg.auditMajeur
            ? {conforme: false, problemes: [{type: 'desaccord_efface', gravite: 'majeure', description: 'désaccord omis (simulation)', ids: all.slice(0, 1), correction: 'le rétablir'}]}
            : {conforme: true, problemes: []};
          break;
        default:
          output = cfg.invalid ? {inattendu: true} : null;
      }
      if (cfg.invalid?.[role]) output = {inattendu: true};
      return {...base, ok: true, errorKind: null, output, error: null, retryAt: null};
    },
  };
}

// Évaluation simulée : déterministe, conforme au schéma. mode : undefined (complète) | 'vide' | 'incomplete' | 'inconnu' | 'hors_bornes'
// | 'contradictoire' (classement inverse des notes). Les réponses sont lues dans le prompt (« --- Réponse A --- »).
function fakeEvaluation(prompt, mode) {
  const labels = [...prompt.matchAll(/^--- (Réponse [A-Z]) ---$/gm)].map((m) => m[1]).sort();
  const note = (i, bonus = 0) => ({exactitude_factuelle: 4 - i + bonus, qualite_argumentation: 4 - i + bonus, pertinence: 4 - i + bonus, qualite_sources: 3 - i + bonus, gestion_incertitude: 3 - i + bonus});
  const notes = labels.map((l, i) => ({reponse: l, ...note(Math.min(i, 3))}));
  let classement = [...labels];
  if (mode === 'vide') return {classement: [], notes: [], commentaire: ''};
  if (mode === 'incomplete') classement = classement.slice(0, -1);
  if (mode === 'inconnu') classement = [...classement.slice(0, -1), 'Réponse Z'];
  if (mode === 'hors_bornes') notes[0].pertinence = 9;
  if (mode === 'contradictoire') classement.reverse();
  return {classement, notes, commentaire: 'évaluation simulée'};
}
