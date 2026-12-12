// DUEL V4 — registre des fournisseurs et de leurs CAPACITÉS. Les stratégies de mode ne connaissent jamais un fournisseur
// concret : elles demandent des capacités (« recherche web indépendante ») et le registre répond ou refuse explicitement.
// Les capacités viennent de valeurs par défaut par type d'adaptateur, surchargées par config.agents.<nom>.capacites.
//   citations : false | 'declarees' (sources écrites par le modèle, non garanties) | 'natives' (fournies par le moteur de recherche)
import {existsSync} from 'node:fs';

export const CAPACITES_DEFAUT = {
  'claude-cli': {texte: true, recherche_web: true, citations: 'declarees', structure: true, mesure_tokens: true, mesure_recherches: true,
    cout_estime: true, cli: true, api: false, headless: true},
  'codex-cli': {texte: true, recherche_web: true, citations: 'declarees', structure: true, mesure_tokens: true, mesure_recherches: true,
    cout_estime: false, cli: true, api: false, headless: true},
  'perplexity-agent-api': {texte: true, recherche_web: true, citations: 'natives', structure: true, mesure_tokens: true, mesure_recherches: true,
    cout_estime: true, cli: false, api: true, headless: true},
  // V4.1 : modèle ouvert local (Ollama) + recherche SearXNG pilotée par le code ; gratuit, sans clé ; citations natives (pages réellement lues par le code).
  'ollama-searxng': {texte: true, recherche_web: true, citations: 'natives', structure: true, mesure_tokens: true, mesure_recherches: true,
    cout_estime: false, cli: false, api: true, headless: true, local: true},
  'relais-manuel': {texte: true, recherche_web: true, citations: 'declarees', structure: true, mesure_tokens: false, mesure_recherches: false,
    cout_estime: false, cli: false, api: false, headless: false},
};

export class ModeIndisponible extends Error {
  constructor(code, message, alternatives = []) { super(message); this.code = code; this.alternatives = alternatives; }
}

// Catégorie de coût d'un fournisseur : local | gratuit | abonnement | api_payant | inconnu. Sert aux listes d'autorisation (jamais de payant implicite).
export function categorieDe(a, capacites = {}) {
  const m = a.facturation?.mode ?? 'inconnu';
  if (m === 'api_payant') return 'api_payant';
  if (m === 'abonnement') return 'abonnement';
  if (m === 'credits_gratuits') return capacites.local || a.local ? 'local' : 'gratuit';
  return 'inconnu';
}
export const CATEGORIES_AUTORISEES_DEFAUT = ['local', 'gratuit', 'abonnement'];

export function buildRegistry(config, adapters) {
  const reg = {};
  for (const [name, a] of Object.entries(config.agents ?? {})) {
    const adapter = adapters?.[name] ?? null;
    const capacites = {...(CAPACITES_DEFAUT[a.adapter] ?? {}), ...(a.capacites ?? {})};
    const simule = adapter?.name === 'fake';
    let raison = null;
    if (!a.enabled) raison = 'désactivé dans la configuration';
    else if (!adapter) raison = 'aucun adaptateur (non implémenté ou absent)';
    else if (!simule && adapter.available?.() === false) raison = adapter.raison ?? (a.adapter === 'perplexity-agent-api' ? `clé absente (${a.cleEnv ?? 'PERPLEXITY_API_KEY'})` : 'CLI introuvable');
    reg[name] = {
      nom: name, fournisseur: a.fournisseur ?? null, famille: a.famille ?? a.fournisseur ?? null, categorie: categorieDe(a, capacites), adapter: a.adapter, modele: a.model ?? null, capacites, simule,
      facturation: a.facturation ?? {mode: 'inconnu'}, limitations: a.limitations ?? [], disponible: raison == null, raison_indisponibilite: raison,
    };
  }
  return reg;
}

export const peut = (p, cap) => Boolean(p?.disponible && p.capacites?.[cap]);

// Sélectionne l'IA de recherche INDÉPENDANTE : famille/fournisseur distincts de ceux déjà engagés, recherche réelle et citations natives.
//  - `priorite` : liste ordonnée de noms d'agents (premier disponible et autorisé gagne) ; à défaut, ordre de la configuration ;
//  - `categories` : catégories de coût autorisées en sélection automatique (défaut : local, gratuit, abonnement). Une IA payante n'est JAMAIS
//    choisie automatiquement sauf si « api_payant » est autorisé explicitement ; elle reste de toute façon soumise au budget FINOPS.
// Aucun repli silencieux : si rien ne convient, une erreur explicite propose des alternatives.
export function choisirRecherche(reg, {exclureFournisseurs = [], preferee = null, priorite = null, categories = CATEGORIES_AUTORISEES_DEFAUT} = {}) {
  const exclus = new Set(exclureFournisseurs.map((f) => String(f).toLowerCase()));
  const independant = (p) => p.fournisseur && ![p.fournisseur, p.famille].filter(Boolean).some((x) => exclus.has(String(x).toLowerCase()));
  const base = Object.values(reg).filter((p) => p.capacites?.recherche_web && p.capacites.citations === 'natives' && independant(p));
  const ordre = priorite?.length ? [...priorite.map((n) => base.find((p) => p.nom === n)).filter(Boolean), ...base.filter((p) => !priorite.includes(p.nom))] : base;
  const candidats = ordre.filter((p) => p.disponible && categories.includes(p.categorie));
  if (preferee) { const p = candidats.find((c) => c.nom === preferee); if (p) return p; }
  if (candidats.length) return candidats[0];
  const detail = base.length ? base.map((p) => `${p.nom} : ${!p.disponible ? p.raison_indisponibilite ?? 'indisponible' : `catégorie « ${p.categorie} » non autorisée en sélection automatique`}`).join(' ; ') : 'aucune IA de recherche indépendante déclarée';
  throw new ModeIndisponible('recherche_independante_absente',
    `Aucune IA de recherche indépendante de GPT et de Claude n'est disponible (${detail}). Le DUEL Normal complet est refusé : `
    + `la troisième IA n'est jamais remplacée par GPT ou Claude.`,
    ['mode simple (GPT + Claude + synthèse, sans recherche indépendante)', 'option explicite --degrade (mode dégradé, étiqueté comme tel, jamais présenté comme un Normal complet)',
      `configurer l'IA de recherche gratuite locale ou une autre`]);
}

export const nomsFournisseurs = (reg, noms) => noms.map((n) => reg[n]?.fournisseur).filter(Boolean);
