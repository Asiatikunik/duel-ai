// Classement agrégé des réponses (V3, option config.v3.classement).
//
// Chaque évaluateur renvoie, pour des réponses présentées sous des identifiants neutres : un classement complet
// (meilleure → moins bonne) et, pour chaque réponse, cinq notes entières de 0 à 5 sur des critères DISTINCTS.
// Ce module est pur et déterministe : mêmes évaluations → même résultat, sans aucun appel.
//
// Ce que le résultat NE dit PAS : un classement, même unanime, mesure ce que des modèles préfèrent, pas la vérité.
// Un consensus entre modèles n'est pas une preuve ; l'exactitude factuelle reste établie par le registre
// (sources vérifiées par le code), pas par ce classement. Les critères ne sont jamais fusionnés en un « score de vérité ».

export const CRITERES = ['exactitude_factuelle', 'qualite_argumentation', 'pertinence', 'qualite_sources', 'gestion_incertitude'];
export const LIBELLES = {exactitude_factuelle: 'Exactitude factuelle', qualite_argumentation: 'Qualité de l\'argumentation', pertinence: 'Pertinence',
  qualite_sources: 'Qualité des sources', gestion_incertitude: 'Gestion de l\'incertitude'};
export const NOTE_MIN = 0;
export const NOTE_MAX = 5;
// Une évaluation est « contradictoire » si son classement place au-dessus une réponse dont le total de notes est
// inférieur d'au moins cet écart (sur 25). Elle est conservée, mais signalée.
export const ECART_CONTRADICTION = 3;

const noteValide = (v) => Number.isInteger(v) && v >= NOTE_MIN && v <= NOTE_MAX;
const round2 = (x) => Math.round(x * 100) / 100;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// Contrôle d'UNE évaluation brute. mapping : {'Réponse A': agent}. Retourne l'évaluation normalisée :
// {evaluateur, statut: 'complete' | 'incomplete' | 'invalide', classement: [agents] | null, notes: {agent: {critère: n}},
//  total: {agent: n}, problemes: [...], contradictoire: bool}
export function normaliserEvaluation({evaluateur, mapping, classement, notes, commentaire}, {ecart = ECART_CONTRADICTION} = {}) {
  const labels = Object.keys(mapping);
  const problemes = [];
  const out = {evaluateur, statut: 'invalide', classement: null, notes: {}, total: {}, problemes, contradictoire: false, commentaire: String(commentaire ?? '')};

  // Classement.
  const rk = Array.isArray(classement) ? classement.map((x) => String(x).trim()) : [];
  const inconnus = rk.filter((l) => !labels.includes(l));
  const doublons = rk.filter((l, i) => rk.indexOf(l) !== i);
  if (!rk.length) problemes.push('classement absent');
  if (inconnus.length) problemes.push(`identifiants inconnus dans le classement : ${[...new Set(inconnus)].join(', ')}`);
  if (doublons.length) problemes.push(`identifiants répétés dans le classement : ${[...new Set(doublons)].join(', ')}`);
  const rangOk = rk.length && !inconnus.length && !doublons.length;
  if (rangOk && rk.length === labels.length) { out.classement = rk.map((l) => mapping[l]); out.statut = 'complete'; }
  else if (rangOk) { problemes.push(`classement incomplet : ${rk.length}/${labels.length} réponses`); out.statut = 'incomplete'; }

  // Notes : une ligne par réponse, cinq critères entiers 0-5. Une note hors bornes ou manquante est écartée (et signalée).
  for (const n of Array.isArray(notes) ? notes : []) {
    const ag = mapping[String(n?.reponse ?? '').trim()];
    if (!ag) { problemes.push(`note sur un identifiant inconnu : ${n?.reponse}`); continue; }
    if (out.notes[ag]) { problemes.push(`notes répétées pour ${n.reponse}`); continue; }
    const ligne = {};
    for (const c of CRITERES) {
      if (noteValide(n[c])) ligne[c] = n[c]; else problemes.push(`${n.reponse} : ${c} absente ou hors bornes ${NOTE_MIN}-${NOTE_MAX}`);
    }
    out.notes[ag] = ligne;
  }
  for (const [ag, l] of Object.entries(out.notes)) if (Object.keys(l).length === CRITERES.length) out.total[ag] = CRITERES.reduce((a, c) => a + l[c], 0);

  // Contradiction classement / notes (seulement si les deux sont complets).
  if (out.statut === 'complete' && Object.keys(out.total).length === labels.length) {
    for (let i = 0; i < out.classement.length; i++) {
      for (let j = i + 1; j < out.classement.length; j++) {
        const gap = out.total[out.classement[j]] - out.total[out.classement[i]];
        if (gap >= ecart) {
          out.contradictoire = true;
          problemes.push(`contradiction : ${out.classement[i]} classé avant ${out.classement[j]} malgré un total de notes inférieur de ${gap} points`);
        }
      }
    }
  }
  return out;
}

// Agrégation. evaluations : sorties de normaliserEvaluation. reponses : agents dont la réponse est évaluée.
// attendus : évaluateurs attendus. Règles :
//  1. Seuls les classements COMPLETS comptent pour le rang ; un classement incomplet ou invalide est écarté et listé.
//  2. Le rang principal d'une réponse est sa position moyenne selon les évaluateurs AUTRES que son auteur
//     (limite l'auto-préférence) ; à défaut, selon tous. Les rangs « auto » sont publiés à part.
//  3. Les critères sont moyennés séparément (mêmes évaluateurs que le rang principal), jamais fusionnés en un score unique.
//  4. Ordre final : rang moyen croissant, puis total moyen des critères décroissant, puis nom d'agent (déterminisme).
//  5. Exécution DÉGRADÉE si un évaluateur attendu n'a pas fourni de classement complet, ou si une évaluation est invalide.
export function agreger(evaluations, {reponses, attendus = []}) {
  const complets = evaluations.filter((e) => e.statut === 'complete');
  const ecartees = evaluations.filter((e) => e.statut !== 'complete').map((e) => ({evaluateur: e.evaluateur, statut: e.statut, problemes: e.problemes}));
  const base = (ag) => {
    const autres = complets.filter((e) => e.evaluateur !== ag);
    return {pool: autres.length ? autres : complets, sur_autres: autres.length > 0};
  };
  const lignes = reponses.map((ag) => {
    const {pool, sur_autres} = base(ag);
    const rangs = pool.map((e) => e.classement.indexOf(ag) + 1);
    const auto = complets.find((e) => e.evaluateur === ag);
    const notesPool = evaluations.filter((e) => (sur_autres ? e.evaluateur !== ag : true) && e.notes[ag]);
    const criteres = {};
    for (const c of CRITERES) {
      const vals = notesPool.map((e) => e.notes[ag][c]).filter((v) => v != null);
      criteres[c] = vals.length ? {moyenne: round2(mean(vals)), n: vals.length} : {moyenne: null, n: 0};
    }
    const moyennes = CRITERES.map((c) => criteres[c].moyenne).filter((v) => v != null);
    return {agent: ag, rang_moyen: rangs.length ? round2(mean(rangs)) : null, n_classements: rangs.length, evaluateurs: pool.map((e) => e.evaluateur),
      rang_auto: auto ? auto.classement.indexOf(ag) + 1 : null, sur_autres_seulement: sur_autres, criteres,
      total_moyen: moyennes.length === CRITERES.length ? round2(moyennes.reduce((a, b) => a + b, 0)) : null};
  });
  const cle = (l) => [l.rang_moyen ?? Infinity, -(l.total_moyen ?? -1), l.agent];
  lignes.sort((a, b) => { const x = cle(a); const y = cle(b); return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0); });
  lignes.forEach((l, i) => {
    l.position = l.rang_moyen == null ? null : i + 1;
    const prev = lignes[i - 1];
    l.ex_aequo = Boolean((prev && prev.rang_moyen === l.rang_moyen && prev.total_moyen === l.total_moyen) || (lignes[i + 1] && lignes[i + 1].rang_moyen === l.rang_moyen && lignes[i + 1].total_moyen === l.total_moyen));
  });

  const manquants = attendus.filter((ag) => !complets.some((e) => e.evaluateur === ag));
  const raisons = [];
  if (manquants.length) raisons.push(`classement complet absent pour : ${manquants.join(', ')}`);
  for (const e of evaluations.filter((x) => x.statut === 'invalide')) raisons.push(`évaluation invalide (${e.evaluateur})`);
  const contradictoires = evaluations.filter((e) => e.contradictoire).map((e) => e.evaluateur);
  const premiers = new Set(complets.map((e) => e.classement[0]));
  return {
    methode: 'rang moyen (position selon les évaluateurs autres que l\'auteur, à défaut tous), puis total moyen des critères, puis nom d\'agent',
    avertissement: 'Préférence de modèles, pas preuve de vérité : un accord entre modèles ne démontre rien. L\'exactitude factuelle relève du registre et des sources vérifiées par le code.',
    biais: 'Les réponses sont présentées sous des identifiants neutres, dans un ordre aléatoire par évaluateur ; un modèle peut néanmoins reconnaître son propre style.',
    degrade: raisons.length > 0, raisons_degradation: raisons,
    evaluateurs_attendus: attendus, evaluations_completes: complets.map((e) => e.evaluateur), evaluations_ecartees: ecartees,
    evaluations_contradictoires: contradictoires,
    desaccord_sur_le_premier: premiers.size > 1,
    classement: lignes,
  };
}

// Rendu Markdown des évaluations seules (option config.v3.evaluation, sans classement agrégé) : notes par critère et commentaires.
export function renderEvaluations(res) {
  const L = ['## Évaluations critiques des réponses (anonymisées, sans classement agrégé)', '', `> ${res.avertissement}`, ''];
  for (const e of res.evaluations) {
    L.push(`### Évaluateur : ${e.evaluateur} (${e.statut})`, '');
    if (Object.keys(e.notes).length) {
      L.push('| Réponse de | ' + CRITERES.map((c) => LIBELLES[c]).join(' | ') + ' |', '| --- | ' + CRITERES.map(() => '---').join(' | ') + ' |');
      for (const [ag, n] of Object.entries(e.notes)) L.push(`| ${ag} | ` + CRITERES.map((c) => (n[c] == null ? '—' : `${n[c]}/${NOTE_MAX}`)).join(' | ') + ' |');
      L.push('');
    }
    if (e.commentaire) L.push(e.commentaire, '');
    if (e.problemes.length) L.push(...e.problemes.map((p) => `- Problème : ${p}`), '');
  }
  return L;
}

// Rendu Markdown pour rapport.md.
export function renderClassement(res) {
  const L = ['## Classement des réponses (anonymisé, préférence de modèles)', ''];
  if (res.degrade) L.push(`> **ÉVALUATION DÉGRADÉE : ce classement n'est pas issu d'une confrontation complète.** ${res.raisons_degradation.join(' ; ')}.`, '');
  L.push(`> ${res.avertissement}`, '', `Méthode : ${res.methode}. ${res.biais}`, '');
  const f = (v) => (v == null ? '—' : String(v));
  L.push('| Position | Réponse de | Rang moyen | Rang auto-attribué | ' + CRITERES.map((c) => LIBELLES[c]).join(' | ') + ' |',
    '| --- | --- | --- | --- | ' + CRITERES.map(() => '---').join(' | ') + ' |');
  for (const l of res.classement) {
    L.push(`| ${f(l.position)}${l.ex_aequo ? ' (ex æquo)' : ''} | ${l.agent} | ${f(l.rang_moyen)} (${l.n_classements} classement${l.n_classements > 1 ? 's' : ''}${l.sur_autres_seulement ? ', hors auteur' : ', auteur inclus'}) | ${f(l.rang_auto)} | `
      + CRITERES.map((c) => (l.criteres[c].moyenne == null ? '—' : `${l.criteres[c].moyenne}/${NOTE_MAX}`)).join(' | ') + ' |');
  }
  L.push('');
  if (res.desaccord_sur_le_premier) L.push('Les évaluateurs ne désignent pas la même réponse en première position : désaccord à examiner, pas à arbitrer par la moyenne.', '');
  if (res.evaluations_contradictoires.length) L.push(`Évaluations dont le classement contredit les notes : ${res.evaluations_contradictoires.join(', ')}.`, '');
  if (res.evaluations_ecartees.length) L.push('Évaluations écartées du rang :', ...res.evaluations_ecartees.map((e) => `- ${e.evaluateur} (${e.statut}) : ${e.problemes.join(' ; ')}`), '');
  return L;
}
