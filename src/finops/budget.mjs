// DUEL V4 — contrôles de budget AVANT chaque appel et avant l'exécution. Fonctionne depuis le registre local seul.
// Politique v4.finops.budgets :
//   api_payant : {max_usd_jour, max_usd_mois}  — obligatoire pour tout agent « api_payant » ; sinon le budget n'est pas
//                contrôlable et l'appel est REFUSÉ (jamais de repli silencieux vers un fournisseur payant).
//   quotas     : {<agent>: {max_appels_jour}}  — plafond local pour abonnements et crédits gratuits.
// Chaque agent payant déclare facturation.cout_max_par_appel_usd (borne haute) : sert à réserver le budget avant l'appel.
// La borne est conservée dans la mesure (cout.reserve_usd) : un coût réel inconnu reste compté à la borne de SA tentative.
export class BudgetRefus extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Un plafond présent mais non numérique rendrait toutes les comparaisons fausses, donc le budget ouvert.
const plafondValide = (v) => Number.isFinite(v) && v >= 0;
const jourDe = (iso) => String(iso ?? '').slice(0, 10);
const moisDe = (iso) => String(iso ?? '').slice(0, 7);

export function depenses(ledger, now = new Date()) {
  const j = now.toISOString().slice(0, 10), mo = now.toISOString().slice(0, 7);
  const out = {jour_usd: 0, mois_usd: 0, appels_jour: {}, reserve_inconnus_jour_usd: 0, reserve_inconnus_mois_usd: 0, sans_reserve_jour: 0, sans_reserve_mois: 0};
  for (const m of ledger.all()) {
    if (!m.donnees_reelles) continue;
    const d = jourDe(m.debut), mo2 = moisDe(m.debut);
    if (d === j) out.appels_jour[m.agent] = (out.appels_jour[m.agent] ?? 0) + 1;
    if (m.facturation?.mode !== 'api_payant') continue;
    const usd = m.cout?.marginal_reel_usd;
    if (usd == null) {
      const r = m.cout?.reserve_usd;
      if (!plafondValide(r)) { if (d === j) out.sans_reserve_jour += 1; if (mo2 === mo) out.sans_reserve_mois += 1; continue; }
      if (d === j) out.reserve_inconnus_jour_usd += r;
      if (mo2 === mo) out.reserve_inconnus_mois_usd += r;
      continue;
    }
    if (d === j) out.jour_usd += usd;
    if (mo2 === mo) out.mois_usd += usd;
  }
  return out;
}

export function verifierAvantAppel({ledger, agentName, agentCfg, config, engage = {usd: 0, appels: {}}, now = new Date(), nature = 'reel'}) {
  if (nature !== 'reel') return {ok: true, simule: true};
  const fact = agentCfg?.facturation ?? {};
  const b = config.v4?.finops?.budgets ?? {};
  let dep, corrompues;
  try { dep = depenses(ledger, now); corrompues = ledger.corrompues(); } catch (e) { throw new BudgetRefus('registre_illisible', `registre FINOPS local illisible : budget incontrôlable, appel refusé (${e.message})`); }
  const q = b.quotas?.[agentName];
  // Registre incomplet : dépenses et quotas sous-estimés possibles → refus, jusqu'à réparation manuelle du fichier.
  if (corrompues > 0 && (fact.mode === 'api_payant' || q?.max_appels_jour != null)) {
    throw new BudgetRefus('registre_incomplet', `registre FINOPS local : ${corrompues} ligne(s) illisible(s) ou invalide(s) dans mesures.jsonl, budget incontrôlable : appel refusé (réparer ou archiver le fichier après contrôle)`);
  }
  if (q?.max_appels_jour != null && !plafondValide(q.max_appels_jour)) throw new BudgetRefus('budget_invalide', `plafond max_appels_jour invalide pour ${agentName} : appel refusé`);
  if (q?.max_appels_jour != null) {
    const n = (dep.appels_jour[agentName] ?? 0) + (engage.appels?.[agentName] ?? 0);
    if (n >= q.max_appels_jour) throw new BudgetRefus('quota_local', `plafond local de ${q.max_appels_jour} appel(s)/jour atteint pour ${agentName}`);
  }
  if (fact.mode !== 'api_payant') return {ok: true};
  const p = b.api_payant;
  if (!p || (p.max_usd_jour == null && p.max_usd_mois == null)) {
    throw new BudgetRefus('budget_non_configure', `${agentName} est payant à l'usage et aucun budget (v4.finops.budgets.api_payant) n'est configuré : appel refusé`);
  }
  if ([p.max_usd_jour, p.max_usd_mois].some((v) => v != null && !plafondValide(v))) {
    throw new BudgetRefus('budget_invalide', 'budget api_payant non numérique ou négatif : appel refusé');
  }
  if (!plafondValide(fact.cout_max_par_appel_usd)) {
    throw new BudgetRefus('plafond_appel_inconnu', `${agentName} : facturation.cout_max_par_appel_usd absent, budget incontrôlable : appel refusé`);
  }
  const cible = fact.cout_max_par_appel_usd;
  const reserve = engage.usd ?? 0;
  // Coût réel inconnu : compté à la borne de la tentative d'origine, jamais à 0 ni à celle de l'appel suivant.
  if ((p.max_usd_jour != null && dep.sans_reserve_jour) || (p.max_usd_mois != null && dep.sans_reserve_mois)) {
    throw new BudgetRefus('reserve_historique_inconnue', 'registre FINOPS local : appel payant de coût inconnu et sans réserve d\'origine sur la période, budget incontrôlable : appel refusé');
  }
  const jour = dep.jour_usd + dep.reserve_inconnus_jour_usd + reserve;
  const mois = dep.mois_usd + dep.reserve_inconnus_mois_usd + reserve;
  if (p.max_usd_jour != null && jour + cible > p.max_usd_jour) {
    throw new BudgetRefus('budget_jour', `budget journalier api_payant dépassé : ${jour.toFixed(4)} $ engagés + ${cible} $ max pour cet appel > ${p.max_usd_jour} $`);
  }
  if (p.max_usd_mois != null && mois + cible > p.max_usd_mois) {
    throw new BudgetRefus('budget_mois', `budget mensuel api_payant dépassé : ${mois.toFixed(4)} $ + ${cible} $ max > ${p.max_usd_mois} $`);
  }
  return {ok: true, depense_jour_usd: dep.jour_usd, reserve_usd: reserve + cible};
}
