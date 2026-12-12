// DUEL — banc d'essai comparatif (L7). PRÉPARATION : le runner simulé prouve la chaîne (questions → systèmes → résultats → agrégation) sans
// aucun appel réel et ne produit AUCUN score de qualité (la qualité exige un juge indépendant, voir juge.mjs). Un résultat `nature: simulation`
// ne se compare jamais à un résultat réel. Aucune dépense, aucun réseau.
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildAdapters} from '../src/adapters/index.mjs';
import {Ledger} from '../src/finops/ledger.mjs';
import {agregerMesures} from '../src/finops/mesures.mjs';
import {lancerV4, preparerV4} from '../src/modes/index.mjs';
import {SCHEMAS_V4} from '../src/modes/schemas.mjs';
import {Run} from '../src/store.mjs';
import {shuffled} from '../src/anonymisation.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));
export const lire = (f) => JSON.parse(readFileSync(join(DIR, f), 'utf8'));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const LETTRES = 'ABCDEFGH';

// Appels nominaux comparables : GPT multi-tentatives et le réplicat Council sont fixés au MÊME budget que Complexe (7) pour ne pas favoriser DUEL.
export const SYSTEMES = [
  {id: 'gpt_seul', label: 'GPT seul', appels: 1, famille: 'baseline'},
  {id: 'claude_seul', label: 'Claude seul', appels: 1, famille: 'baseline'},
  {id: 'gpt_n', label: 'GPT, 6 tentatives + sélection', appels: 7, famille: 'baseline', note: 'même budget d\'appels que Complexe : vote/auto-cohérence sans diversité de modèles'},
  {id: 'council_replique', label: 'Protocole LLM Council réimplémenté', appels: 7, famille: 'concurrent',
    note: 'réimplémentation indépendante du PROTOCOLE (réponses, classements anonymes non mélangés incluant sa propre réponse, président) avec nos adaptateurs ; sans recherche web ni OpenRouter : comparaison de protocole, pas du produit original'},
  {id: 'duel_simple', label: 'DUEL Simple', appels: 3, famille: 'duel', mode: 'simple'},
  {id: 'duel_verif', label: 'DUEL Verif', appels: 2, famille: 'duel', mode: 'verif'},
  {id: 'duel_normal', label: 'DUEL Normal', appels: 4, famille: 'duel', mode: 'normal'},
  {id: 'duel_complexe', label: 'DUEL Complexe', appels: 7, famille: 'duel', mode: 'complexe'},
];

export function manifeste({questions = lire('questions.json'), grille = lire('grille.json'), systemes = SYSTEMES, graine = 'bench-1', nature = 'simulation'} = {}) {
  return {format: 'duel-bench/1', nature, graine, empreintes: {questions: sha(JSON.stringify(questions)), grille: sha(JSON.stringify(grille)), systemes: sha(JSON.stringify(systemes))},
    questions: questions.questions.length, systemes: systemes.map((s) => s.id), avertissement: nature === 'simulation' ? 'SIMULATION : aucun score de qualité, aucune donnée réelle' : null};
}

// ---------------------------------------------------------------------------------------------------
const SCHEMA_RANG = {type: 'object', additionalProperties: false, required: ['classement', 'justification'], properties: {classement: {type: 'array', items: {type: 'string'}}, justification: {type: 'string'}}};
const texteDe = (o) => (typeof o === 'string' ? o : o?.reponse_retenue ?? o?.reponse ?? o?.conclusion ?? o?.decision ?? JSON.stringify(o ?? ''));
const mesureAppel = (r, t0) => ({ok: r.ok, duree_s: Math.round(((Date.now() - t0) / 1000) * 1000) / 1000, tokens_entree: r.usage?.entree ?? null, tokens_sortie: r.usage?.sortie ?? null, recherches: r.usage?.recherches_web ?? null});

async function appeler(adapters, agent, role, prompt, schema, web = false) {
  const t0 = Date.now();
  const r = await adapters[agent].run({prompt, schema, ws: tmpdir(), role, web, timeoutMs: 600000, minimal: true});
  return {r, m: mesureAppel(r, t0)};
}
const somme = (ms, k) => (ms.some((m) => m[k] == null) ? null : ms.reduce((a, m) => a + m[k], 0));
const total = (ms) => ({appels_modele: ms.length, tokens_entree: somme(ms, 'tokens_entree'), tokens_sortie: somme(ms, 'tokens_sortie'), recherches: somme(ms, 'recherches'),
  duree_cumulee_s: Math.round(ms.reduce((a, m) => a + m.duree_s, 0) * 1000) / 1000});

export async function executerBaseline(sys, question, adapters) {
  const q = question.question;
  const ms = [];
  if (sys.id === 'gpt_seul' || sys.id === 'claude_seul') {
    const {r, m} = await appeler(adapters, sys.id === 'gpt_seul' ? 'gpt' : 'claude', 'v4_reponse', `Question : ${q}`, SCHEMAS_V4.v4_reponse); ms.push(m);
    return {reponse: texteDe(r.output), ...total(ms), ok: r.ok};
  }
  if (sys.id === 'gpt_n') {
    const tent = [];
    for (let i = 0; i < 6; i++) { const {r, m} = await appeler(adapters, 'gpt', 'v4_reponse', `Question : ${q}`, SCHEMAS_V4.v4_reponse); ms.push(m); tent.push(texteDe(r.output)); }
    const sel = await appeler(adapters, 'gpt', 'v4_synthese_simple', `Voici 6 réponses candidates à la question : ${q}\n${tent.map((t, i) => `[${i + 1}] ${t}`).join('\n')}\nChoisis ou fusionne la meilleure réponse.`, SCHEMAS_V4.v4_synthese_simple); ms.push(sel.m);
    return {reponse: texteDe(sel.r.output), ...total(ms), ok: sel.r.ok};
  }
  if (sys.id === 'council_replique') {
    // Étape 1 : réponses indépendantes. Étape 2 : chaque modèle classe TOUTES les réponses (la sienne comprise), étiquettes positionnelles non mélangées.
    // Étape 3 : le président reçoit réponses et classements (pas d'agrégation déterministe, comme le protocole décrit). Aucun code copié.
    const part = ['gpt', 'claude', 'recherche'].filter((a) => adapters[a]);
    const r1 = [];
    for (const a of part) { const x = await appeler(adapters, a, 'v4_reponse', `Question : ${q}`, SCHEMAS_V4.v4_reponse, false); ms.push(x.m); r1.push(texteDe(x.r.output)); }
    const bloc = r1.map((t, i) => `Réponse ${LETTRES[i]} :\n${t}`).join('\n\n');
    const rangs = [];
    for (const a of part) { const x = await appeler(adapters, a, 'v4_council_rang', `Question : ${q}\n${bloc}\nClasse ces réponses de la meilleure à la pire (étiquettes A, B, C…) et justifie brièvement.`, SCHEMA_RANG); ms.push(x.m); rangs.push(x.r.output); }
    const chair = await appeler(adapters, part[0], 'v4_synthese_simple', `Question : ${q}\n${bloc}\nClassements des membres : ${JSON.stringify(rangs)}\nRédige la réponse finale du conseil.`, SCHEMAS_V4.v4_synthese_simple); ms.push(chair.m);
    return {reponse: texteDe(chair.r.output), ...total(ms), ok: chair.r.ok};
  }
  throw new Error(`système inconnu : ${sys.id}`);
}

export async function executerDuel(sys, question, {config, adapters, ledger, runsDir}) {
  const id = `b-${sys.mode}-${question.id.toLowerCase()}-${Math.random().toString(36).slice(2, 6)}`;
  const run = new Run(id, runsDir);
  const t0 = Date.now();
  preparerV4(run, {question: question.question, mode: sys.mode, config, adapters, options: {degrade: true}});
  const res = await lancerV4(run, {adapters, ledger, maintenant: true});
  const mesures = run.has('mesures.json') ? run.readJson('mesures.json').mesures : [];
  const agg = agregerMesures(mesures);
  const out = run.has('resultat.json') ? run.readJson('resultat.json').resultat : {};
  const s = out.synthese ?? out.verdict ?? {};
  return {reponse: texteDe(s.reponse_retenue ?? s.conclusion ?? s.decision ?? s.resume ?? s), ok: res.statut.startsWith('termine'), statut: res.statut, appels_modele: agg.appels,
    tokens_entree: agg.entree_totale.total, tokens_sortie: agg.sortie.total, recherches: agg.recherches_web.total, duree_cumulee_s: agg.duree_s.total, duree_mur_s: (Date.now() - t0) / 1000,
    cout_equivalent_api_usd: agg.cout_equivalent_api_usd.total, cout_marginal_reel_usd: agg.cout_marginal_reel_usd.total};
}

// Runner SIMULÉ : jamais d'appel réel. Résultats JSONL reproductibles (ordre des questions permuté par graine, mêmes questions pour tous les systèmes).
export async function lancerBanc({config, systemes = SYSTEMES, questions = lire('questions.json').questions, graine = 'bench-1', sortie = null, fake = {}} = {}) {
  const dossier = sortie ?? mkdtempSync(join(tmpdir(), 'duel-bench-'));
  mkdirSync(dossier, {recursive: true});
  const ordre = shuffled(questions.map((q) => q.id), graine);
  const parId = Object.fromEntries(questions.map((q) => [q.id, q]));
  const adapters = buildAdapters(config, {simulate: true, fake});
  const ledger = new Ledger(mkdtempSync(join(tmpdir(), 'duel-bench-finops-')));
  const runsDir = join(dossier, 'runs');
  const lignes = [];
  for (const sys of systemes) {
    for (const qid of ordre) {
      const q = parId[qid];
      let r;
      try { r = sys.famille === 'duel' ? await executerDuel(sys, q, {config, adapters, ledger, runsDir}) : await executerBaseline(sys, q, adapters); }
      catch (e) { r = {ok: false, erreur: String(e.message).slice(0, 200)}; }
      lignes.push({systeme: sys.id, question: q.id, categorie: q.categorie, nature: 'simulation', donnees_reelles: false, appels_nominaux: sys.appels, ...r, scores: null, juge: 'non_execute'});
    }
  }
  const man = manifeste({questions: {questions}, systemes, graine});
  writeFileSync(join(dossier, 'manifeste.json'), JSON.stringify(man, null, 2));
  writeFileSync(join(dossier, 'resultats.jsonl'), lignes.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return {dossier, manifeste: man, lignes};
}

// Agrégation par système (qualité = null tant qu'aucun juge n'a noté) ; l'échec est compté à part, jamais noté.
export function agregerBanc(lignes) {
  const par = {};
  for (const l of lignes) (par[l.systeme] ??= []).push(l);
  const moy = (a) => { const v = a.filter((x) => x != null); return v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 1000) / 1000 : null; };
  return Object.fromEntries(Object.entries(par).map(([s, ls]) => [s, {n: ls.length, echecs: ls.filter((l) => !l.ok).length, appels_moyens: moy(ls.map((l) => l.appels_modele)),
    tokens_entree_moyens: moy(ls.map((l) => l.tokens_entree)), tokens_sortie_moyens: moy(ls.map((l) => l.tokens_sortie)), latence_cumulee_moyenne_s: moy(ls.map((l) => l.duree_cumulee_s)),
    qualite_moyenne: moy(ls.map((l) => l.score_pondere)), nature: [...new Set(ls.map((l) => l.nature))].join(',')}]));
}
