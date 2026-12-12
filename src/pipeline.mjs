// Orchestrateur déterministe : enchaîne les étapes du protocole, appelle les agents, alimente le registre,
// applique les plafonds et rend l'exécution reprenable (chaque étape terminée est inscrite au journal ;
// chaque réponse d'agent est archivée avant d'être exploitée et n'est jamais redemandée).
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {Ingest, fold, viewContribution, viewRegistry, viewRemarques} from './registry.mjs';
import {SCHEMAS, validate} from './schemas.mjs';
import {DEFAULT_SCORING, globalIndex, objectionStates, scoreAll} from './scoring.mjs';
import {verifySources} from './sources.mjs';
import {pageCache} from './cache.mjs';
import {dossierPreuves, viewDossier} from './preuves.mjs';
import {FACTUAL} from './schemas.mjs';
import * as P from './prompts.mjs';
import {renderReport} from './report.mjs';
import {ROOT, nowIso, sha256, truncate} from './util.mjs';
import {withEstimates} from './usage.mjs';
import {etiquettesParticipants, etiquettesReponses, shuffled} from './anonymisation.mjs';
import {agreger, normaliserEvaluation} from './classement.mjs';

export class Pause extends Error {
  constructor(reason, details = {}) { super(reason); this.details = details; }
}

export function scoringConfig(config) {
  const n = config.notation ?? {};
  return {...DEFAULT_SCORING, ...n, base: {...DEFAULT_SCORING.base, ...n.base}, plafonds: {...DEFAULT_SCORING.plafonds, ...n.plafonds},
    penalites: {...DEFAULT_SCORING.penalites, ...n.penalites}, global: {...DEFAULT_SCORING.global, ...n.global}};
}

// Identifiants d'étapes uniques : confrontation-1, verification-3…
// V3, étape 7 : avec config.v3.contreRecherche.enabled, une étape « contre_recherche » (suivie de sa vérification)
// est insérée après la première confrontation et sa vérification, dans les modes listés (standard et deep par défaut).
export function protocolSteps(mode, config) {
  const m = config.modes[mode];
  if (!m) throw new Error(`mode inconnu : ${mode}`);
  const etapes = [...m.etapes];
  const cr = config.v3?.contreRecherche;
  if (cr?.enabled && (cr.modes ?? ['standard', 'deep']).includes(mode) && !etapes.includes('contre_recherche')) {
    const i = etapes.indexOf('confrontation');
    if (i >= 0) etapes.splice(etapes[i + 1] === 'verification' ? i + 2 : i + 1, 0, 'contre_recherche', 'verification');
  }
  const count = {};
  return etapes.map((name) => ({name, id: `${name}-${(count[name] = (count[name] ?? 0) + 1)}`, n: count[name]}));
}

// Validation du cadrage (DUEL-003) : brief, cadrage ET configuration complète sont figés et empreintés.
// L'exécution et le rapport n'utilisent ensuite que config-figee.json, jamais le config.json courant.
export function approveRun(run, {config, cadrage, agents}) {
  const brief = P.renderBrief(run.read('prompt-initial.md'), cadrage);
  run.write('brief.md', brief);
  const frozen = JSON.stringify(config, null, 2) + '\n';
  run.write('config-figee.json', frozen);
  const approval = {mode: cadrage.mode, agents, roles: config.roles, sha256_brief: sha256(brief), sha256_cadrage: sha256(run.read('cadrage.json')),
    sha256_config: sha256(frozen), version_config: config.version ?? null,
    protocole: protocolSteps(cadrage.mode, config).map((s) => s.id), maxAppels: plafondAppels(config, cadrage.mode),
    maxTentatives: maxTentatives(config, cadrage.mode), valide: nowIso(),
    agents_detail: Object.fromEntries(agents.map((a) => [a, {label: config.agents[a].label, model: config.agents[a].model ?? '(défaut de la CLI)', cout: config.agents[a].cout}]))};
  run.writeJson('approbation.json', approval);
  return approval;
}

// Appels ajoutés par la V3 (contre-recherche : un par participant), au-delà des plafonds du mode.
const appelsV3 = (config, mode) => protocolSteps(mode, config).filter((s) => s.name === 'contre_recherche').length
  * [config.roles.contre_recherche ?? config.roles.analyse].flat().length;
export const plafondAppels = (config, mode) => config.modes[mode].maxAppels + appelsV3(config, mode);
export const maxTentatives = (config, mode) => (config.modes[mode].maxTentatives ?? config.modes[mode].maxAppels + config.limites.maxEchecsParExecution)
  + appelsV3(config, mode);

export function loadApproval(run) {
  if (!run.has('approbation.json')) throw new Error('cadrage non validé : lancer « approve » après accord de l\'utilisateur');
  const a = run.readJson('approbation.json');
  if (sha256(run.read('brief.md')) !== a.sha256_brief) throw new Error('brief.md a changé depuis sa validation : refaire valider le cadrage');
  if (a.sha256_cadrage && (!run.has('cadrage.json') || sha256(run.read('cadrage.json')) !== a.sha256_cadrage)) {
    throw new Error('cadrage.json a changé depuis sa validation : exécution refusée');
  }
  if (a.sha256_config && (!run.has('config-figee.json') || sha256(run.read('config-figee.json')) !== a.sha256_config)) {
    throw new Error('config-figee.json absente ou modifiée depuis la validation : exécution refusée');
  }
  return a;
}

// Configuration figée de l'exécution. Une approbation antérieure au gel (sans sha256_config) n'a pas d'instantané :
// `fallback` est alors renvoyé avec fige=false (rapport seulement ; l'exécution le refuse).
export function frozenConfig(run, approval, fallback = null) {
  if (approval.sha256_config) {
    const cfg = JSON.parse(run.read('config-figee.json'));
    if (approval.protocole && JSON.stringify(protocolSteps(approval.mode, cfg).map((s) => s.id)) !== JSON.stringify(approval.protocole)) {
      throw new Error('protocole de la configuration figée différent du protocole validé');
    }
    return {config: cfg, fige: true};
  }
  return {config: fallback, fige: false};
}

// Environnement d'exécution (DUEL-018) : versions et empreintes, sans aucun appel à un modèle.
export async function environment(adapters) {
  const files = [join(ROOT, 'duel.mjs'), ...listMjs(join(ROOT, 'src'))].sort();
  const moteur = sha256(files.map((f) => `${relative(ROOT, f).replace(/\\/g, '/')}\n${readFileSync(f, 'utf8')}`).join('\n'));
  let git = null;
  try {
    const head = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
    const dirty = execFileSync('git', ['-C', ROOT, 'status', '--porcelain', '--untracked-files=no'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
    git = {commit: head, modifie: Boolean(dirty)};
  } catch { /* Git absent : l'empreinte du moteur suffit */ }
  const cli = {};
  for (const [name, a] of Object.entries(adapters)) cli[name] = a?.version ? await a.version().catch(() => null) : a?.name ?? null;
  return {node: process.version, plateforme: `${process.platform}-${process.arch}`, sha256_moteur: moteur, git, cli};
}
function listMjs(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap((d) => (d.isDirectory() ? listMjs(join(dir, d.name)) : d.name.endsWith('.mjs') ? [join(dir, d.name)] : []));
}

// Nature de l'exécution (DUEL-012) : tous les adaptateurs simulés, ou aucun.
export function natureOf(adapters) {
  const kinds = new Set(Object.values(adapters).filter(Boolean).map((a) => (a.name === 'fake' ? 'simulation' : 'reel')));
  if (kinds.size > 1) throw new Error('adaptateurs simulés et réels mélangés : refusé');
  return [...kinds][0] ?? 'reel';
}

// Bornes des sorties d'agents (DUEL-019) : listes et textes trop longs sont tronqués et signalés, jamais
// ignorés en silence. Appliquées après la validation du schéma.
export function boundOutput(value, lim = {}, path = '$', ecarts = []) {
  const maxItems = lim.maxElementsParListe ?? 40;
  const maxSources = lim.maxSourcesParElement ?? 8;
  const maxChars = lim.maxCaracteresParTexte ?? 6000;
  const longFields = lim.champsLongs ?? ['analyse', 'dossier'];
  const maxLong = lim.maxCaracteresTexteLong ?? 60000;
  const key = path.split('.').pop().replace(/\[\d+\]$/, '');
  if (Array.isArray(value)) {
    const cap = key === 'sources' ? maxSources : maxItems;
    if (value.length > cap) ecarts.push(`${path} : ${value.length - cap} élément(s) au-delà de ${cap} ignoré(s)`);
    return value.slice(0, cap).map((v, i) => boundOutput(v, lim, `${path}[${i}]`, ecarts));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, boundOutput(v, lim, `${path}.${k}`, ecarts)]));
  }
  if (typeof value === 'string') {
    const cap = longFields.includes(key) ? maxLong : maxChars;
    if (value.length > cap) { ecarts.push(`${path} : texte tronqué à ${cap} caractères`); return value.slice(0, cap); }
  }
  return value;
}

export const idsIn = (t) => [...new Set([...String(t ?? '').matchAll(/\bC-\d{3}\b/g)].map((m) => m[0]))];

// Contrôles mécaniques de la synthèse : identifiants existants, désaccords porteurs mentionnés, affirmations
// contredites ou à prémisse invalide non présentées comme certaines dans la réponse courte, apports de la Red Team
// traités (lot C). Les contrôles sont relancés après la révision.
export function mechanicalChecks(reg, synth, {scores = null, ostates = null} = {}) {
  const flags = [];
  const text = `${synth.reponse_courte}\n${synth.dossier}`;
  const cited = new Set([...text.matchAll(/\bC-\d{3}\b/g)].map((m) => m[0]).concat(synth.ids_cites ?? []));
  for (const id of cited) {
    if (!reg.contributions[id]) flags.push({gravite: 'majeure', description: `identifiant cité inexistant dans le registre : ${id}`});
    else if (reg.contributions[id].statut === 'retiree' && !new RegExp(`${id}[^\\n]{0,120}retir`, 'i').test(text)) {
      flags.push({gravite: 'mineure', description: `${id} est retirée : vérifier qu'elle n'est pas présentée comme valide`});
    }
  }
  for (const o of Object.values(reg.objections)) {
    const c = reg.contributions[o.cible];
    if (!c?.porteuse || c.statut === 'retiree' || o.force === 'doute' || !['ouverte', 'rejetee'].includes(o.statut)) continue;
    if (ostates && ['resolue', 'version_anterieure', 'refutee'].includes(ostates[o.id]?.etat)) continue;
    if (!synth.dossier.includes(o.cible)) {
      flags.push({gravite: 'majeure', description: `désaccord porteur absent du dossier : ${o.cible} (objection ${o.id}, ${o.force}, ${o.statut})`});
    }
  }
  if (scores) {
    const short = synth.reponse_courte;
    for (const id of new Set([...short.matchAll(/\bC-\d{3}\b/g)].map((m) => m[0]))) {
      const d = scores[id]?.diagnostic;
      if (!['contredite', 'premisse_invalide'].includes(d)) continue;
      const near = new RegExp(`${id}[^\\n]{0,160}(contred|réfut|refut|contest|erron|faux|fausse|invalid|incertain|non établi)|(contred|réfut|refut|contest|erron|faux|fausse|invalid|incertain|non établi)[^\\n]{0,160}${id}`, 'i');
      if (!near.test(short)) flags.push({gravite: 'majeure', description: `${id} (${d === 'contredite' ? 'objection démontrée' : 'prémisse invalide'}) citée dans la réponse courte sans réserve explicite`});
    }
  }
  // Red Team (DUEL-010) : alternatives (hypothèses identifiées) et remarques R-xxx doivent être traitées dans le dossier.
  const rt = [...Object.values(reg.contributions).filter((c) => c.etape?.startsWith('redteam') && c.type === 'hypothese').map((c) => c.id),
    ...Object.keys(reg.remarques ?? {})].filter((id) => !synth.dossier.includes(id));
  if (rt.length) flags.push({gravite: 'mineure', description: `apports de la Red Team non traités dans le dossier : ${rt.join(', ')}`});
  return flags;
}

// `config` n'est pas utilisé : seule la configuration figée à la validation fait foi (DUEL-003).
export async function execute(run, {adapters, fetchImpl, log = () => {}, forcer = false, maintenant = false}) {
  const approval = loadApproval(run);
  const {config, fige} = frozenConfig(run, approval);
  if (!fige) throw new Error('approbation antérieure au gel de la configuration : refaire « approve » (aucune exécution sans config figée)');
  const nature = natureOf(adapters);
  const lock = run.lock({nature});
  try {
    return await executeLocked(run, {config, approval, adapters, nature, lock, fetchImpl, log, forcer, maintenant});
  } finally {
    run.unlock();
  }
}

async function executeLocked(run, {config, approval, adapters, nature, lock, fetchImpl, log, forcer, maintenant}) {
  const st = run.state();
  if (st.statut === 'arret-securite' && !forcer) {
    throw new Error(`exécution arrêtée pour raison de sécurité (${st.raison}) : examiner brut/ puis relancer avec --forcer-reprise`);
  }
  if (st.statut === 'pause' && st.retryAt && new Date(st.retryAt) > new Date() && !maintenant) {
    throw new Error(`quota épuisé pour ${st.agent} : reprise possible après ${st.retryAt} (ou --maintenant)`);
  }
  const brief = run.read('brief.md');
  const mode = approval.mode;
  const modeCfg = config.modes[mode];
  const scfg = scoringConfig(config);
  const steps = protocolSteps(mode, config);
  const roles = config.roles;
  const failuresThisRun = [];
  const debut = run.events().find((e) => e.type === 'execution.debut');
  // Une exécution est entièrement simulée ou entièrement réelle (DUEL-012) : jamais de reprise dans l'autre nature.
  if (debut && (debut.nature ?? 'reel') !== nature) {
    throw new Error(`exécution commencée en ${debut.nature ?? 'reel'} : reprise en ${nature} refusée (simuler dans un autre dossier)`);
  }
  const env = await environment(adapters);
  run.setState({statut: 'en-cours', depuis: nowIso(), raison: null, retryAt: null, agent: null, nature});
  if (lock?.repris) run.append({type: 'verrou.repris', ancien: lock.repris});
  if (!debut) {
    run.append({type: 'execution.debut', mode, nature, protocole: steps.map((s) => s.id), agents: approval.agents, environnement: env,
      sha256_config: approval.sha256_config});
  } else {
    const first = debut.environnement?.sha256_moteur;
    run.append({type: 'execution.reprise', nature, environnement: env, ...(first && first !== env.sha256_moteur ? {moteur_modifie: true} : {})});
  }

  const reg = () => fold(run.events());
  // Appels du protocole seulement (la critique du cadrage, manuelle, n'entre pas dans les plafonds : X4).
  // Plafond 1 : appels réussis (maxAppels). Plafond 2 : tentatives (succès + échecs), quotas exclus (maxTentatives).
  // Les pauses de quota ne comptent ni comme échec ni comme tentative : aucun appel n'a été servi (DUEL-011).
  let inFlight = 0;
  const protoCalls = () => run.calls().filter((e) => e.etape !== 'cadrage');
  const okCalls = () => protoCalls().filter((e) => e.ok).length + inFlight;
  // Une attente de relais manuel (Perplexity, intégration A) n'est ni un échec ni une tentative : rien n'a été servi.
  const attempts = () => protoCalls().filter((e) => !['quota', 'relais'].includes(e.errorKind)).length + inFlight;
  const plafond = plafondAppels(config, mode);
  const tentativesMax = maxTentatives(config, mode);
  // V3 : anonymisation des contributions (config.v3.anonymisation) et évaluation structurée des réponses (config.v3.classement).
  // Les deux sont désactivées par défaut : sans elles, aucun prompt, schéma ni événement de décision ne change.
  const anonOn = Boolean(config.v3?.anonymisation?.enabled);
  const classOn = Boolean(config.v3?.classement?.enabled); // classement agrégé (implique l'évaluation)
  const evalOn = classOn || Boolean(config.v3?.evaluation?.enabled); // évaluation structurée seule, sans rang agrégé
  const evalMaxChars = config.v3?.evaluation?.maxCharsParReponse ?? config.v3?.classement?.maxCharsParReponse ?? 8000;
  const ecartContradiction = config.v3?.evaluation?.ecartContradiction ?? config.v3?.classement?.ecartContradiction;
  const evalStep = (step) => evalOn && step === 'confrontation-1';
  const schemaOf = (role, step) => SCHEMAS[role === 'revision' ? 'synthese' : role === 'confrontation' && evalStep(step) ? 'confrontation_eval' : role];
  const settings = (role) => config.reglagesParRole?.[role] ?? {};

  async function call({step, agent, role, buildPrompt}) {
    const key = `${step}.${agent}`;
    const resFile = `brut/${key}.json`;
    if (run.has(resFile)) {
      const prev = run.readJson(resFile);
      if (prev.ok && (prev.nature ?? 'reel') === nature) return prev;
    }
    if (okCalls() >= plafond) throw new Pause('plafond', {message: `plafond de ${plafond} appels atteint (mode ${mode})`});
    if (attempts() >= tentativesMax) throw new Pause('plafond', {message: `plafond de ${tentativesMax} tentatives atteint (mode ${mode}, échecs compris)`});
    const failures = protoCalls().filter((e) => !e.ok && !['quota', 'relais'].includes(e.errorKind)).length;
    if (failures >= config.limites.maxEchecsParExecution && !forcer) {
      throw new Pause('echecs', {message: `${failures} appels en échec sur cette exécution : arrêt (relancer avec --forcer-reprise après examen)`});
    }
    const a = config.agents[agent];
    if (!a?.enabled) throw new Error(`agent ${agent} désactivé ou inconnu`);
    const adapter = adapters[agent];
    if (!adapter) throw new Error(`aucun adaptateur pour ${agent} (${a.adapter})`);
    // Le prompt est figé à la première tentative : une reprise envoie exactement le même texte.
    const promptFile = `brut/${key}.prompt.md`;
    const prompt = run.has(promptFile) ? run.read(promptFile) : buildPrompt();
    // Prompt trop long : pause explicite avant tout envoi, rien n'est figé (X5).
    if (prompt.length > config.limites.maxPromptChars) {
      throw new Pause('prompt-trop-long', {agent, message: `prompt trop long pour ${key} (${prompt.length} caractères, limite ${config.limites.maxPromptChars}) : aucun envoi`});
    }
    if (!run.has(promptFile)) run.write(promptFile, prompt);
    const ws = run.path('ws', `${key}-${Date.now()}`);
    mkdirSync(ws, {recursive: true});
    const s = settings(role);
    log(`  → ${agent} (${role})…`);
    const startedAt = nowIso();
    inFlight += 1;
    const r = await adapter.run({prompt, schema: schemaOf(role, step), ws, role, web: Boolean(s.web),
      timeoutMs: (s.timeoutSec ?? 900) * 1000, model: a.model ?? undefined, effort: s.effort ?? a.effort,
      relais: {dir: run.path('relais'), cle: key}}).finally(() => { inFlight -= 1; });
    let {ok, errorKind, error} = r;
    let output = r.output;
    const usage = withEstimates(r.usage, prompt.length);
    const ecarts = [];
    if (ok) {
      const errs = validate(schemaOf(role, step), r.output);
      if (errs.length) { ok = false; errorKind = 'invalide'; error = `sortie non conforme : ${errs.slice(0, 5).join(' ; ')}`; }
      else output = boundOutput(r.output, config.limites.sortie, '$', ecarts);
    }
    // Dossier de travail en lecture seule : un fichier créé signifie que l'isolation a cédé → arrêt de sécurité.
    const wsLeft = readdirSync(ws).length;
    if (wsLeft) { ok = false; errorKind = 'securite'; error = `${wsLeft} fichier(s) créé(s) dans le dossier de travail : isolation non respectée`; }
    const anomalies = [...(r.anomalies ?? []), ...(wsLeft ? [`${wsLeft} fichier(s) créé(s) dans le dossier de travail`] : []), ...ecarts];
    const rec = {etape: step, agent, role, nature, modele: r.modele, modeles_auxiliaires: r.modeles_auxiliaires ?? [], ok, errorKind, error,
      startedAt, durationSec: r.durationSec, usage, anomalies, retryAt: r.retryAt ?? null, output: ok ? output : null};
    run.write(`brut/${key}.flux.txt`, `--- code ${r.raw?.code} ---\n--- stdout ---\n${r.raw?.stdout ?? ''}\n--- stderr ---\n${r.raw?.stderr ?? ''}`);
    run.writeJson(resFile, rec);
    run.append({type: 'appel', etape: step, agent, role, nature, modele: r.modele, ok, errorKind, durationSec: r.durationSec, startedAt,
      usage, anomalies, retryAt: r.retryAt ?? null});
    log(`    ${agent} : ${ok ? 'ok' : errorKind} en ${Math.round(r.durationSec)} s${anomalies.length ? ` ⚠ ${anomalies.join(', ')}` : ''}`);
    if (!ok) {
      failuresThisRun.push(rec);
      if (errorKind === 'securite') throw new Pause('arret-securite', {agent, message: error});
      if (errorKind === 'quota') throw new Pause('quota', {agent, retryAt: r.retryAt, message: error});
      if (errorKind === 'relais') throw new Pause('attente_relais', {agent, message: error});
    }
    return rec;
  }

  // Appels en parallèle (agents indépendants), puis intégration dans l'ordre fixe des agents.
  async function parallel(step, agents, role, buildPrompt, ingest) {
    const pending = agents.filter((ag) => !run.stepDone(`${step}:${ag}`));
    const results = await Promise.allSettled(pending.map((ag) => call({step, agent: ag, role, buildPrompt: () => buildPrompt(ag)})));
    let pause = null;
    let failed = false;
    pending.forEach((ag, i) => {
      const res = results[i];
      if (res.status === 'rejected') { if (res.reason instanceof Pause) pause ??= res.reason; else throw res.reason; return; }
      if (!res.value.ok) { failed = true; return; }
      const ing = new Ingest(reg(), {etape: step, agent: ag, modele: res.value.modele});
      ingest(ing, res.value.output, ag);
      run.append([...ing.events, {type: 'etape.fin', etape: `${step}:${ag}`}]);
    });
    if (pause) throw pause;
    if (failed) throw new Pause('echec', {message: `au moins un appel de l'étape ${step} a échoué (voir brut/) : relancer « resume »`});
  }

  const done = (id, extra = {}) => run.append({type: 'etape.fin', etape: id, ...extra});
  const enabled = (list) => [list].flat().filter((ag) => config.agents[ag]?.enabled && approval.agents.includes(ag));
  const scoresNow = () => scoreAll(reg(), scfg);
  const findStep = (name) => steps.filter((s) => s.name === name);
  // V3, étape 4 : dossier de preuves partagé ; le registre envoyé n'y renvoie que par identifiant.
  const dossierOn = Boolean(config.v3?.dossierPreuves?.enabled);
  const dossierView = (opts, label) => (dossierOn ? viewDossier(dossierPreuves(reg(), opts), label) : null);
  // Correspondances neutres d'un évaluateur (graine : exécution | étape | évaluateur), conservées dans
  // brut/<étape>.<agent>.anonymisation.json et dans l'événement « evaluation » : jamais envoyées aux agents.
  const anonFor = (stepId, ag) => {
    const seed = `${run.id}|${stepId}|${ag}`;
    const auteurs = enabled(roles.analyse);
    return {seed, participants: etiquettesParticipants([...new Set([...auteurs, ...enabled(roles.confrontation)])], ag, seed), reponses: etiquettesReponses(auteurs, seed)};
  };
  const recordEvaluation = (ing, stepId, ag, ev) => {
    const m = run.readJson(`brut/${stepId}.${ag}.anonymisation.json`);
    ing.emit({type: 'evaluation', evaluateur: ag, mapping: m.reponses, classement: ev?.classement ?? [], notes: ev?.notes ?? [], commentaire: ev?.commentaire ?? ''});
  };
  const writeClassement = () => {
    const evs = run.events().filter((e) => e.type === 'evaluation').map((e) => normaliserEvaluation(e, {ecart: ecartContradiction}));
    // Évaluations par critère et commentaires : toujours écrites ; le rang agrégé seulement si config.v3.classement.enabled.
    run.writeJson('evaluations.json', {avertissement: 'Évaluations de modèles sur des réponses anonymisées : un avis, pas une preuve.', evaluations: evs});
    if (classOn) run.writeJson('classement.json', agreger(evs, {reponses: enabled(roles.analyse), attendus: enabled(roles.confrontation)}));
  };

  const handlers = {
    async analyse(s) {
      await parallel(s.id, enabled(roles.analyse), 'analyse', () => P.analysePrompt(brief, {mode, web: settings('analyse').web}),
        (ing, out) => ing.addContributions(out.contributions));
      done(s.id);
    },
    async verification(s) {
      if (!config.sources?.verifier) return done(s.id, {saute: 'vérification des sources désactivée'});
      // V3, étape 3 : cache par URL, pour les lectures réseau réelles seulement (jamais avec un fetchImpl de test).
      const c = config.v3?.cache;
      const cache = c?.enabled && !fetchImpl ? pageCache({dir: join(ROOT, c.dossier ?? 'cache'), ttlDays: c.ttlJours ?? 7}) : null;
      const {events, skipped} = await verifySources(reg(), {max: config.limites.maxSourcesVerifieesParEtape, cache,
        concurrency: config.sources.concurrence, timeoutMs: (config.sources.timeoutSec ?? 15) * 1000, fetchImpl,
        maxBytes: config.sources.maxOctets, maxRedirects: config.sources.maxRedirections, ports: config.sources.portsAutorises});
      run.append([...events, {type: 'etape.fin', etape: s.id, sources_verifiees: events.filter((e) => e.type === 'verification.source').length, reportees: skipped}]);
      if (dossierOn) run.writeJson('preuves.json', dossierPreuves(reg()));
      log(`  sources vérifiées : ${events.filter((e) => e.type === 'verification.source').length}${skipped ? ` (${skipped} reportées)` : ''}${cache ? ` · cache : ${cache.stats.hits} lue(s), ${cache.stats.writes} écrite(s)` : ''}`);
    },
    async confrontation(s) {
      if (s.n > 1) {
        // Critère d'arrêt adaptatif : le cycle précédent n'a produit aucune objection substantielle sur une porteuse.
        const r = reg();
        const prev = `confrontation-${s.n - 1}`;
        const substantial = Object.values(r.objections).filter((o) => o.etape === prev && o.force !== 'doute' && r.contributions[o.cible]?.porteuse);
        if (!substantial.length) return done(s.id, {saute: `aucune objection substantielle sur une porteuse en ${prev}`});
      }
      const ciblee = Boolean(modeCfg.confrontationCiblee);
      await parallel(s.id, enabled(roles.confrontation), 'confrontation', (ag) => {
        const r = reg();
        const sc = scoreAll(r, scfg);
        const an = anonOn || evalOn ? anonFor(s.id, ag) : null;
        const label = anonOn ? (a) => an.participants[a] ?? a : undefined;
        if (an) {
          run.writeJson(`brut/${s.id}.${ag}.anonymisation.json`, {seed: an.seed, anonymisation_contributions: anonOn, participants: an.participants,
            reponses: an.reponses.agent, ordre_reponses: an.reponses.ordre,
            note: "Pseudo-aléa reproductible dérivé de la graine ; correspondances conservées pour l'analyse, jamais envoyées aux agents."});
        }
        const view = viewRegistry(r, {scores: sc, compact: dossierOn, filter: (c) => c.statut !== 'retiree' && (!ciblee || c.porteuse || c.agent === ag),
          agentLabel: label, order: anonOn ? (l) => shuffled(l, `${an.seed}|contributions`) : undefined});
        const doublonsView = r.doublons.filter((g) => !g.confirme && g.agent !== ag)
          .map((g) => `[${g.id}] ${g.ids.join(' = ')} (proposé par ${label ? label(g.agent) : g.agent}) : ${g.justification}`).join('\n');
        const analyseDe = (x) => { const f = `brut/analyse-1.${x}.json`; return run.has(f) ? run.readJson(f).output?.analyse ?? '(absente)' : '(absente)'; };
        const evaluationView = evalStep(s.id)
          ? P.evaluationBlock(an.reponses.ordre.map((x) => ({label: an.reponses.label[x], texte: truncate(analyseDe(x), evalMaxChars)}))) : null;
        return P.confrontationPrompt(brief, {registryView: view, agent: ag, ciblee, doublonsView, dossierView: dossierView(undefined, label), evaluationView});
      }, (ing, out, ag) => {
        if (evalStep(s.id)) recordEvaluation(ing, s.id, ag, out.evaluation);
        ing.addObjections(out.objections);
        ing.addConfirmations(out.confirmations);
        ing.addContributions(out.nouvelles_contributions);
        ing.addDoublons(out.doublons);
        ing.addControles(out.controle_preuves);
      });
      done(s.id);
    },
    async contre_recherche(s) {
      // V3, étape 7 : chacun vérifie lui-même les porteuses factuelles de l'autre qui n'ont aucune citation retrouvée
      // ou qui sont visées par une objection ouverte. Il ne reçoit que leur texte (URL retirées) : ni sources, ni dossier.
      const agents = enabled(roles.contre_recherche ?? roles.analyse);
      const budget = config.v3?.contreRecherche?.budgetRecherches ?? 2;
      const cibles = (ag) => {
        const r = reg();
        return Object.values(r.contributions).filter((c) => c.agent !== ag && c.porteuse && c.statut !== 'retiree' && FACTUAL.includes(c.type)
          && (!c.preuves.some((pid) => r.preuves[pid].verification?.extrait === 'trouve' && r.preuves[pid].version === c.versions.length)
            || c.objections.some((oid) => r.objections[oid].statut === 'ouverte' && r.objections[oid].force !== 'doute')));
      };
      const idle = agents.filter((ag) => !cibles(ag).length && !run.stepDone(`${s.id}:${ag}`));
      if (idle.length) run.append(idle.map((ag) => ({type: 'etape.fin', etape: `${s.id}:${ag}`, saute: 'aucune affirmation à contre-vérifier'})));
      await parallel(s.id, agents.filter((ag) => !idle.includes(ag)), 'contre_recherche', (ag) => {
        const r = reg();
        const ciblesView = cibles(ag).map((c) => {
          const retrouvees = c.preuves.filter((pid) => r.preuves[pid].verification?.extrait === 'trouve').length;
          const ouvertes = c.objections.filter((oid) => r.objections[oid].statut === 'ouverte').length;
          return `[${c.id}] (${c.type}, PORTEUSE, par ${c.agent}) ${c.texte.replace(/https?:\/\/\S+/g, '[lien retiré]')}\n`
            + `   preuves de l'auteur : ${c.preuves.length} citée(s), ${retrouvees} retrouvée(s) par le code ; objections ouvertes : ${ouvertes}`;
        }).join('\n\n');
        return P.contreRecherchePrompt(brief, {agent: ag, ciblesView, budget});
      }, (ing, out) => {
        ing.addObjections(out.objections);
        ing.addConfirmations(out.confirmations);
      });
      done(s.id);
    },
    async reconstruction(s) {
      const r0 = reg();
      const targets = (ag) => Object.values(r0.objections).filter((o) => o.statut === 'ouverte' && o.force !== 'doute'
        && r0.contributions[o.cible]?.agent === ag && r0.contributions[o.cible]?.statut !== 'retiree');
      const agents = enabled(roles.reconstruction);
      const idle = agents.filter((ag) => !targets(ag).length && !run.stepDone(`${s.id}:${ag}`));
      if (idle.length) run.append(idle.map((ag) => ({type: 'etape.fin', etape: `${s.id}:${ag}`, saute: 'aucune objection à traiter'})));
      await parallel(s.id, agents.filter((ag) => !idle.includes(ag)), 'reconstruction', (ag) => {
        const r = reg();
        const objs = targets(ag);
        const objectionsView = objs.map((o) => `objection ${o.id} (${o.force}, ${o.categorie}, par ${o.agent}) visant ${o.cible} : ${o.argument}`
          + `${o.preuves.length ? `\n   sources : ${o.preuves.map((pid) => `${r.sources[r.preuves[pid].source].url} « ${r.preuves[pid].extrait} » (vérification du code : `
            + `${r.sources[r.preuves[pid].source].verification?.statut ?? 'non faite'} / extrait ${r.preuves[pid].verification?.extrait ?? 'non vérifié'})`).join(' ; ')}` : ''}`
          + `\n   contribution visée : ${viewContribution(r, r.contributions[o.cible], {withObjections: false})}`).join('\n\n');
        return P.reconstructionPrompt(brief, {agent: ag, objectionsView, registryView: viewRegistry(r, {filter: (c) => c.statut !== 'retiree', withObjections: false})});
      }, (ing, out) => {
        ing.addResponses(out.reponses);
        ing.addContributions(out.nouvelles_contributions);
      });
      done(s.id);
    },
    async redteam(s) {
      const agent = enabled(roles.redteam)[0];
      if (!agent) return done(s.id, {saute: 'aucun agent Red Team disponible'});
      await parallel(s.id, [agent], 'redteam', () => {
        const r = reg();
        const sc = scoreAll(r, scfg);
        const active = Object.values(r.contributions).filter((c) => c.statut !== 'retiree');
        const porteuses = active.filter((c) => c.porteuse);
        const list = porteuses.length ? porteuses : active;
        // La Red Team n'a pas vu le débat : son dossier ne contient que les preuves de ces affirmations, pas les contre-preuves.
        return P.redteamPrompt(brief, {porteusesView: list.map((c) => viewContribution(r, c, {scores: sc, withObjections: false, compact: dossierOn})).join('\n\n'),
          dossierView: dossierView({seulement: (p) => p.role === 'soutien' && list.some((c) => c.id === p.contribution)})});
      }, (ing, out) => {
        ing.addObjections(out.attaques, {allowOwn: true});
        ing.addRedteamFindings(out);
        ing.addControles(out.controle_preuves);
      });
      done(s.id);
    },
    async notation(s) {
      const r = reg();
      const scores = scoreAll(r, scfg);
      run.writeJson('registre.json', {genere: nowIso(), avertissement: 'vue calculée à partir de evenements.jsonl ; ne pas éditer', registre: r, scores,
        global: globalIndex(r, scores, scfg)});
      if (evalOn) writeClassement();
      done(s.id);
    },
    async synthese(s) {
      const agent = enabled(roles.synthese)[0];
      await parallel(s.id, [agent], 'synthese', () => buildSynthesePrompt(), () => {});
      done(s.id);
    },
    async audit(s) {
      const agent = enabled(roles.audit)[0];
      const synth = lastSynthesis();
      const flags = mechanicalChecks(reg(), synth.output, checkCtx());
      run.writeJson(`brut/${s.id}.mecanique.json`, flags);
      await parallel(s.id, [agent], 'audit', () => P.auditPrompt(brief, {synthese: synth.output, flags,
        registryView: `${viewRegistry(reg(), {scores: scoresNow(), ostates: objectionStates(reg(), scfg)})}\n\n=== REMARQUES DE LA RED TEAM ===\n${viewRemarques(reg())}`}), () => {});
      done(s.id);
    },
    async revision(s) {
      const auditStep = findStep('audit').at(-1);
      const audit = auditStep && run.has(`brut/${auditStep.id}.${enabled(roles.audit)[0]}.json`)
        ? run.readJson(`brut/${auditStep.id}.${enabled(roles.audit)[0]}.json`).output : null;
      const flags = auditStep && run.has(`brut/${auditStep.id}.mecanique.json`) ? run.readJson(`brut/${auditStep.id}.mecanique.json`) : [];
      const problems = [...(audit?.problemes ?? []).map((p) => ({...p, source: 'audit'})), ...flags.map((f) => ({...f, type: 'controle_mecanique', source: 'code'}))];
      const major = problems.filter((p) => p.gravite === 'majeure');
      if (!major.length) return done(s.id, {saute: 'audit sans problème majeur : synthèse conservée'});
      const agent = enabled(roles.revision)[0];
      const synthStep = findStep('synthese').at(-1).id;
      const synth = run.readJson(`brut/${synthStep}.${enabled(roles.synthese)[0]}.json`).output;
      const base = run.read(`brut/${synthStep}.${enabled(roles.synthese)[0]}.prompt.md`);
      await parallel(s.id, [agent], 'revision', () => P.revisionPrompt(base, {synthese: synth,
        problemes: problems.map((p) => `- [${p.gravite}] ${p.type} (${p.source}) : ${p.description}${p.correction ? ` → ${p.correction}` : ''}`).join('\n')}), () => {});
      const revised = run.readJson(`brut/${s.id}.${agent}.json`).output;
      run.writeJson(`brut/${s.id}.mecanique.json`, mechanicalChecks(reg(), revised, checkCtx()));
      done(s.id);
    },
    async rapport(s) {
      const r = reg();
      const scores = scoreAll(r, scfg);
      const synth = lastSynthesis(true);
      const global = globalIndex(r, scores, scfg, {citesReponse: idsIn(synth?.output?.reponse_courte)});
      run.writeJson('registre.json', {genere: nowIso(), avertissement: 'vue calculée à partir de evenements.jsonl ; ne pas éditer', registre: r, scores, global});
      renderReport(run, {config, approval, reg: r, scores, global, steps, synth, nature, configFigee: true, scfg, reserves: reserves()});
      done(s.id);
    },
  };

  function lastSynthesis(withMeta = false) {
    for (const name of ['revision', 'synthese']) {
      for (const st of findStep(name).reverse()) {
        const ag = enabled(roles[name])[0];
        const f = `brut/${st.id}.${ag}.json`;
        if (run.has(f) && run.readJson(f).ok) {
          const rec = run.readJson(f);
          return withMeta ? {...rec, etape: st.id, revisee: name === 'revision'} : rec;
        }
      }
    }
    return null;
  }

  function buildSynthesePrompt() {
    const r = reg();
    const scores = scoreAll(r, scfg);
    const g = globalIndex(r, scores, scfg);
    const analyses = enabled(roles.analyse).map((ag) => {
      const f = `brut/analyse-1.${ag}.json`;
      const o = run.has(f) ? run.readJson(f).output : null;
      return `--- ${ag} ---\n${truncate(o?.analyse ?? '(absente)', config.limites.maxCharsAnalyseOriginaleDansSynthese)}`
        + `${o?.incertitudes?.length ? `\nIncertitudes : ${o.incertitudes.join(' ; ')}` : ''}${o?.angles_morts?.length ? `\nAngles morts : ${o.angles_morts.join(' ; ')}` : ''}`;
    }).join('\n\n');
    // Red Team (DUEL-010) : apports identifiés dans le registre (hypothèses C-xxx non notées, remarques R-xxx).
    const alternatives = Object.values(r.contributions).filter((c) => c.etape?.startsWith('redteam') && c.type === 'hypothese');
    const redteam = findStep('redteam').length ? `Conclusions alternatives (hypothèses à examiner, non notées) :\n${alternatives.map((c) => `- [${c.id}] ${c.texte}`).join('\n') || '- (aucune)'}\n`
      + `Erreurs communes et angles morts :\n${viewRemarques(r)}\nTraite chacun de ces identifiants dans le dossier (retenu, écarté et pourquoi).` : '';
    const indexView = `Indicateurs calculés par le code (expérimentaux, non calibrés ; pas des probabilités) :
- Solidité de la réponse principale : ${g.indice ?? '—'}${g.tranche ? ` (${g.tranche})` : ''}. Elle porte sur TOUTES les affirmations factuelles porteuses, plus celles que ta réponse courte citera : citer seulement les mieux notées ne la change pas.
- Maillon critique le plus faible : ${g.maillon_faible ? `${g.maillon_faible.id} (${g.maillon_faible.score}/100)` : '—'}
- Solidité globale du dossier : ${g.dossier ? `${g.dossier.indice} (${g.dossier.tranche})` : '—'}
- Couverture documentaire des porteuses factuelles : ${g.couverture ? `${g.couverture.verifiees}/${g.couverture.total} (${g.couverture.part} %)` : '—'}
- Vérifiabilité technique des preuves : ${g.verifiabilite ? `${g.verifiabilite.n}/${g.verifiabilite.total} (${g.verifiabilite.part} %)` : '—'}
- Désaccords porteurs ouverts : ${g.desaccords_porteurs.join(', ') || 'aucun'}
Méthode : ${g.explication}`;
    return P.synthesePrompt(brief, {registryView: viewRegistry(r, {scores, ostates: objectionStates(r, scfg), compact: dossierOn}), indexView, analyses, redteam,
      dossierView: dossierView()});
  }

  function checkCtx() {
    const r = reg();
    return {scores: scoreAll(r, scfg), ostates: objectionStates(r, scfg)};
  }

  // Réserves (DUEL-015) : signalement majeur du code encore présent sur la synthèse finale (après révision le cas échéant).
  function reserves() {
    const synth = lastSynthesis(true);
    if (!synth) return [];
    const st = findStep(synth.revisee ? 'revision' : 'audit').at(-1);
    const f = st && `brut/${st.id}.mecanique.json`;
    return (f && run.has(f) ? run.readJson(f) : []).filter((x) => x.gravite === 'majeure');
  }

  try {
    for (const s of steps) {
      if (run.stepDone(s.id)) continue;
      log(`• ${s.id}`);
      run.setState({etape: s.id});
      await handlers[s.name](s);
    }
    const res = reserves();
    const statut = res.length ? 'termine-avec-reserves' : 'termine';
    run.setState({statut, etape: null, fin: nowIso(), ...(res.length ? {reserves: res.map((x) => x.description)} : {})});
    run.append({type: 'execution.fin', statut, ...(res.length ? {reserves: res.map((x) => x.description)} : {})});
    return {statut, ...(res.length ? {reserves: res.map((x) => x.description)} : {})};
  } catch (e) {
    if (e instanceof Pause) {
      const statut = e.message === 'arret-securite' ? 'arret-securite' : 'pause';
      run.setState({statut, raison: e.details.message ?? e.message, agent: e.details.agent ?? null, retryAt: e.details.retryAt ?? null});
      run.append({type: 'execution.pause', raison: e.message, details: e.details});
      return {statut, raison: e.details.message ?? e.message, retryAt: e.details.retryAt ?? null, echecs: failuresThisRun.map((f) => `${f.etape}.${f.agent} : ${f.errorKind}`)};
    }
    run.setState({statut: 'erreur', raison: String(e.message)});
    run.append({type: 'execution.erreur', message: String(e.message)});
    throw e;
  }
}

// Critique indépendante du cadrage (avant présentation à l'utilisateur). Un seul appel, archivé.
export async function critiqueCadrage(run, {config, adapters, log = () => {}}) {
  const agent = [config.roles.cadrage_critique].flat()[0];
  const adapter = adapters[agent];
  if (!adapter) throw new Error(`agent de critique du cadrage indisponible : ${agent}`);
  const prompt = P.cadrageCritiquePrompt(run.read('prompt-initial.md'), run.readJson('cadrage.json'));
  const n = run.events().filter((e) => e.type === 'appel' && e.etape === 'cadrage').length + 1;
  const key = `cadrage-critique-${n}.${agent}`;
  run.write(`brut/${key}.prompt.md`, prompt);
  const ws = run.path('ws', `${key}-${Date.now()}`);
  mkdirSync(ws, {recursive: true});
  const s = config.reglagesParRole?.cadrage_critique ?? {};
  log(`  → ${agent} (critique du cadrage)…`);
  const r = await adapter.run({prompt, schema: SCHEMAS.cadrage_critique, ws, role: 'cadrage_critique', web: Boolean(s.web),
    timeoutMs: (s.timeoutSec ?? 600) * 1000, model: config.agents[agent].model ?? undefined, effort: s.effort ?? config.agents[agent].effort});
  const usage = withEstimates(r.usage, prompt.length);
  let ok = r.ok;
  let error = r.error;
  if (ok) {
    const errs = validate(SCHEMAS.cadrage_critique, r.output);
    if (errs.length) { ok = false; error = `sortie non conforme : ${errs.slice(0, 5).join(' ; ')}`; }
  }
  run.write(`brut/${key}.flux.txt`, `--- stdout ---\n${r.raw?.stdout ?? ''}\n--- stderr ---\n${r.raw?.stderr ?? ''}`);
  run.writeJson(`brut/${key}.json`, {agent, modele: r.modele, ok, errorKind: ok ? null : r.errorKind ?? 'invalide', error, usage, durationSec: r.durationSec, output: ok ? r.output : null});
  run.append({type: 'appel', etape: 'cadrage', agent, role: 'cadrage_critique', modele: r.modele, ok, errorKind: ok ? null : r.errorKind ?? 'invalide',
    durationSec: r.durationSec, usage, anomalies: r.anomalies ?? [], retryAt: r.retryAt ?? null});
  if (ok) run.writeJson('cadrage-critique.json', {agent, modele: r.modele, ...r.output});
  return {ok, error, output: ok ? r.output : null, retryAt: r.retryAt ?? null};
}
