// Complexe v4.1 — contrôles DÉTERMINISTES (aucun appel IA) : critiques étayées par des extraits, classement de Borda comparé à la
// moyenne pondérée, trace des arguments retenus par l'arbitre, paquet de preuves vérifiées transmis aux évaluateurs.
// Le classement reste un INDICATEUR d'avis de modèles : jamais une preuve de vérité, jamais « significatif » avec 3 participants.
import {matchExcerpt, normText} from '../sources.mjs';

// Texte à plat d'une contribution (valeurs de chaînes) : sert de référence pour retrouver un extrait cité par une critique.
export function texteDe(valeur) {
  if (typeof valeur === 'string') return valeur;
  if (Array.isArray(valeur)) return valeur.map(texteDe).join(' \n ');
  if (valeur && typeof valeur === 'object') return Object.values(valeur).map(texteDe).join(' \n ');
  return '';
}

const contenu = (c) => [c.erreurs, c.biais, c.hypotheses_fragiles, c.contre_exemples].flat().filter(Boolean).length;

// evalsBrutes : [{evaluateur, critiques:[{cible, cibleReelle, erreurs, biais, hypotheses_fragiles, contre_exemples, extraits:[{extrait, objection}]}]}]
// contributions : {agent: sortie v4_reponse}. Une critique « de fond » sans aucun extrait retrouvé est signalée NON ÉTAYÉE.
export function verifierCritiques(evalsBrutes, contributions) {
  const refs = Object.fromEntries(Object.entries(contributions).map(([a, c]) => [a, texteDe(c)]));
  const items = [];
  for (const e of evalsBrutes) {
    for (const c of e.critiques ?? []) {
      const cible = c.cibleReelle;
      const ref = cible ? refs[cible] : null;
      const extraits = (c.extraits ?? []).map((x) => {
        if (ref == null) return {extrait: x.extrait, statut: 'cible_inconnue'};
        const m = matchExcerpt(ref, x.extrait ?? '');
        return {extrait: x.extrait, statut: m.extrait === 'trouve' ? 'trouve' : m.extrait === 'approx' ? 'approx' : 'absent', couverture: m.couverture};
      });
      const retrouves = extraits.filter((x) => ['trouve', 'approx'].includes(x.statut)).length;
      const fond = contenu(c) > 0;
      items.push({evaluateur: e.evaluateur, cible, extraits, retrouves, citees: extraits.length, de_fond: fond,
        etayee: retrouves > 0, non_etayee: fond && retrouves === 0,
        motif: !fond ? 'critique sans contenu' : extraits.length === 0 ? 'aucun extrait cité' : retrouves === 0 ? 'extraits cités introuvables dans la contribution visée' : null});
    }
  }
  const nonEtayees = items.filter((i) => i.non_etayee);
  return {items, total: items.length, etayees: items.filter((i) => i.etayee).length, non_etayees: nonEtayees.length,
    extraits_cites: items.reduce((n, i) => n + i.citees, 0), extraits_retrouves: items.reduce((n, i) => n + i.retrouves, 0),
    anomalies: nonEtayees.map((i) => `critique de ${i.evaluateur} sur ${i.cible ?? '?'} non étayée : ${i.motif}`),
    note: 'Un extrait retrouvé prouve que la critique cite bien la contribution, pas que la critique est juste.'};
}

// ---------------------------------------------------------------------------------------------------
// Borda : par évaluateur, les contributions notées sont classées (note pondérée décroissante) ; points = m-1-rang (égalités : moyenne).
export function borda(classementAgrege) {
  const parEval = {};
  for (const l of classementAgrege.classement) for (const n of l.notes) (parEval[n.evaluateur] ??= []).push({contribution: l.contribution, note: n.note});
  const points = Object.fromEntries(classementAgrege.classement.map((l) => [l.contribution, {points: 0, nb_evaluateurs: 0}]));
  for (const liste of Object.values(parEval)) {
    const m = liste.length;
    for (const x of liste) {
      const mieux = liste.filter((y) => y.note > x.note).length;
      const egaux = liste.filter((y) => y.note === x.note).length;
      // rang moyen des ex æquo : mieux + (egaux-1)/2 ; points = m-1-rangMoyen
      points[x.contribution].points += (m - 1) - (mieux + (egaux - 1) / 2);
      points[x.contribution].nb_evaluateurs += 1;
    }
  }
  const lignes = Object.entries(points).map(([contribution, p]) => ({contribution, points: Math.round(p.points * 100) / 100, nb_evaluateurs: p.nb_evaluateurs}))
    .sort((a, b) => b.points - a.points || a.contribution.localeCompare(b.contribution))
    .map((l, i, tab) => ({rang: i + 1, ...l, ex_aequo: tab.some((o) => o !== l && o.points === l.points)}));
  return {methode: 'Borda par évaluateur (points = nombre de contributions battues, égalités à demi-point) ; auto-évaluations exclues', lignes};
}

export function comparerClassements(classementAgrege, bordaRes, {nbParticipants}) {
  const rangP = Object.fromEntries(classementAgrege.classement.map((l) => [l.contribution, l.rang]));
  const rangB = Object.fromEntries(bordaRes.lignes.map((l) => [l.contribution, l.rang]));
  const divergences = Object.keys(rangP).filter((c) => rangP[c] !== rangB[c]).map((c) => ({contribution: c, rang_pondere: rangP[c], rang_borda: rangB[c]}));
  const effectifs = classementAgrege.classement.map((l) => l.nb_evaluateurs);
  const minEval = effectifs.length ? Math.min(...effectifs) : 0;
  const significatif = nbParticipants >= 4 && minEval >= 3;
  return {divergences, concordants: divergences.length === 0, evaluateurs_par_contribution: Object.fromEntries(classementAgrege.classement.map((l) => [l.contribution, l.nb_evaluateurs])),
    min_evaluateurs: minEval, significatif,
    avertissement: significatif ? 'Classement indicatif (avis de modèles).' : `Effectif trop faible (${nbParticipants} participants, ${minEval} évaluateur(s) minimum par contribution) : ne pas présenter ce rang comme significatif ; indicateur seulement, pas une preuve.`};
}

// ---------------------------------------------------------------------------------------------------
// Trace des arguments retenus / écartés par l'arbitre. AUCUN quota d'origine n'est imposé : la distribution est une information.
export function tracerArbitrage(sortie, {labels, texteContributions = {}}) {
  const valides = new Set(Object.keys(labels));
  const anomalies = [];
  const retenus = (sortie.arguments_retenus ?? []).map((a) => {
    const lab = String(a.origine ?? '').trim();
    const ok = valides.has(lab);
    if (!ok) anomalies.push(`argument retenu « ${String(a.argument).slice(0, 60)} » : origine « ${lab} » inconnue`);
    return {argument: a.argument, origine: lab, origine_reelle: ok ? labels[lab] : null, raison: a.raison ?? null};
  });
  const ecartes = (sortie.arguments_ecartes ?? []).map((a) => ({argument: a.argument, origine: a.origine, origine_reelle: labels[a.origine] ?? null, raison: a.raison}));
  const distribution = {};
  for (const r of retenus) if (r.origine_reelle) distribution[r.origine_reelle] = (distribution[r.origine_reelle] ?? 0) + 1;
  if (!retenus.length) anomalies.push('aucun argument retenu tracé');
  return {retenus, ecartes, distribution_origines: distribution, anomalies,
    note: 'Aucune répartition imposée entre les participants : l\'arbitre retient les arguments les mieux démontrés, quel que soit leur auteur.'};
}

// Paquet de preuves vérifiées, par ÉTIQUETTE (jamais par nom), transmis aux évaluateurs. `resultats` : sortie de verifierPreuves.
export function paquetPreuves(resultats, {agentDe, labelDe}) {
  const par = {};
  for (const r of resultats) {
    const ag = r.affirmation_id; // contient l'agent auteur (voir strategies)
    const lab = labelDe(ag);
    if (!lab) continue;
    (par[lab] ??= []).push({url: r.url, source: r.source, extrait: r.extrait_statut});
  }
  return par;
}

export const _interne = {contenu, normText};
