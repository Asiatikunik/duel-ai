// DUEL V3, étape 1 : mesures séparées des tokens. Sorties factices des deux CLI, dépouillées
// champ par champ ; aucun appel réseau, aucune CLI lancée.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addUsage, recomputeFromBrut, usageClaude, usageCodex, usageFromFlux, withEstimates} from '../src/usage.mjs';

const claudeJson = {
  total_cost_usd: 0.4,
  usage: {input_tokens: 12, cache_creation_input_tokens: 17661, cache_read_input_tokens: 67344, output_tokens: 9959,
    output_tokens_details: {thinking_tokens: 423}, server_tool_use: {web_search_requests: 3}},
  modelUsage: {'claude-x': {webSearchRequests: 2, costUSD: 0.39}, 'claude-haiku': {webSearchRequests: 1, costUSD: 0.01}},
};
const codexLines = [
  {type: 'thread.started'},
  {type: 'item.completed', item: {type: 'web_search'}},
  {type: 'item.completed', item: {type: 'web_search'}},
  {type: 'item.completed', item: {type: 'agent_message'}},
  {type: 'turn.completed', usage: {input_tokens: 421154, cached_input_tokens: 341760, cache_write_input_tokens: 0,
    output_tokens: 8789, reasoning_output_tokens: 2873}},
].map((e) => JSON.stringify(e)).join('\n');

test('Claude : entrée neuve, cache lu et écrit séparés ; total historique conservé', () => {
  const u = usageClaude(claudeJson, Object.entries(claudeJson.modelUsage));
  assert.deepEqual(u, {entree: 12 + 17661 + 67344, entree_neuve: 12, cache_lu: 67344, cache_ecrit: 17661, sortie: 9959,
    raisonnement: 423, recherches_web: 3, cout_indicatif_usd: 0.4});
});

test('Claude : les tokens du modèle auxiliaire (recherche web) sont comptés, et isolés', () => {
  // Forme réelle des flux du 25/11 : `usage` = modèle principal seul ; modelUsage = tous les modèles.
  const j = {total_cost_usd: 0.5,
    usage: {input_tokens: 12, cache_read_input_tokens: 67344, cache_creation_input_tokens: 17661, output_tokens: 9959,
      output_tokens_details: {thinking_tokens: 423}},
    modelUsage: {
      'claude-principal': {inputTokens: 12, outputTokens: 9959, cacheReadInputTokens: 67344, cacheCreationInputTokens: 17661, webSearchRequests: 0, costUSD: 0.45},
      'claude-auxiliaire': {inputTokens: 91772, outputTokens: 13033, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 3, costUSD: 0.05}}};
  const u = usageClaude(j, Object.entries(j.modelUsage));
  assert.equal(u.entree_neuve, 12 + 91772);
  assert.equal(u.cache_lu, 67344);
  assert.equal(u.cache_ecrit, 17661);
  assert.equal(u.entree, 12 + 91772 + 67344 + 17661);
  assert.equal(u.sortie, 9959 + 13033);
  assert.equal(u.raisonnement, 423);
  assert.equal(u.recherches_web, 3);
  assert.deepEqual(u.auxiliaire, {modeles: ['claude-auxiliaire'], entree: 91772, sortie: 13033});
});

test('Claude : recherches web lues dans server_tool_use quand modelUsage est absent', () => {
  assert.equal(usageClaude({usage: {input_tokens: 1, server_tool_use: {web_search_requests: 5}}}).recherches_web, 5);
  assert.equal(usageClaude({}), null);
});

test('Codex : input_tokens inclut le cache lu (sémantique OpenAI), entrée neuve = différence', () => {
  const u = usageCodex({input_tokens: 421154, cached_input_tokens: 341760, output_tokens: 8789, reasoning_output_tokens: 2873}, 2);
  assert.equal(u.entree, 421154);
  assert.equal(u.cache_lu, 341760);
  assert.equal(u.entree_neuve, 421154 - 341760);
  assert.equal(u.raisonnement, 2873);
  assert.equal(u.recherches_web, 2);
  // Un cache incohérent (supérieur au total) ne produit jamais d'entrée neuve négative.
  assert.equal(usageCodex({input_tokens: 10, cached_input_tokens: 50}).entree_neuve, 0);
});

test('estimations : prompt ≈ caractères ÷ 4, outils = entrée moins prompt, jamais négatif', () => {
  const u = withEstimates({entree: 1000}, 2001);
  assert.equal(u.prompt_estime, 501);
  assert.equal(u.outils_estime, 499);
  assert.equal(withEstimates({entree: 10}, 4000).outils_estime, 0);
  assert.equal(withEstimates(null, 10), null);
});

test('recalcul hors ligne depuis brut/ : flux des deux CLI, agrégation par agent', () => {
  const files = {
    'analyse-1.claude.flux.txt': `--- code 0 ---\n--- stdout ---\n${JSON.stringify(claudeJson)}\n--- stderr ---\n`,
    'analyse-1.claude.prompt.md': 'x'.repeat(400),
    'analyse-1.gpt.flux.txt': `--- code 0 ---\n--- stdout ---\n${codexLines}\n--- stderr ---\nquelque chose`,
    'analyse-1.gpt.prompt.md': 'y'.repeat(800),
    'audit-1.mecanique.json': '[]',
    'cadrage-critique-1.gpt.flux.txt': '--- stdout ---\n\n--- stderr ---\n',
  };
  const m = recomputeFromBrut(Object.keys(files), (f) => files[f], {claude: 'anthropic', gpt: 'openai'});
  assert.equal(m.appels, 2, 'un flux sans usage est ignoré');
  assert.equal(m.par_agent.claude.entree_neuve, 12);
  assert.equal(m.par_agent.claude.prompt_estime, 100);
  assert.equal(m.par_agent.gpt.cache_lu, 341760);
  assert.equal(m.par_agent.gpt.recherches_web, 2);
  assert.equal(m.par_agent.gpt.prompt_estime, 200);
  assert.equal(m.total.entree, m.par_agent.claude.entree + m.par_agent.gpt.entree);
  assert.equal(usageFromFlux(files['analyse-1.gpt.flux.txt'], 'openai').entree, 421154);
});

test('addUsage : somme champ par champ, valeurs absentes comptées zéro', () => {
  const acc = addUsage(addUsage({}, {entree: 5, cache_lu: 2}), {entree: 1, sortie: 3});
  assert.equal(acc.entree, 6);
  assert.equal(acc.cache_lu, 2);
  assert.equal(acc.sortie, 3);
  assert.equal(acc.entree_neuve, 0);
});
