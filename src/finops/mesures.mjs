// DUEL V4 — mesures FINOPS par appel (contrat « duel-mesures/2 »).
//
// Évolution du contrat « duel-mesures/1 » (src/finops-export.mjs, conservé tel quel pour les anciennes exécutions) :
// une mesure par TENTATIVE d'appel (retries et échecs inclus), identifiant déterministe, facturation et coûts séparés.
//
// Règles d'honnêteté (jamais assouplies) :
//  - une valeur inconnue est `null`, jamais 0 ; les agrégats comptent les inconnues à part ;
//  - coût ÉQUIVALENT API (prix catalogue : estimation) ≠ coût MARGINAL RÉEL (ce qui est réellement facturé en plus) ;
//  - abonnement : marginal 0 « forfait_declare » (aucune facture supplémentaire par appel) mais la consommation de quota
//    reste exprimée en tokens/appels, et les informations de quota restent `null` quand le fournisseur ne les publie pas ;
//  - une exécution simulée porte `donnees_reelles: false` et n'entre dans aucun budget ni statistique de coût.
import {sha256} from '../util.mjs';

export const FORMAT_V2 = 'duel-mesures/2';
export const MODES_FACTURATION = ['abonnement', 'api_payant', 'credits_gratuits', 'inconnu'];
export const STATUTS = ['ok', 'echec', 'annule'];

const num = (v) => (Number.isFinite(v) ? v : null);
const r6 = (x) => (x == null ? null : Math.round(x * 1e6) / 1e6);

export const mesureId = (duelId, appelId, tentative) => sha256(`${duelId}|${appelId}|${tentative}`).slice(0, 32);

// Tarif configurable et daté : v4.finops.tarifs[<modèle ou agent>] = {date, source, entree_par_mtok, sortie_par_mtok,
// cache_lu_par_mtok?, recherche_par_millier?}. Sans tarif ou sans tokens mesurés : null (pas de coût inventé).
export function coutEquivalent(usage, tarif) {
  if (!tarif || !usage) return null;
  const neuve = num(usage.entree_neuve), sortie = num(usage.sortie);
  if (neuve == null || sortie == null || !Number.isFinite(tarif.entree_par_mtok) || !Number.isFinite(tarif.sortie_par_mtok)) return null;
  const lu = num(usage.cache_lu) ?? 0; // cache non publié → 0 token facturé au tarif cache : sous-estimation signalée par la source
  let usd = (neuve * tarif.entree_par_mtok + sortie * tarif.sortie_par_mtok) / 1e6;
  if (Number.isFinite(tarif.cache_lu_par_mtok)) usd += (lu * tarif.cache_lu_par_mtok) / 1e6;
  if (Number.isFinite(tarif.recherche_par_millier) && num(usage.recherches_web) != null) usd += (usage.recherches_web * tarif.recherche_par_millier) / 1000;
  return r6(usd);
}

export function tarifDe(config, agentCfg, modele) {
  const t = config.v4?.finops?.tarifs ?? {};
  return t[modele] ?? t[agentCfg?.model] ?? t[agentCfg?.fournisseur] ?? null;
}

// Construit la mesure d'UNE tentative. `usage` = sortie normalisée des adaptateurs (usage.mjs) ou null.
export function buildMesure({duelId, appelId, mode, agent, agentCfg = {}, modele = null, round = null, role = null, tentative = 1,
  debut, fin = null, durationSec = null, usage = null, ok, errorKind = null, annule = false, nature = 'reel', quota = null, config = {}, reserveUsd = agentCfg.facturation?.cout_max_par_appel_usd}) {
  const reel = nature === 'reel';
  const fact = agentCfg.facturation?.mode ?? 'inconnu';
  const facturation = MODES_FACTURATION.includes(fact) ? fact : 'inconnu';
  const mesure = Boolean(usage) && reel;
  const tarif = reel ? tarifDe(config, agentCfg, modele) : null;
  let equivalent = null, srcEq = reel ? 'inconnu' : 'simule';
  if (reel && Number.isFinite(usage?.cout_indicatif_usd)) { equivalent = r6(usage.cout_indicatif_usd); srcEq = 'cli_catalogue'; }
  else if (reel && Number.isFinite(usage?.cout_equivalent_usd)) { equivalent = r6(usage.cout_equivalent_usd); srcEq = 'fournisseur'; }
  else if (reel) { const c = coutEquivalent(usage, tarif); if (c != null) { equivalent = c; srcEq = `tarif_config:${tarif.date ?? 'sans_date'}`; } }
  let marginal = null, srcMa = reel ? 'inconnu' : 'simule';
  if (reel && facturation === 'abonnement') { marginal = 0; srcMa = 'forfait_declare'; }
  else if (reel && facturation === 'credits_gratuits') { marginal = 0; srcMa = 'credits_gratuits_declares'; }
  else if (reel && facturation === 'api_payant' && Number.isFinite(usage?.cout_reel_usd)) { marginal = r6(usage.cout_reel_usd); srcMa = 'fournisseur'; }
  else if (reel && facturation === 'api_payant' && equivalent != null && !annule) { marginal = equivalent; srcMa = `estime_depuis_${srcEq}`; }
  const entree = num(usage?.entree);
  return {
    format: FORMAT_V2, mesure_id: mesureId(duelId, appelId, tentative), duel_id: duelId, appel_id: appelId, mode,
    agent, fournisseur: agentCfg.fournisseur ?? null, modele, round, role, tentative,
    debut: debut ?? null, fin, duree_s: num(durationSec),
    statut: annule ? 'annule' : ok ? 'ok' : 'echec', erreur: annule ? 'annule' : errorKind ?? null,
    nature, donnees_reelles: reel,
    tokens: {entree_neuve: num(usage?.entree_neuve), cache_lu: num(usage?.cache_lu), cache_ecrit: num(usage?.cache_ecrit),
      entree_totale: entree, sortie: num(usage?.sortie), raisonnement: num(usage?.raisonnement)},
    recherches_web: num(usage?.recherches_web),
    facturation: {mode: facturation},
    cout: {equivalent_api_usd: equivalent, source_equivalent: srcEq, marginal_reel_usd: marginal, source_marginal: srcMa, tarif_date: tarif?.date ?? null,
      // Borne haute en vigueur au moment de CETTE tentative : seule référence si le coût réel reste inconnu.
      reserve_usd: reel && facturation === 'api_payant' && num(reserveUsd) >= 0 ? num(reserveUsd) : null},
    quota: quota ?? null,
    provenance: {tokens: !reel ? 'simule' : mesure ? 'mesure' : 'inconnu', recherches: !reel ? 'simule' : Number.isFinite(usage?.recherches_web) ? 'mesure' : 'inconnu',
      fiabilite: !reel ? 'nulle' : mesure ? (usage.entree_neuve != null ? 'haute' : 'moyenne') : 'aucune'},
    ...(usage?.auxiliaire ? {dont_auxiliaire: usage.auxiliaire} : {}), // déjà inclus dans les totaux : informatif, ne jamais re-additionner
  };
}

export function validerMesure(m) {
  const e = [];
  if (!m || m.format !== FORMAT_V2) e.push(`format ${FORMAT_V2} attendu`);
  for (const k of ['mesure_id', 'duel_id', 'appel_id', 'mode', 'agent']) if (typeof m?.[k] !== 'string' || !m[k]) e.push(`${k} manquant`);
  if (!STATUTS.includes(m?.statut)) e.push('statut invalide');
  if (!MODES_FACTURATION.includes(m?.facturation?.mode)) e.push('facturation.mode invalide');
  for (const [k, v] of Object.entries(m?.tokens ?? {})) if (v != null && !(Number.isFinite(v) && v >= 0)) e.push(`tokens.${k} invalide`);
  for (const k of ['equivalent_api_usd', 'marginal_reel_usd', 'reserve_usd']) { const v = m?.cout?.[k]; if (v != null && !(Number.isFinite(v) && v >= 0)) e.push(`cout.${k} invalide`); }
  return e;
}

// Reconstruit les mesures d'une exécution depuis son journal (evenements.jsonl) : récupération après interruption de la
// collecte directe, et pont pour les anciennes exécutions (quick/standard/deep). Identifiants déterministes → sans doublon.
export function mesuresDepuisJournal(run, config) {
  const ev = run.events();
  const debut = ev.find((e) => e.type === 'execution.debut');
  const nature = debut?.nature ?? 'reel';
  const mode = debut?.mode ?? 'inconnu';
  const compte = {};
  return ev.filter((e) => e.type === 'appel').map((e) => {
    const appelId = e.appel_id ?? `${e.etape}.${e.agent}`;
    const tentative = e.tentative ?? (compte[appelId] = (compte[appelId] ?? 0) + 1);
    return buildMesure({duelId: run.id, appelId, mode: e.mode ?? mode, agent: e.agent, agentCfg: config.agents?.[e.agent], modele: e.modele ?? null,
      round: e.round ?? null, role: e.role ?? null, tentative, debut: e.startedAt, fin: e.fin ?? null, durationSec: e.durationSec, usage: e.usage ?? null,
      ok: Boolean(e.ok), errorKind: e.errorKind ?? null, annule: e.errorKind === 'annule', nature: e.nature ?? nature, config,
      reserveUsd: e.reserve_usd ?? null}); // jamais le plafond de la configuration actuelle
  });
}

const somme = (list, f) => {
  const vals = list.map(f);
  const connus = vals.filter((v) => v != null);
  return {total: connus.length ? r6(connus.reduce((a, b) => a + b, 0)) : null, inconnus: vals.length - connus.length};
};

// Agrégat déterministe (aucun appel IA) : les inconnues sont comptées, jamais additionnées comme 0.
export function agregerMesures(list) {
  return {
    appels: list.length, echecs: list.filter((m) => m.statut === 'echec').length, annules: list.filter((m) => m.statut === 'annule').length,
    retries: list.filter((m) => m.tentative > 1).length,
    duree_s: somme(list, (m) => m.duree_s),
    entree_neuve: somme(list, (m) => m.tokens.entree_neuve), cache_lu: somme(list, (m) => m.tokens.cache_lu),
    entree_totale: somme(list, (m) => m.tokens.entree_totale), sortie: somme(list, (m) => m.tokens.sortie),
    recherches_web: somme(list, (m) => m.recherches_web),
    cout_equivalent_api_usd: somme(list, (m) => m.cout.equivalent_api_usd), cout_marginal_reel_usd: somme(list, (m) => m.cout.marginal_reel_usd),
  };
}
