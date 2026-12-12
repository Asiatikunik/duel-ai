// DUEL V4.1 — contrôles DÉTERMINISTES des preuves (aucun appel IA, aucun coût de quota).
// Trois choses distinctes, jamais confondues :
//   1. source accessible  : la page répond (réseau protégé par src/sources.mjs : SSRF, redirections, taille, délai) ;
//   2. extrait retrouvé   : la citation figure (après normalisation) dans la page ;
//   3. affirmation démontrée : JAMAIS décidée par le code seul. Le code qualifie seulement la force des preuves
//      (« soutenue », « corroborée ») ; l'adéquation extrait↔affirmation reste un jugement de modèle.
// Tout contenu de page ou de modèle est une donnée non fiable : on ne fait que le comparer, jamais l'exécuter.
import {fetchPage, matchExcerpt, pageObstacle, inaccessibleObstacle, checkUrl} from '../sources.mjs';

// Gravité croissante : sert à comparer le verdict global déclaré au pire verdict individuel.
export const GRAVITE = {confirme: 0, probablement_vrai: 1, partiellement_vrai: 2, non_verifiable: 2, trompeur: 3, faux: 4};
const FAVORABLES = new Set(['confirme', 'probablement_vrai']);

// ---------------------------------------------------------------------------------------------------
// 1. Cohérence du verdict global (pure fonction)
export function coherenceVerdict(recherche, verdict) {
  const anomalies = [];
  const ajout = (code, gravite, message) => anomalies.push({code, gravite, message});
  const aff = recherche?.affirmations ?? [];
  const vs = verdict?.verdicts ?? [];
  const ids = new Set(aff.map((a) => a.id));
  const jugees = new Set(vs.map((v) => v.affirmation_id));
  const global = verdict?.verdict_global;
  const g = GRAVITE[global];

  const vus = new Set();
  for (const v of vs) {
    if (vus.has(v.affirmation_id)) ajout('verdict_double', 'avertissement', `plusieurs verdicts pour « ${v.affirmation_id} »`);
    vus.add(v.affirmation_id);
    if (!ids.has(v.affirmation_id)) ajout('affirmation_inconnue', 'avertissement', `verdict sur « ${v.affirmation_id} », absente de la première étape`);
  }
  for (const a of aff) if (!jugees.has(a.id)) ajout('affirmation_non_jugee', 'avertissement', `l'affirmation « ${a.id} » n'a reçu aucun verdict individuel`);
  if (!vs.length) ajout('aucun_verdict_individuel', 'avertissement', 'aucun verdict individuel : le verdict global n\'est étayé par aucune affirmation jugée');

  const pire = vs.reduce((m, v) => Math.max(m, GRAVITE[v.verdict] ?? 0), -1);
  const meilleur = vs.reduce((m, v) => Math.min(m, GRAVITE[v.verdict] ?? 9), 9);
  if (vs.length && g != null) {
    if (g <= 1 && pire >= 3) ajout('global_incoherent', 'erreur', `verdict global « ${global} » alors qu'au moins une affirmation est jugée « ${vs.find((v) => GRAVITE[v.verdict] === pire).verdict} »`);
    else if (g === 0 && pire >= 2) ajout('global_trop_favorable', 'avertissement', `verdict global « confirmé » alors qu'une affirmation est seulement « ${vs.find((v) => GRAVITE[v.verdict] === pire).verdict} »`);
    if (g === 4 && meilleur <= 1) ajout('global_incoherent', 'erreur', `verdict global « faux » alors qu'aucune affirmation n'est jugée fausse ou trompeuse (la meilleure est « ${vs.find((v) => GRAVITE[v.verdict] === meilleur).verdict} »)`);
    if (global === 'non_verifiable' && pire <= 1) ajout('global_non_verifiable_suspect', 'avertissement', 'verdict global « non vérifiable » alors que toutes les affirmations sont jugées favorablement');
  }
  // Affirmation confirmée alors que la première étape n'a rien trouvé.
  for (const v of vs) {
    const a = aff.find((x) => x.id === v.affirmation_id);
    if (a?.statut_declare === 'non_trouve' && FAVORABLES.has(v.verdict)) ajout('confirme_sans_preuve_initiale', 'avertissement', `« ${v.affirmation_id} » jugée « ${v.verdict} » alors que la première étape n'a trouvé aucune source`);
  }
  const erreurs = anomalies.filter((a) => a.gravite === 'erreur').length;
  return {coherent: erreurs === 0, anomalies, erreurs, avertissements: anomalies.length - erreurs,
    pire_verdict_individuel: pire >= 0 ? Object.keys(GRAVITE).find((k) => GRAVITE[k] === pire && vs.some((v) => v.verdict === k)) ?? null : null};
}

// ---------------------------------------------------------------------------------------------------
// 2. Inventaire des preuves à vérifier : (affirmation, source, extrait), dédoublonné.
export function inventairePreuves(recherche, verdict) {
  const out = [], vus = new Set();
  const ajout = (aff, origine, s) => {
    if (!s?.url) return;
    const k = `${aff}|${s.url}|${s.extrait ?? ''}`;
    if (vus.has(k)) return;
    vus.add(k);
    out.push({affirmation_id: aff, origine, url: s.url, titre: s.titre ?? '', extrait: s.extrait ?? ''});
  };
  for (const a of recherche?.affirmations ?? []) for (const s of a.sources ?? []) ajout(a.id, 'premiere_etape', s);
  for (const v of verdict?.verdicts ?? []) for (const s of v.sources ?? []) ajout(v.affirmation_id, 'verdict', s);
  return out;
}

// 3. Vérification réseau bornée. `fetchImpl` injectable (tests, simulation) ; sans lui, réseau réel protégé.
export async function verifierPreuves(inventaire, {fetchImpl = null, max = 12, concurrence = 4, timeoutMs = 10000, maxBytes = 1_500_000, maxRedirects = 3, actif = true} = {}) {
  const urls = [...new Set(inventaire.map((p) => p.url))];
  const pages = new Map();
  if (!actif) return inventaire.map((p) => ({...p, source: 'non_verifiee', extrait_statut: 'non_verifie', motif: 'vérification des sources désactivée ou impossible dans ce contexte'}));
  const aVerifier = urls.slice(0, max);
  let i = 0;
  const worker = async () => {
    while (i < aVerifier.length) {
      const u = aVerifier[i++];
      const pre = checkUrl(u);
      if (pre.erreur) { pages.set(u, {statut: 'refusee', erreur: pre.erreur}); continue; }
      try { pages.set(u, await fetchPage(u, {fetchImpl, timeoutMs, maxBytes, maxRedirects})); }
      catch (e) { pages.set(u, {statut: 'inaccessible', erreur: String(e.message).slice(0, 120)}); }
    }
  };
  await Promise.all(Array.from({length: Math.min(concurrence, aVerifier.length)}, worker));
  return inventaire.map((p) => {
    const page = pages.get(p.url);
    if (!page) return {...p, source: 'non_verifiee', extrait_statut: 'non_verifie', motif: `plafond de ${max} sources vérifiées atteint`};
    const base = {...p, http: page.http ?? null};
    if (page.statut === 'refusee') return {...base, source: 'refusee', extrait_statut: 'non_verifie', motif: page.erreur};
    if (page.statut === 'inaccessible') {
      const obs = inaccessibleObstacle(page);
      return {...base, source: obs ? 'obstacle_technique' : 'inaccessible', extrait_statut: 'non_verifie', motif: obs ?? page.erreur ?? 'page introuvable'};
    }
    if (page.statut === 'bloquee' || page.statut === 'non_textuelle') return {...base, source: 'non_verifiable', extrait_statut: 'non_verifie', motif: page.statut === 'bloquee' ? `accès refusé aux robots (HTTP ${page.http})` : `contenu non textuel (${page.type_contenu || 'inconnu'})`};
    if (page.statut !== 'accessible') return {...base, source: 'non_verifiable', extrait_statut: 'non_verifie', motif: page.statut};
    if (!p.extrait?.trim()) return {...base, source: 'accessible', extrait_statut: 'aucun_extrait_cite', motif: 'aucun extrait cité : page accessible mais rien à retrouver'};
    let m = matchExcerpt(page.texte, p.extrait);
    const obs = m.extrait === 'absent' ? pageObstacle(page) : null;
    if (obs) m = {extrait: 'obstacle', couverture: m.couverture, note: obs};
    return {...base, source: 'accessible', extrait_statut: m.extrait, couverture: m.couverture, motif: m.note ?? null};
  });
}

// ---------------------------------------------------------------------------------------------------
// 4. Qualification par affirmation. Niveaux (ordre croissant de force) :
//   non_etayee < source_declaree_non_verifiee < source_inaccessible < source_accessible < extrait_retrouve < corroboree
// « corroboree » : extraits retrouvés dans ≥ 2 domaines distincts. Ce n'est PAS une démonstration : voir en-tête.
const domaine = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
export function qualifierAffirmations(recherche, verdict, resultats) {
  const ids = [...new Set([...(recherche?.affirmations ?? []).map((a) => a.id), ...(verdict?.verdicts ?? []).map((v) => v.affirmation_id)])];
  return ids.map((id) => {
    const rs = resultats.filter((r) => r.affirmation_id === id);
    const v = (verdict?.verdicts ?? []).find((x) => x.affirmation_id === id);
    const trouves = rs.filter((r) => ['trouve', 'approx'].includes(r.extrait_statut));
    const dom = new Set(trouves.map((r) => domaine(r.url)));
    let niveau = 'non_etayee';
    if (rs.length) niveau = 'source_declaree_non_verifiee';
    if (rs.some((r) => ['inaccessible', 'refusee', 'obstacle_technique'].includes(r.source))) niveau = 'source_inaccessible';
    if (rs.some((r) => r.source === 'accessible')) niveau = 'source_accessible';
    if (trouves.length) niveau = 'extrait_retrouve';
    if (dom.size >= 2) niveau = 'corroboree';
    const favorable = v ? FAVORABLES.has(v.verdict) : false;
    return {affirmation_id: id, verdict: v?.verdict ?? null, niveau, sources: rs.length, extraits_retrouves: trouves.length, domaines: dom.size,
      demontree_par_le_code: false,
      alerte: favorable && ['non_etayee', 'source_inaccessible', 'source_declaree_non_verifiee'].includes(niveau)
        ? `verdict favorable (« ${v.verdict} ») sans preuve vérifiée par le code (niveau : ${niveau})` : null};
  });
}

// 5. Niveau réel de vérification EFFECTUÉ par une étape. Zéro recherche mesurée ≠ aucune page consultée :
// les lectures de pages (fetch) ne sont pas comptées par les CLI. Donc « non démontrée », jamais « aucune ».
export function niveauVerification({demande, mesure, sources = 0}) {
  if (!demande) return {niveau: 'sans_capacite', libelle: 'aucune recherche Internet disponible pour cette étape : raisonnement du modèle seulement', independante: false};
  if (mesure == null) return {niveau: 'non_mesure', libelle: 'vérification indépendante non démontrée (recherches non mesurées par le fournisseur)', independante: false};
  if (mesure > 0) return {niveau: 'recherche_mesuree', libelle: `${mesure} recherche(s) mesurée(s)${sources ? ` ; ${sources} source(s) citée(s)` : ' ; aucune source citée'}`, independante: sources > 0};
  return {niveau: 'aucune_recherche_mesuree', libelle: 'vérification indépendante non démontrée (0 recherche mesurée ; des pages ont pu être lues sans être comptées)', independante: false};
}

// 6. Rapport de fiabilité : agrège le tout en un objet stable (artefact + rapport).
export function rapportFiabilite({recherche, verdict, resultats, mesureRecherche, mesureVerdict, plan, verificationActive}) {
  const coherence = coherenceVerdict(recherche, verdict);
  const affirmations = qualifierAffirmations(recherche, verdict, resultats);
  const nb = (f) => resultats.filter(f).length;
  const sourcesCitees = (v) => (v?.verdicts ?? []).reduce((n, x) => n + (x.sources?.length ?? 0), 0);
  const sourcesRech = (recherche?.affirmations ?? []).reduce((n, a) => n + (a.sources?.length ?? 0), 0);
  const etape1 = niveauVerification({demande: plan?.web?.recherche, mesure: mesureRecherche, sources: sourcesRech});
  const etape2 = niveauVerification({demande: plan?.web?.verdict, mesure: mesureVerdict, sources: sourcesCitees(verdict)});
  const alertes = [
    ...coherence.anomalies.filter((a) => a.gravite === 'erreur').map((a) => a.message),
    ...affirmations.filter((a) => a.alerte).map((a) => `${a.affirmation_id} : ${a.alerte}`),
    ...(nb((r) => ['inaccessible', 'refusee', 'obstacle_technique'].includes(r.source)) ? [`${nb((r) => ['inaccessible', 'refusee', 'obstacle_technique'].includes(r.source))} source(s) inaccessible(s) ou refusée(s)`] : []),
    ...(nb((r) => r.extrait_statut === 'absent') ? [`${nb((r) => r.extrait_statut === 'absent')} extrait(s) cité(s) introuvable(s) sur la page (citation possiblement inventée ou page modifiée)`] : []),
  ];
  const fiable = coherence.coherent && !alertes.length;
  return {
    verification_sources: verificationActive ? 'effectuee' : 'non_effectuee',
    coherence, affirmations, etape_recherche: etape1, etape_verdict: etape2,
    totaux: {preuves: resultats.length, sources_accessibles: nb((r) => r.source === 'accessible'), extraits_retrouves: nb((r) => ['trouve', 'approx'].includes(r.extrait_statut)),
      extraits_absents: nb((r) => r.extrait_statut === 'absent'), sources_inaccessibles: nb((r) => ['inaccessible', 'refusee', 'obstacle_technique'].includes(r.source)),
      non_verifiees: nb((r) => r.source === 'non_verifiee' || r.source === 'non_verifiable')},
    alertes, indicateur: fiable ? 'sans_alerte' : 'alertes',
    avertissement: 'Indicateurs mécaniques : une source accessible et un extrait retrouvé ne démontrent pas que l\'affirmation est vraie ; l\'adéquation reste un jugement de modèle.',
  };
}
