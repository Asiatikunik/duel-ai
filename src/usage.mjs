// DUEL V3, étape 1 : mesures séparées des tokens.
// Les deux CLI ne comptent pas l'entrée de la même façon :
//   - Claude (`claude -p`) : input_tokens = tokens NEUFS ; cache_read_input_tokens et
//     cache_creation_input_tokens sont comptés À CÔTÉ.
//   - Codex (`codex exec`, événement turn.completed) : input_tokens INCLUT cached_input_tokens.
// `entree` reste la somme historique (V2) pour la compatibilité des anciens rapports.
import {tryJson} from './util.mjs';

const n = (v) => (Number.isFinite(v) ? v : 0);

// Claude : `usage` ne couvre QUE le modèle principal. Les recherches et lectures web sont faites par un
// modèle auxiliaire (par exemple Haiku) dont les tokens n'apparaissent que dans `modelUsage` (vérifié sur
// les flux bruts du 25/11 : 91 772 tokens d'entrée auxiliaires absents de `usage` pour une seule analyse).
// Quand `modelUsage` porte des comptes de tokens, l'entrée et la sortie sont donc la somme de TOUS les
// modèles ; `auxiliaire` isole la part des modèles autres que le principal. Le raisonnement n'est connu
// que pour le modèle principal (output_tokens_details) ; il est inclus dans la sortie, comme chez OpenAI.
const TOKENS_MODELE = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens'];

export function usageClaude(j, models = []) {
  const u = j?.usage;
  if (!u) return null;
  const parModele = models.filter(([, m]) => m && TOKENS_MODELE.some((k) => Number.isFinite(m[k])));
  const somme = (k) => parModele.reduce((s, [, m]) => s + n(m[k]), 0);
  const principal = parModele.length ? parModele.reduce((a, b) => (n(b[1].costUSD) > n(a[1].costUSD) ? b : a)) : null;
  const neuve = parModele.length ? somme('inputTokens') : n(u.input_tokens);
  const lu = parModele.length ? somme('cacheReadInputTokens') : n(u.cache_read_input_tokens);
  const ecrit = parModele.length ? somme('cacheCreationInputTokens') : n(u.cache_creation_input_tokens);
  const sortie = parModele.length ? somme('outputTokens') : n(u.output_tokens);
  const aux = parModele.filter((x) => x !== principal);
  return {
    entree: neuve + lu + ecrit, entree_neuve: neuve, cache_lu: lu, cache_ecrit: ecrit,
    sortie, raisonnement: n(u.output_tokens_details?.thinking_tokens),
    recherches_web: models.reduce((s, [, m]) => s + n(m?.webSearchRequests), 0)
      || n(u.server_tool_use?.web_search_requests),
    ...(aux.length ? {auxiliaire: {modeles: aux.map(([nom]) => nom),
      entree: aux.reduce((s, [, m]) => s + n(m.inputTokens) + n(m.cacheReadInputTokens) + n(m.cacheCreationInputTokens), 0),
      sortie: aux.reduce((s, [, m]) => s + n(m.outputTokens), 0)}} : {}),
    cout_indicatif_usd: j.total_cost_usd ?? null,
  };
}

export function usageCodex(u, searches = 0) {
  if (!u) return null;
  const total = n(u.input_tokens);
  const lu = Math.min(n(u.cached_input_tokens), total);
  return {
    entree: total, entree_neuve: total - lu, cache_lu: lu, cache_ecrit: n(u.cache_write_input_tokens),
    sortie: n(u.output_tokens), raisonnement: n(u.reasoning_output_tokens), recherches_web: searches,
  };
}

// Estimations côté orchestrateur : taille du prompt envoyé (≈ 4 caractères par token) et part de
// l'entrée qui vient d'ailleurs (pages lues, résultats d'outils, contexte relu à chaque tour).
export function withEstimates(usage, promptChars) {
  if (!usage) return usage;
  const prompt = Math.ceil(n(promptChars) / 4);
  return {...usage, prompt_estime: prompt, outils_estime: Math.max(0, n(usage.entree) - prompt)};
}

// Recalcul hors ligne à partir d'un fichier brut/<clé>.flux.txt (sortie intégrale de la CLI).
export function usageFromFlux(text, family) {
  const stdout = String(text ?? '').split('\n--- stderr ---')[0].replace(/^[\s\S]*?--- stdout ---\n/, '');
  if (family === 'anthropic') {
    const j = tryJson(stdout.trim()) ?? tryJson(stdout.trim().split('\n').at(-1));
    return usageClaude(j, j?.modelUsage ? Object.entries(j.modelUsage) : []);
  }
  const events = stdout.split(/\r?\n/).map(tryJson).filter(Boolean);
  const turn = events.findLast((e) => e.type === 'turn.completed');
  const searches = events.filter((e) => e.type === 'item.completed' && e.item?.type === 'web_search').length;
  return usageCodex(turn?.usage, searches);
}

export const CHAMPS = ['entree', 'entree_neuve', 'cache_lu', 'cache_ecrit', 'sortie', 'raisonnement', 'recherches_web',
  'prompt_estime', 'outils_estime'];

export function addUsage(acc, u) {
  for (const k of CHAMPS) acc[k] = n(acc[k]) + n(u?.[k]);
  return acc;
}

// Recalcul hors ligne de toutes les mesures d'une exécution à partir de brut/ (lecture seule).
// families : {<agent>: 'anthropic' | 'openai'}. Renvoie {par_agent, total, appels}.
export function recomputeFromBrut(files, read, families) {
  const par_agent = {};
  const total = {};
  let appels = 0;
  for (const f of files.filter((x) => x.endsWith('.flux.txt')).sort()) {
    const key = f.replace(/\.flux\.txt$/, '');
    const agent = key.split('.').at(-1);
    const fam = families[agent];
    if (!fam) continue;
    const prompt = files.includes(`${key}.prompt.md`) ? read(`${key}.prompt.md`).length : 0;
    const u = withEstimates(usageFromFlux(read(f), fam), prompt);
    if (!u) continue;
    appels += 1;
    addUsage((par_agent[agent] ??= {}), u);
    addUsage(total, u);
  }
  return {par_agent, total, appels};
}
