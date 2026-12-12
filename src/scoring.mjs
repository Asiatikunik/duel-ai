// Indice de solidité EXPÉRIMENTAL et NON CALIBRÉ : niveaux de preuve + plafonds observables.
// Ce n'est pas une probabilité de vérité. Ce n'est jamais une moyenne des confiances déclarées.
// Chaque règle appliquée est consignée (champ `regles`) pour que le score soit explicable.
// Valeurs provisoires du POC, configurables dans config.json → notation.
import {isFactual, proofStatus} from './registry.mjs';
import {LOGIC_CATEGORIES} from './schemas.mjs';
import {round5} from './util.mjs';

export const DEFAULT_SCORING = {
  // Niveau de départ selon le type de la meilleure source vérifiée (type déclaré, borné par le type identifié).
  base: {scientifique: 90, institutionnel: 85, primaire: 85, specialisee: 70, presse: 65, commercial: 50, blog: 45, forum: 35, inconnu: 40},
  plafonds: {
    sansSource: 35, // aucune preuve : l'accord des IA ne compte pas, quel que soit le nombre d'agents
    deductionSansSource: 70, // raisonnement explicite : borné ensuite par ses prémisses
    extraitApprox: 70,
    extraitAbsent: 45, // page lisible mais citation introuvable : preuve insuffisante
    obstacleTechnique: 60, // page bloquée, PDF, délai, page vide ou anti-robot : ni confirmé ni infirmé
    sourceInaccessible: 30, // page introuvable (404, 410, domaine inexistant) ou URL refusée par la protection réseau
    typeNonConfirme: 70, // type déclaré scientifique / institutionnel / primaire non confirmé : niveau « spécialisée »
    origineUnique: 75, // une seule origine indépendante
    origineUniqueAutorite: 85, // exception : source à l'autorité réelle attestée (voir sourceQualification)
    premisseInvalide: 35, // prémisse retirée, circulaire, inexistante ou non factuelle
    refutationOuverte: 30, // réfutation démontrée (pertinence de la contre-preuve reconnue) ou erreur de raisonnement reconnue, non corrigée
  },
  penalites: {affaiblissementOuvert: 15, objectionNonDemontree: 0},
  tranches: [[85, 'solide'], [65, 'probable'], [40, 'fragile'], [0, 'non fiable']],
  global: {ecartMaxAuMaillonFaible: 20},
  // Filtre initial seulement : un domaine reconnu ne démontre pas l'autorité réelle d'une source sur un sujet.
  domainesReconnus: {
    scientifique: ['doi.org', 'ncbi.nlm.nih.gov', 'arxiv.org', 'nature.com', 'science.org', 'sciencedirect.com', 'springer.com',
      'wiley.com', 'tandfonline.com', 'jstor.org', 'plos.org', 'frontiersin.org', 'hal.science', 'theses.fr', 'iop.org', 'aip.org', 'aps.org'],
    institutionnel: ['.gouv.fr', '.gov', '.gov.uk', '.gc.ca', '.gob.es', '.europa.eu', '.int', '.edu', '.ac.uk', '.edu.au'],
  },
};

export const bandOf = (score, cfg = DEFAULT_SCORING) => score == null ? null : cfg.tranches.find(([min]) => score >= min)[1];

const HIGH_TYPES = ['scientifique', 'institutionnel', 'primaire'];
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const matches = (host, pat) => (pat.startsWith('.') ? host.endsWith(pat) : host === pat || host.endsWith(`.${pat}`));

// Type identifié par le programme à partir du domaine (filtre initial) : scientifique | institutionnel | null.
export function identifiedType(s, cfg = DEFAULT_SCORING) {
  const host = hostOf(s.url);
  for (const [type, pats] of Object.entries(cfg.domainesReconnus ?? {})) if (pats.some((p) => matches(host, p))) return type;
  return null;
}

// Autorité attestée : un AUTRE agent que celui qui a apporté la source l'a jugée faisant autorité sur ce sujet
// précis, pour la version courante de l'affirmation.
function authorityOf(reg, c, sourceId) {
  return c.confirmations.map((k) => reg.confirmations[k])
    .filter((k) => k.version === c.versions.length)
    .flatMap((k) => k.autorite.filter((a) => a.source === sourceId).map((a) => ({agent: k.agent, justification: a.justification})));
}

// Qualification d'une source pour une affirmation (§5) : type déclaré, type identifié, pertinence contestée,
// autorité réelle attestée. L'exception « origine unique » exige domaine reconnu ET autorité attestée ET aucune
// objection de pertinence non résolue.
export function sourceQualification(reg, c, sourceId, cfg = DEFAULT_SCORING, objStates = {}) {
  const s = reg.sources[sourceId];
  const ident = identifiedType(s, cfg);
  const autorite = authorityOf(reg, c, sourceId);
  const declaredHigh = HIGH_TYPES.includes(s.type_source);
  const confirmed = !declaredHigh || Boolean(ident) || autorite.length > 0;
  const pertinenceContestee = c.objections.map((o) => reg.objections[o])
    .filter((o) => ['source', 'citation'].includes(o.categorie) && o.force !== 'doute' && !['resolue', 'refutee', 'version_anterieure'].includes(objStates[o.id]?.etat))
    .map((o) => o.id);
  return {source: sourceId, type_declare: s.type_source, type_identifie: ident, type_confirme: Boolean(confirmed), autorite_attestee: autorite,
    pertinence_contestee: pertinenceContestee, eligible_exception: Boolean(ident && autorite.length && !pertinenceContestee.length)};
}

// Qualité d'une preuve « pour » après vérification mécanique. `counts` : compte pour l'indépendance des origines
// (seulement une citation retrouvée ; une preuve non vérifiée n'atteste aucune origine : DUEL-008).
function evidenceValue(reg, c, p, cfg, objStates) {
  const s = reg.sources[p.source];
  const q = sourceQualification(reg, c, p.source, cfg, objStates);
  let base = cfg.base[s.type_source] ?? cfg.base.inconnu;
  let typeNote = '';
  if (!q.type_confirme && base > cfg.plafonds.typeNonConfirme) {
    base = cfg.plafonds.typeNonConfirme;
    typeNote = `, type « ${s.type_source} » déclaré non confirmé (domaine non reconnu, autorité non attestée) : ${base} au plus`;
  } else if (q.type_identifie && HIGH_TYPES.includes(s.type_source) && (cfg.base[q.type_identifie] ?? base) < base) {
    base = cfg.base[q.type_identifie];
    typeNote = `, type déclaré « ${s.type_source} », domaine de type « ${q.type_identifie} » : ${base}`;
  }
  const v = s.verification;
  const ext = p.verification?.extrait;
  const obstacle = (why) => ({v: Math.min(base, cfg.plafonds.obstacleTechnique), counts: false, obstacle: true, why: `obstacle technique : ${why}${typeNote}`});
  if (v?.statut === 'refusee') return {v: Math.min(base, cfg.plafonds.sourceInaccessible), counts: false, why: `URL refusée par la protection réseau${typeNote}`};
  if (v?.statut === 'inaccessible') return v.obstacle ? obstacle(v.obstacle) : {v: Math.min(base, cfg.plafonds.sourceInaccessible), counts: false, why: `page introuvable${v.http ? ` (HTTP ${v.http})` : ''}${typeNote}`};
  if (v?.statut === 'non_verifiable') return obstacle(v.obstacle ?? 'page non vérifiable automatiquement');
  if (ext === 'obstacle') return obstacle(p.verification.note ?? 'page illisible');
  if (ext === 'trouve') return {v: base, counts: true, why: `extrait retrouvé${typeNote}`, q};
  if (ext === 'approx') return {v: Math.min(base, cfg.plafonds.extraitApprox), counts: true, why: `extrait retrouvé approximativement${typeNote}`};
  if (ext === 'absent') return {v: Math.min(base, cfg.plafonds.extraitAbsent), counts: false, why: `extrait introuvable sur la page${p.verification.note ? ` (${p.verification.note})` : ''}${typeNote}`};
  return obstacle('vérification non faite');
}

// Origines indépendantes (DUEL-014) : deux sources de même domaine OU de même origine déclarée ne font qu'une.
// L'origine déclarée par l'agent ne peut donc que réduire l'indépendance, jamais l'augmenter.
function countOrigins(reg, preuves) {
  const parent = preuves.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const keys = preuves.map((p) => {
    const s = reg.sources[p.source];
    return [s.domaine || s.url_norm, s.origine?.trim().toLowerCase() || null];
  });
  for (let i = 0; i < preuves.length; i++) {
    for (let j = 0; j < i; j++) {
      if (keys[i][0] === keys[j][0] || (keys[i][1] && (keys[i][1] === keys[j][1] || keys[i][1] === keys[j][0] || keys[j][1] === keys[i][0]))) parent[find(i)] = find(j);
    }
  }
  return new Set(preuves.map((_, i) => find(i))).size;
}

// État d'une objection (§6, DUEL-020) : une objection ne pénalise que si elle est DÉMONTRÉE :
// - contre-preuve AUTHENTIQUE (citation retrouvée sur une page accessible) pour la version visée ET pertinence établie
//   (reconnue par l'auteur : accepte ou partiel). Une citation authentique ne démontre pas sa pertinence : contestée ou
//   sans réponse, l'objection reste un désaccord tracé, sans effet sur la note ;
// - ou erreur de raisonnement, de calcul ou de dépendance reconnue par l'auteur.
// L'acceptation SANS contre-preuve authentique ni erreur logique n'est qu'une information, pas une preuve.
export function objectionState(reg, o, cfg = DEFAULT_SCORING) {
  const c = reg.contributions[o.cible];
  const dec = o.reponse?.decision ?? null;
  const base = {objection: o.id, agent: o.agent, cible: o.cible, force: o.force, categorie: o.categorie, reponse: dec, version: o.version};
  if (!c) return {...base, etat: 'sans_cible', effet: null, motif: 'cible inconnue'};
  if (o.force === 'doute') return {...base, etat: 'doute', effet: null, motif: 'simple réserve, sans effet sur la note'};
  const preuves = o.preuves.map((pid) => reg.preuves[pid]);
  const authentic = preuves.filter((p) => ['trouve', 'approx'].includes(p.verification?.extrait) && reg.sources[p.source].verification?.statut === 'accessible');
  const invalid = preuves.filter((p) => p.verification?.extrait === 'absent' || reg.sources[p.source].verification?.statut === 'refusee'
    || (reg.sources[p.source].verification?.statut === 'inaccessible' && !reg.sources[p.source].verification?.obstacle));
  const pending = preuves.filter((p) => !p.verification);
  const corrected = c.versions.some((v) => v.objection === o.id);
  if (c.statut === 'retiree' && c.retrait?.objection === o.id) return {...base, etat: 'resolue', effet: null, motif: 'contribution retirée par l\'auteur'};
  if (corrected) return {...base, etat: 'resolue', effet: null, motif: `corrigée par l'auteur (version ${c.versions.find((v) => v.objection === o.id).v})`};
  if (c.dependances_historique?.some((h) => h.objection === o.id)) return {...base, etat: 'resolue', effet: null, motif: 'dépendances corrigées par l\'auteur'};
  if ((o.version ?? 1) < c.versions.length) {
    return {...base, etat: 'version_anterieure', effet: null, motif: `vise la version ${o.version ?? 1} ; sans effet sur la version ${c.versions.length}, à réexaminer`};
  }
  const accepted = ['accepte', 'partiel'].includes(dec);
  if (authentic.length) {
    const ids = authentic.map((p) => p.id).join(', ');
    if (accepted) {
      return {...base, etat: 'demontree', demontree: true,
        effet: o.force === 'affaiblissement' ? {penalite: cfg.penalites.affaiblissementOuvert} : {plafond: cfg.plafonds.refutationOuverte},
        motif: `contre-preuve authentique (${ids}) dont la pertinence est reconnue par l'auteur (${dec}), non corrigée`};
    }
    // Citation authentique, pertinence non établie : désaccord conservé dans le registre, aucune pénalité automatique.
    if (dec === 'rejete') return {...base, etat: 'contestee', effet: null, motif: `contre-preuve authentique (${ids}) dont la pertinence est contestée par l'auteur : désaccord tracé, pertinence non établie, sans effet sur la note`};
    return {...base, etat: 'non_tranchee', effet: null, motif: `contre-preuve authentique (${ids}) sans réponse de l'auteur : pertinence non établie, sans effet sur la note`};
  }
  if (pending.length) return {...base, etat: 'en_attente', effet: null, motif: 'contre-preuve pas encore vérifiée'};
  if (invalid.length) return {...base, etat: 'refutee', effet: null, motif: `contre-preuve non retrouvée (${invalid.map((p) => p.id).join(', ')}) : objection invalidée par la vérification`};
  if (preuves.length) return {...base, etat: 'non_demontree', effet: null, motif: 'contre-preuve non vérifiable (obstacle technique) : objection non démontrée'};
  if (LOGIC_CATEGORIES.includes(o.categorie) && accepted) {
    return {...base, etat: 'reconnue', demontree: true, effet: o.force === 'refutation' ? {plafond: cfg.plafonds.refutationOuverte} : {penalite: cfg.penalites.affaiblissementOuvert},
      motif: `erreur de ${o.categorie} établie sans source externe et reconnue par l'auteur, non corrigée`};
  }
  const pen = cfg.penalites.objectionNonDemontree;
  return {...base, etat: accepted ? 'acceptee_non_demontree' : dec === 'rejete' ? 'rejetee_non_demontree' : 'non_demontree',
    effet: pen ? {penalite: pen} : null, motif: `aucune contre-preuve authentique${accepted ? ' (acceptée par l\'auteur : information, pas une preuve)' : ''} : sans effet sur la note`};
}

export function objectionStates(reg, cfg = DEFAULT_SCORING) {
  return Object.fromEntries(Object.values(reg.objections).map((o) => [o.id, objectionState(reg, o, cfg)]));
}

export function scoreAll(reg, cfg = DEFAULT_SCORING) {
  const out = {};
  const objStates = objectionStates(reg, cfg);
  const contribs = Object.values(reg.contributions);
  const own = (c) => {
    const regles = [];
    // Seules les preuves ACTIVES de la version courante comptent (DUEL-005, DUEL-021) ; les autres restent dans l'historique.
    const all = c.preuves.map((pid) => ({p: reg.preuves[pid], st: proofStatus(reg, c, reg.preuves[pid])}));
    const pros = all.filter((x) => x.st.etat === 'active').map((x) => x.p);
    const inactive = all.filter((x) => x.st.etat === 'inactive').length;
    if (inactive) regles.push(`${inactive} preuve(s) d'une version antérieure inactive(s) pour la version ${c.versions.length}`);
    for (const x of all.filter((y) => !['active', 'inactive'].includes(y.st.etat))) regles.push(`preuve ${x.p.id} ${x.st.etat}, non comptée : ${x.st.motif}`);
    let score;
    let diag = null;
    if (!pros.length) {
      score = c.type === 'deduction' ? cfg.plafonds.deductionSansSource : cfg.plafonds.sansSource;
      regles.push(c.type === 'deduction' ? `déduction sans source : ${score} au plus, puis bornée par ses prémisses`
        : `aucune source pour la version courante : plafond ${score} (l'accord des IA n'est pas une preuve)`);
      if (c.type !== 'deduction') diag = 'preuve_insuffisante';
    } else {
      const vals = pros.map((p) => ({p, ...evidenceValue(reg, c, p, cfg, objStates)}));
      const best = vals.reduce((a, b) => (b.v > a.v ? b : a));
      score = best.v;
      regles.push(`meilleure preuve ${best.p.id} (${reg.sources[best.p.source].type_source}, ${best.why}) : ${best.v}`);
      if (best.obstacle) diag = 'obstacle_technique';
      const counting = vals.filter((x) => x.counts).map((x) => x.p);
      if (countOrigins(reg, counting) <= 1 && score > cfg.plafonds.origineUnique) {
        const q = best.counts && reg.preuves[best.p.id].verification?.extrait === 'trouve' ? sourceQualification(reg, c, best.p.source, cfg, objStates) : null;
        const cap = q?.eligible_exception ? cfg.plafonds.origineUniqueAutorite : cfg.plafonds.origineUnique;
        if (score > cap) score = cap;
        regles.push(q?.eligible_exception
          ? `une seule origine, mais source reconnue (${q.type_identifie}) dont l'autorité sur ce sujet est attestée par ${q.autorite_attestee.map((a) => a.agent).join(', ')} : plafond ${cap}`
          : `une seule origine indépendante : plafond ${cap}`);
      }
    }
    for (const oid of c.objections) {
      const st = objStates[oid];
      if (!st) continue;
      if (st.demontree) diag = 'contredite';
      else if (['contestee', 'non_tranchee'].includes(st.etat) && diag !== 'contredite') {
        diag = 'contestee';
        regles.push(`objection ${oid} (${st.etat}) : ${st.motif}`);
      }
      if (!st.effet) continue;
      if (st.effet.plafond != null && score > st.effet.plafond) {
        score = st.effet.plafond;
        regles.push(`objection ${oid} (${st.etat}) : ${st.motif} → plafond ${st.effet.plafond}`);
      } else if (st.effet.penalite) {
        score -= st.effet.penalite;
        regles.push(`objection ${oid} (${st.etat}) : ${st.motif} → −${st.effet.penalite}`);
      }
    }
    return {score: Math.max(0, score), regles, diag};
  };

  // Les prémisses bornent les conclusions (minimum, jamais la moyenne). Une prémisse retirée, circulaire,
  // inexistante ou non factuelle invalide une conclusion factuelle (DUEL-006).
  const memo = new Map();
  const visiting = new Set();
  const compute = (id) => {
    if (memo.has(id)) return memo.get(id);
    const c = reg.contributions[id];
    if (!c || c.statut === 'retiree') return null;
    visiting.add(id);
    const deps = c.depend_de.map((d) => {
      const t = reg.contributions[d];
      if (!t) return {d, invalide: 'prémisse inexistante'};
      if (t.statut === 'retiree') return {d, invalide: 'prémisse retirée'};
      if (visiting.has(d)) return {d, invalide: 'dépendance circulaire'};
      const r = compute(d);
      if (!r) return {d, invalide: 'prémisse non évaluable'};
      if (r.score == null) return isFactual(c) ? {d, invalide: `prémisse non factuelle (${t.type})`} : {d, ignore: true};
      return {d, score: r.score};
    }).filter((x) => !x.ignore);
    visiting.delete(id);
    const invalid = deps.filter((x) => x.invalide);
    const scored = deps.filter((x) => x.score != null);
    const weakest = scored.length ? scored.reduce((a, b) => (b.score < a.score ? b : a)) : null;
    let res;
    if (isFactual(c)) {
      const r = own(c);
      if (weakest && weakest.score < r.score) {
        r.regles.push(`bornée par sa prémisse ${weakest.d} : ${weakest.score}`);
        r.score = weakest.score;
      }
      if (invalid.length && r.score > cfg.plafonds.premisseInvalide) {
        r.score = cfg.plafonds.premisseInvalide;
        r.regles.push(`prémisse invalide (${invalid.map((x) => `${x.d} : ${x.invalide}`).join(' ; ')}) : plafond ${cfg.plafonds.premisseInvalide}`);
      }
      const score = round5(r.score);
      const diagnostic = invalid.length ? 'premisse_invalide' : r.diag ?? (score < 65 ? 'preuve_insuffisante' : 'etayee');
      res = {score, regles: r.regles, diagnostic};
    } else {
      // Idée, recommandation, hypothèse, prévision, opinion : pas d'indice de vérité.
      // On affiche la solidité de la prémisse factuelle la plus faible, et l'évaluation propre au type.
      const prem = invalid.length ? Math.min(cfg.plafonds.premisseInvalide, weakest?.score ?? 100) : weakest?.score ?? null;
      const regles = [];
      if (weakest) regles.push(`prémisse la plus faible ${weakest.d} : ${weakest.score}`);
      if (invalid.length) regles.push(`prémisse invalide (${invalid.map((x) => `${x.d} : ${x.invalide}`).join(' ; ')}) : ${cfg.plafonds.premisseInvalide} au plus`);
      if (!regles.length) regles.push('aucune prémisse factuelle déclarée');
      res = {score: null, premisses: prem, premisse_faible: invalid[0]?.d ?? weakest?.d ?? null, regles, diagnostic: invalid.length ? 'premisse_invalide' : null};
    }
    res.tranche = bandOf(res.score ?? null, cfg);
    memo.set(id, res);
    return res;
  };
  for (const c of contribs) {
    const r = compute(c.id);
    if (r) out[c.id] = r;
  }
  return out;
}

// Un groupe de doublons ne compte qu'une fois (sa meilleure note), seulement si son équivalence a été confirmée par
// un autre agent que celui qui l'a proposé (DUEL-022). Un groupe seulement proposé n'a aucun effet sur les indices.
function dedupe(reg, list, scores) {
  const groupOf = new Map((reg.doublons ?? []).filter((g) => g.confirme).flatMap((g) => g.ids.map((i) => [i, g.id])));
  const keep = new Map();
  for (const c of list) {
    const k = groupOf.get(c.id) ?? c.id;
    if (!keep.has(k) || scores[c.id].score > scores[keep.get(k).id].score) keep.set(k, c);
  }
  return [...keep.values()];
}

// Indice borné : moyenne plafonnée au maillon le plus faible + écart (jamais une probabilité).
function boundedIndex(list, scores, cfg) {
  if (!list.length) return null;
  const weakest = list.reduce((a, b) => (scores[b.id].score < scores[a.id].score ? b : a));
  const mean = list.reduce((s, c) => s + scores[c.id].score, 0) / list.length;
  const cap = scores[weakest.id].score + cfg.global.ecartMaxAuMaillonFaible;
  const indice = round5(Math.min(mean, cap));
  return {indice, tranche: bandOf(indice, cfg), maillon_faible: {id: weakest.id, score: scores[weakest.id].score}, nb: list.length, moyenne: Math.round(mean), plafond: cap};
}

// Quatre indicateurs séparés (§8), tous expérimentaux et non calibrés :
// 1. solidité de la RÉPONSE PRINCIPALE : toutes les affirmations factuelles porteuses (déclarées par leurs auteurs à
//    l'analyse, jamais choisies par le synthétiseur), plus celles que la réponse courte cite. Le synthétiseur peut
//    élargir cet ensemble, jamais le réduire : il ne peut pas ne garder que les mieux notées ;
// 2. solidité globale du DOSSIER : toutes les affirmations factuelles actives, porteuses ou non ;
// 3. COUVERTURE documentaire : part des porteuses factuelles dont une citation est retrouvée (version courante) ;
// 4. VÉRIFIABILITÉ technique : part des preuves actives dont la page a pu être lue, indépendamment de ce qu'elle prouve.
export function globalIndex(reg, scores, cfg = DEFAULT_SCORING, {citesReponse = []} = {}) {
  const active = Object.values(reg.contributions).filter((c) => c.statut !== 'retiree' && isFactual(c) && scores[c.id]?.score != null);
  const cited = new Set(citesReponse);
  const allMain = active.filter((c) => c.porteuse || cited.has(c.id));
  const main = dedupe(reg, allMain, scores);
  const dossier = dedupe(reg, active, scores);
  const porteuses = dedupe(reg, active.filter((c) => c.porteuse), scores);
  const merged = allMain.length - main.length;
  const actives = (c) => c.preuves.map((pid) => reg.preuves[pid]).filter((p) => proofStatus(reg, c, p).etat === 'active');
  const isCovered = (c) => actives(c).some((p) => ['trouve', 'approx'].includes(p.verification?.extrait));
  const covered = porteuses.filter(isCovered);
  const activeProofs = Object.values(reg.contributions).filter((c) => c.statut !== 'retiree')
    .flatMap(actives);
  const readable = activeProofs.filter((p) => ['trouve', 'approx', 'absent'].includes(p.verification?.extrait));
  const st = objectionStates(reg, cfg);
  const desaccords = Object.values(reg.objections).filter((o) => o.force !== 'doute' && ['ouverte', 'rejetee'].includes(o.statut)
    && !['resolue', 'version_anterieure'].includes(st[o.id]?.etat) && reg.contributions[o.cible]?.porteuse && reg.contributions[o.cible]?.statut !== 'retiree');
  const m = boundedIndex(main, scores, cfg);
  const d = boundedIndex(dossier, scores, cfg);
  const part = (a, b) => (b ? {n: a, total: b, part: Math.round((100 * a) / b)} : null);
  return {
    indice: m?.indice ?? null, tranche: m?.tranche ?? null, maillon_faible: m?.maillon_faible ?? null,
    reponse_principale: m ? {...m, ajoutees_par_la_synthese: allMain.filter((c) => !c.porteuse).map((c) => c.id)} : null,
    dossier: d,
    couverture: porteuses.length ? {verifiees: covered.length, total: porteuses.length, part: Math.round((100 * covered.length) / porteuses.length)} : null,
    verifiabilite: part(readable.length, activeProofs.length),
    nb_porteuses_factuelles: porteuses.length, doublons_fusionnes: merged,
    desaccords_porteurs: desaccords.map((o) => o.id),
    explication: m ? `moyenne des ${m.nb} affirmations factuelles de la réponse principale${merged ? ` (${merged} doublon(s) compté(s) une fois)` : ''} (${m.moyenne}), `
      + `plafonnée à maillon faible + ${cfg.global.ecartMaxAuMaillonFaible} (${m.plafond}), arrondie à 5` : 'aucune affirmation factuelle porteuse : pas d\'indice',
  };
}
