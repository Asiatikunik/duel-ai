// Anonymisation des contributions avant évaluation croisée et arbitrage (inspirée de LLM Council, github.com/karpathy/llm-council).
// - étiquettes neutres « Contribution A/B/C », ordre mélangé de façon reproductible (graine) et différent par destinataire ;
// - les noms de fournisseurs, d'agents et de modèles sont masqués dans les textes ; les SOURCES (URL) sont conservées ;
// - la correspondance réelle reste dans les métadonnées (artefacts/anonymisation.json), jamais dans un prompt.
// LIMITES : le style, la structure, les formules et le choix des sources peuvent révéler l'auteur ; le masquage de noms est un
// filtre lexical, pas une garantie. L'anonymisation réduit le biais d'auto-préférence, elle ne l'élimine pas.
import {shuffled} from '../anonymisation.mjs';

const LETTRES = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GENERIQUES = ['ChatGPT', 'GPT', 'OpenAI', 'Codex', 'Claude', 'Anthropic', 'Sonnet', 'Opus', 'Haiku', 'Perplexity', 'Sonar', 'Gemini', 'Mistral', 'Grok',
  'Qwen', 'Alibaba', 'Llama', 'Meta AI', 'Gemma', 'DeepSeek', 'Ollama', 'SearXNG', 'gpt-oss', 'Copilot', 'Bard', 'Antigravity'];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function motifsIdentite(registry, extra = []) {
  const noms = new Set(GENERIQUES);
  for (const p of Object.values(registry ?? {})) for (const v of [p.nom, p.fournisseur, p.modele]) if (v && String(v).length >= 3) noms.add(String(v));
  for (const v of extra) if (v && String(v).length >= 3) noms.add(String(v));
  const liste = [...noms].sort((a, b) => b.length - a.length).map(esc);
  return new RegExp(`(?<![\\w])(?:${liste.join('|')})(?![\\w])`, 'gi');
}

export function masquer(valeur, motif) {
  if (typeof valeur === 'string') return valeur.replace(motif, '[modèle]');
  if (Array.isArray(valeur)) return valeur.map((v) => masquer(v, motif));
  if (valeur && typeof valeur === 'object') return Object.fromEntries(Object.entries(valeur).map(([k, v]) => [k, k === 'url' ? v : masquer(v, motif)]));
  return valeur;
}

// {ordre: [agents dans l'ordre de présentation], label: {agent: 'Contribution A'}, agent: {'Contribution A': agent}}
export function etiquettes(agents, graine) {
  const ordre = shuffled(agents, graine);
  const label = {}, agent = {};
  ordre.forEach((ag, i) => { label[ag] = `Contribution ${LETTRES[i]}`; agent[label[ag]] = ag; });
  return {ordre, label, agent};
}

// Détection de fuite RÉSIDUELLE après masquage (ne devrait jamais rien trouver) et de signatures auto-identifiantes (« en tant que modèle… »).
export const SIGNATURES = /(?:en tant qu['’]?(?:ia|intelligence artificielle|mod[eè]le(?: de langage)?)|as an ai(?: language model)?|je suis un (?:mod[eè]le|assistant)|i am an? (?:ai|language model|assistant)|mon (?:nom|mod[eè]le) est|(?:cr[ée]{1,2}|entra[iî]n[ée]{1,2}) par)/i;
export function fuitesIdentite(valeur, motif) {
  const texte = JSON.stringify(valeur ?? '');
  const sans = texte.replace(/"https?:[^"]*"/g, '""'); // les URL sont conservées volontairement
  const m = [...sans.matchAll(new RegExp(motif.source, motif.flags.includes('g') ? motif.flags : motif.flags + 'g'))].map((x) => x[0]);
  return {noms: [...new Set(m)], signatures: SIGNATURES.test(sans)};
}
