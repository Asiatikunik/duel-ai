// Registre des capacités pour la recherche : celui des fournisseurs (src/providers.mjs), complété par ce qui est
// MESURÉ (historique des exécutions de recherche réelles) et par la politique d'attribution. Aucune capacité supposée :
// une valeur inconnue reste null.
import {buildRegistry} from '../providers.mjs';
import {listRuns, Run, RUNS} from '../store.mjs';

export const CATEGORIES_RECHERCHE = ['local', 'gratuit', 'abonnement']; // jamais « api_payant » en V1

// Ce qui distingue les adaptateurs pour la recherche (constaté dans leur code, pas théorique).
const PARTICULARITES = {
  'claude-cli': {lecture_pages: true, multilingue: true, navigateur: false, contexte_max_prompt: 120_000},
  'codex-cli': {lecture_pages: true, multilingue: true, navigateur: false, contexte_max_prompt: 120_000},
  'ollama-searxng': {lecture_pages: true, multilingue: false, navigateur: false, contexte_max_prompt: 6_000}, // numCtx 8192 : prompts courts seulement
};

const mediane = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);

export function historiqueMesure(runsDir = RUNS, {limite = 30} = {}) {
  const h = {};
  for (const r of listRuns(runsDir).filter((x) => x.moteur === 'recherche').slice(-limite)) {
    let ev;
    try { ev = new Run(r.id, runsDir).events(); } catch { continue; }
    for (const e of ev) {
      if (e.type !== 'appel' || e.nature !== 'reel') continue;
      const s = (h[e.agent] ??= {appels: 0, echecs: 0, quotas: 0, durees: [], erreurs: []});
      s.appels += 1;
      if (e.errorKind === 'quota') s.quotas += 1;
      else if (!e.ok) { s.echecs += 1; s.erreurs.push(e.errorKind); }
      else if (e.durationSec != null) s.durees.push(e.durationSec);
    }
  }
  return Object.fromEntries(Object.entries(h).map(([k, s]) => [k, {appels: s.appels, echecs: s.echecs, quotas: s.quotas,
    duree_mediane_s: mediane(s.durees), dernieres_erreurs: s.erreurs.slice(-5)}]));
}

export function registreCapacites(config, adapters, {historique = {}} = {}) {
  const base = buildRegistry(config, adapters);
  const autorisees = (config.v4?.recherche?.categories_autorisees ?? CATEGORIES_RECHERCHE).filter((c) => CATEGORIES_RECHERCHE.includes(c));
  const quotas = config.v4?.finops?.budgets?.quotas ?? {};
  const out = {};
  for (const [nom, p] of Object.entries(base)) {
    const part = PARTICULARITES[p.adapter] ?? {lecture_pages: false, multilingue: null, navigateur: false, contexte_max_prompt: null};
    const raison = !p.disponible ? p.raison_indisponibilite
      : !autorisees.includes(p.categorie) ? `catégorie « ${p.categorie} » interdite en recherche (aucune dépense)`
        : p.capacites.headless === false ? 'intervention manuelle requise' : null;
    out[nom] = {...p, ...part, quota_jour: quotas[nom]?.max_appels_jour ?? null, historique: historique[nom] ?? null,
      eligible: raison == null, raison_ineligibilite: raison};
  }
  return out;
}

export const estLocal = (p) => p?.categorie === 'local';
const peutChercher = (p) => p?.eligible && p.capacites.recherche_web;

// Coordinateur : fournisseur par défaut puis secours (configurables). Jamais le petit modèle local.
export function choisirCoordinateur(reg, config, {exclus = new Set()} = {}) {
  const c = config.v4?.recherche?.coordinateur ?? {};
  const ordre = [c.defaut, ...(c.secours ?? [])].filter(Boolean);
  const nom = ordre.find((n) => reg[n]?.eligible && !estLocal(reg[n]) && !exclus.has(n));
  return nom ?? null;
}

export function chercheurs(reg, config) {
  const liste = config.v4?.recherche?.chercheurs ?? Object.keys(reg);
  return liste.filter((n) => peutChercher(reg[n]));
}

// Spécialisations confiées au modèle local quand il est activé : des collectes simples, au plus une par vague.
const LOCALES = ['officielle', 'historique', 'primaire'];

// Attribution : charge équilibrée entre fournisseurs capables ; jamais une recherche web à un agent sans web.
export function attribuer(missions, reg, noms, {charge = {}, plafond = Infinity} = {}) {
  const compte = {...charge};
  let localPris = false;
  return missions.map((m) => {
    const candidats = noms.filter((n) => (compte[n] ?? 0) < plafond && (!estLocal(reg[n]) || (!localPris && LOCALES.includes(m.specialisation))));
    // à charge égale : ordre de la liste (alternance naturelle entre les premiers)
    const agent = candidats.sort((a, b) => (compte[a] ?? 0) - (compte[b] ?? 0) || noms.indexOf(a) - noms.indexOf(b))[0] ?? null;
    if (agent) { compte[agent] = (compte[agent] ?? 0) + 1; if (estLocal(reg[agent])) localPris = true; }
    return {...m, agent, fournisseur: agent ? reg[agent].fournisseur : null};
  });
}

// Relecteur des preuves : jamais le modèle local ; de préférence un fournisseur différent de l'auteur majoritaire.
export function choisirRelecteur(reg, config, fournisseursAuteurs, {exclus = new Set()} = {}) {
  const liste = config.v4?.recherche?.relecteurs ?? Object.keys(reg);
  const ok = liste.filter((n) => reg[n]?.eligible && !estLocal(reg[n]) && !exclus.has(n));
  const compte = {};
  for (const f of fournisseursAuteurs) compte[f] = (compte[f] ?? 0) + 1;
  return ok.sort((a, b) => (compte[reg[a].fournisseur] ?? 0) - (compte[reg[b].fournisseur] ?? 0))[0] ?? null;
}
