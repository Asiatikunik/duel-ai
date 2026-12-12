// DUEL Complexe — agrégation DÉTERMINISTE des évaluations (aucun appel IA).
// Méthode :
//  1. chaque évaluateur note (entiers 0-5) les contributions des AUTRES sur 6 critères ; une note hors bornes ou non entière
//     invalide l'évaluation entière de cette contribution par cet évaluateur (signalée, jamais corrigée) ;
//  2. note d'une contribution par un évaluateur = moyenne pondérée des critères (poids configurables, égaux par défaut) ;
//  3. score = moyenne des notes des évaluateurs ; rang = tri décroissant, égalités départagées par ordre alphabétique de
//     l'identifiant interne (signalées « ex_aequo », pas de hasard) ;
//  4. contradiction = écart entre évaluateurs ≥ seuil sur une même contribution, ou erreurs signalées par ≥ 2 critiques alors
//     que l'auteur a « maintenu » sa position.
// Le classement mesure l'avis de modèles : il ne remplace ni les sources ni la vérification (popularité ≠ vérité).
import {CRITERES_V4} from './schemas.mjs';

export const POIDS_DEFAUT = Object.fromEntries(CRITERES_V4.map((c) => [c, 1]));
const noteValide = (v) => Number.isInteger(v) && v >= 0 && v <= 5;

export function agregerEvaluations(evals, {contributeurs, poids = POIDS_DEFAUT, ecartContradiction = 2} = {}) {
  const anomalies = [];
  const notes = Object.fromEntries(contributeurs.map((c) => [c, []])); // [{evaluateur, note, criteres}]
  const critiques = Object.fromEntries(contributeurs.map((c) => [c, []]));
  for (const e of evals) {
    for (const ev of e.evaluations ?? []) {
      const cible = ev.cibleReelle;
      if (!cible || !notes[cible] || cible === e.evaluateur) { anomalies.push(`${e.evaluateur} : cible « ${ev.cible} » inconnue ou auto-évaluation ignorée`); continue; }
      if (!CRITERES_V4.every((k) => noteValide(ev[k]))) { anomalies.push(`${e.evaluateur} : notes invalides pour ${ev.cible}, évaluation ignorée`); continue; }
      const somme = CRITERES_V4.reduce((a, k) => a + (poids[k] ?? 1), 0);
      const note = CRITERES_V4.reduce((a, k) => a + ev[k] * (poids[k] ?? 1), 0) / somme;
      notes[cible].push({evaluateur: e.evaluateur, note: Math.round(note * 100) / 100, criteres: Object.fromEntries(CRITERES_V4.map((k) => [k, ev[k]]))});
    }
    for (const c of e.critiques ?? []) if (c.cibleReelle && critiques[c.cibleReelle] && c.cibleReelle !== e.evaluateur) {
      critiques[c.cibleReelle].push({evaluateur: e.evaluateur, nb_erreurs: c.erreurs?.length ?? 0, nb_contre_exemples: c.contre_exemples?.length ?? 0});
    }
  }
  const lignes = contributeurs.map((c) => {
    const n = notes[c];
    const score = n.length ? Math.round((n.reduce((a, x) => a + x.note, 0) / n.length) * 100) / 100 : null;
    const ecart = n.length > 1 ? Math.round((Math.max(...n.map((x) => x.note)) - Math.min(...n.map((x) => x.note))) * 100) / 100 : 0;
    return {contribution: c, score, nb_evaluateurs: n.length, ecart_evaluateurs: ecart, notes: n};
  });
  const classement = [...lignes].sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.contribution.localeCompare(b.contribution))
    .map((l, i, tab) => ({rang: i + 1, ...l, ex_aequo: tab.some((o) => o !== l && o.score === l.score && l.score != null)}));
  const contradictions = [];
  for (const l of classement) {
    if (l.ecart_evaluateurs >= ecartContradiction) contradictions.push({contribution: l.contribution, type: 'desaccord_entre_evaluateurs', ecart: l.ecart_evaluateurs});
  }
  return {methode: 'moyenne pondérée de 6 critères (0-5) par évaluateur puis moyenne des évaluateurs ; indicateur heuristique, pas une probabilité',
    poids, ecartContradiction, classement, contradictions, critiques_recues: critiques, anomalies};
}

// Contradictions « position maintenue malgré des critiques d'erreurs » : calculées après lecture des positions.
export function ajouterContradictionsPositions(res, positions) {
  for (const [c, crit] of Object.entries(res.critiques_recues)) {
    const avecErreurs = crit.filter((x) => x.nb_erreurs > 0).length;
    if (avecErreurs >= 2 && positions[c] === 'maintenue') res.contradictions.push({contribution: c, type: 'erreurs_signalees_position_maintenue', critiques: avecErreurs});
  }
  return res;
}
