// DUEL V4 — moteur d'exécution des stratégies de mode (simple, verif, normal, complexe).
// Le moteur ne connaît aucun fournisseur concret : il appelle des adaptateurs par nom d'agent, applique plafonds d'appels,
// retries bornés, budget AVANT chaque tentative, validation de schéma, isolation (dossier de travail vide), collecte FINOPS
// de CHAQUE tentative (succès, échec, annulation) et reprise après interruption sans rejouer ni refacturer un appel terminé.
// Les stratégies (strategies.mjs) ne décrivent que le graphe d'appels ; ce fichier porte toute la mécanique commune.
import {mkdirSync, readdirSync} from 'node:fs';
import {Pause, boundOutput} from '../pipeline.mjs';
import {validate} from '../schemas.mjs';
import {nowIso, sha256} from '../util.mjs';
import {BudgetRefus, verifierAvantAppel} from '../finops/budget.mjs';
import {buildMesure} from '../finops/mesures.mjs';
import {SCHEMAS_V4} from './schemas.mjs';

export const MODES_V4 = ['simple', 'verif', 'normal', 'complexe'];
const RETRIABLES = new Set(['erreur', 'delai', 'invalide']); // jamais quota ni sécurité

// Approbation d'une exécution V4 : brief, configuration et plan figés et empreintés (même garantie que le protocole hérité).
export function approveV4(run, {config, mode, plan, question}) {
  const frozen = JSON.stringify(config, null, 2) + '\n';
  run.write('config-figee.json', frozen);
  const approval = {moteur: 'v4', mode, options: plan.options ?? {}, statut_mode: plan.statut_mode, participants: plan.participants, protocole: plan.etapes,
    appels_nominaux: plan.appelsNominaux, maxAppels: plan.maxAppels, sha256_question: sha256(question), sha256_config: sha256(frozen),
    version_config: config.version ?? null, valide: nowIso()};
  run.writeJson('approbation.json', approval);
  return approval;
}

export function loadApprovalV4(run) {
  if (!run.has('approbation.json')) throw new Error('exécution non approuvée');
  const a = run.readJson('approbation.json');
  if (a.moteur !== 'v4') throw new Error('approbation hors moteur V4');
  if (sha256(run.read('prompt-initial.md').trim()) !== a.sha256_question) throw new Error('la question a changé depuis l\'approbation : exécution refusée');
  if (!run.has('config-figee.json') || sha256(run.read('config-figee.json')) !== a.sha256_config) throw new Error('config-figee.json absente ou modifiée depuis l\'approbation : exécution refusée');
  return a;
}

export function createEngine(run, {config, approval, adapters, ledger, registry, log = () => {}, nature = 'reel', schemas = SCHEMAS_V4, controle = null}) {
  const mode = approval.mode;
  const cfgMode = config.v4?.modes?.[mode] ?? {};
  const maxRetries = cfgMode.maxRetries ?? 1;
  const maxConc = config.v4?.concurrence ?? 3;
  const maxAppels = approval.maxAppels;
  const settings = (role) => ({...(config.v4?.reglagesParRole?.[role] ?? {}), ...(cfgMode.reglagesParRole?.[role] ?? {})});
  let inFlight = new Map(); // clé → {agent, appelId, tentative, startedAt, role, round, modele}
  let aborted = false;
  const engage = {usd: 0, appels: {}};
  const wallStart = Date.now();

  const journalCalls = () => run.events().filter((e) => e.type === 'appel');
  const attempts = () => journalCalls().filter((e) => e.errorKind !== 'quota').length + inFlight.size;

  // Appels commencés (appel.debut) sans fin enregistrée : arrêt brutal. Consommation inconnue → mesure « annule », jamais 0.
  function reconcilier() {
    const ev = run.events();
    const finis = new Set(ev.filter((e) => e.type === 'appel').map((e) => `${e.appel_id}#${e.tentative}`));
    const orphelins = ev.filter((e) => e.type === 'appel.debut' && !finis.has(`${e.appel_id}#${e.tentative}`));
    for (const o of orphelins) {
      const cfg = config.agents[o.agent] ?? {};
      ledger.record(buildMesure({duelId: run.id, appelId: o.appel_id, mode, agent: o.agent, agentCfg: cfg, modele: o.modele ?? null, round: o.round, role: o.role,
        tentative: o.tentative, debut: o.startedAt, fin: nowIso(), durationSec: null, usage: null, ok: false, errorKind: 'interrompu', annule: true, nature, config,
        reserveUsd: o.reserve_usd ?? null}));
      run.append({type: 'appel', appel_id: o.appel_id, tentative: o.tentative, etape: o.appel_id, agent: o.agent, role: o.role, round: o.round, mode, nature, ok: false,
        errorKind: 'annule', interrompu: true, usage: null, startedAt: o.startedAt, fin: nowIso(), reserve_usd: o.reserve_usd ?? null});
    }
    return orphelins.length;
  }

  // Annulation coopérative : les appels en vol sont inscrits « annule » (consommation inconnue) ; plus aucun appel ne démarre.
  function abort() {
    if (aborted) return;
    aborted = true;
    for (const f of inFlight.values()) {
      ledger.record(buildMesure({duelId: run.id, appelId: f.appelId, mode, agent: f.agent, agentCfg: config.agents[f.agent], modele: f.modele, round: f.round, role: f.role,
        tentative: f.tentative, debut: f.startedAt, fin: nowIso(), usage: null, ok: false, errorKind: 'annule', annule: true, nature, config, reserveUsd: f.reserveUsd}));
      run.append({type: 'appel', appel_id: f.appelId, tentative: f.tentative, etape: f.appelId, agent: f.agent, role: f.role, round: f.round, mode, nature, ok: false,
        errorKind: 'annule', usage: null, startedAt: f.startedAt, fin: nowIso(), reserve_usd: f.reserveUsd});
    }
    inFlight = new Map();
  }

  async function appel({id, agent, role, round = null, prompt, web = false, timeoutSec}) {
    const resFile = `brut/${id}.json`;
    if (run.has(resFile)) {
      const prev = run.readJson(resFile);
      if (prev.ok && (prev.nature ?? 'reel') === nature) return prev; // déjà obtenu et déjà mesuré : jamais redemandé ni recompté
    }
    const a = config.agents[agent];
    if (!a?.enabled) throw new Error(`agent ${agent} désactivé ou inconnu`);
    const adapter = adapters[agent];
    if (!adapter) throw new Error(`aucun adaptateur pour ${agent} (${a.adapter})`);
    const schema = schemas[role];
    if (!schema) throw new Error(`schéma inconnu pour le rôle ${role}`);
    const promptFile = `brut/${id}.prompt.md`;
    const texte = run.has(promptFile) ? run.read(promptFile) : prompt;
    if (texte.length > config.limites.maxPromptChars) throw new Pause('prompt-trop-long', {agent, message: `prompt trop long pour ${id} (${texte.length} > ${config.limites.maxPromptChars}) : aucun envoi`});
    if (!run.has(promptFile)) run.write(promptFile, texte);
    const s = settings(role);
    let dernier = null;
    for (let tentative = 1; tentative <= 1 + maxRetries; tentative++) {
      if (aborted) throw new Pause('annule', {agent, message: 'annulation demandée'});
      if (attempts() >= maxAppels) throw new Pause('plafond', {message: `plafond de ${maxAppels} appels (tentatives comprises) atteint pour le mode ${mode}`});
      controle?.(agent); // limites propres au mode, vérifiées avant CHAQUE tentative
      try {
        verifierAvantAppel({ledger, agentName: agent, agentCfg: a, config, engage, nature});
      } catch (e) {
        if (e instanceof BudgetRefus) throw new Pause('budget', {agent, message: e.message, code: e.code});
        throw e;
      }
      const startedAt = nowIso();
      const cle = `${id}#${tentative}`;
      const reserve = a.facturation?.mode === 'api_payant' ? a.facturation.cout_max_par_appel_usd ?? 0 : 0;
      engage.usd += reserve; engage.appels[agent] = (engage.appels[agent] ?? 0) + 1;
      const reserveUsd = a.facturation?.mode === 'api_payant' ? a.facturation.cout_max_par_appel_usd ?? null : null;
      inFlight.set(cle, {agent, appelId: id, tentative, startedAt, role, round, modele: a.model ?? null, reserveUsd});
      run.append({type: 'appel.debut', appel_id: id, tentative, agent, role, round, modele: a.model ?? null, startedAt, reserve_usd: reserveUsd});
      const ws = run.path('ws', `${id}-${tentative}-${Date.now()}`);
      mkdirSync(ws, {recursive: true});
      log(`  → ${agent} (${role}${round ? ` r${round}` : ''}) tentative ${tentative}…`);
      let r;
      try {
        r = await adapter.run({prompt: texte, schema, ws, role, web, timeoutMs: (timeoutSec ?? s.timeoutSec ?? 600) * 1000, model: a.model ?? undefined,
          effort: s.effort ?? a.effort, minimal: true, relais: {dir: run.path('relais'), cle: id}});
      } catch (e) {
        r = {ok: false, errorKind: 'erreur', error: String(e.message).slice(0, 300), output: null, usage: null, durationSec: (Date.now() - Date.parse(startedAt)) / 1000, anomalies: []};
      } finally {
        engage.usd -= reserve; engage.appels[agent] -= 1;
      }
      if (!inFlight.has(cle)) throw new Pause('annule', {agent, message: 'annulation demandée'}); // déjà inscrit « annule » par abort()
      inFlight.delete(cle);
      let {ok, errorKind, error, output} = r;
      const ecarts = [];
      if (ok) {
        const errs = validate(schema, output);
        if (errs.length) { ok = false; errorKind = 'invalide'; error = `sortie non conforme : ${errs.slice(0, 5).join(' ; ')}`; }
        else output = boundOutput(output, config.limites.sortie, '$', ecarts);
      }
      const reste = readdirSync(ws).length;
      if (reste) { ok = false; errorKind = 'securite'; error = `${reste} fichier(s) créé(s) dans le dossier de travail : isolation non respectée`; }
      const fin = nowIso();
      const anomalies = [...(r.anomalies ?? []), ...ecarts, ...(reste ? [`${reste} fichier(s) créé(s)`] : [])];
      // Mesure FINOPS de CETTE tentative, qu'elle réussisse ou non (un échec consomme parfois des ressources).
      ledger.record(buildMesure({duelId: run.id, appelId: id, mode, agent, agentCfg: a, modele: r.modele ?? null, round, role, tentative, debut: startedAt, fin,
        durationSec: r.durationSec, usage: r.usage ?? null, ok, errorKind, nature, config, reserveUsd}));
      run.append({type: 'appel', appel_id: id, tentative, etape: id, agent, role, round, mode, nature, modele: r.modele, ok, errorKind, durationSec: r.durationSec,
        startedAt, fin, usage: r.usage ?? null, anomalies, retryAt: r.retryAt ?? null, reserve_usd: reserveUsd});
      run.write(`brut/${id}.${tentative}.flux.txt`, `--- code ${r.raw?.code} ---\n--- stdout ---\n${r.raw?.stdout ?? ''}\n--- stderr ---\n${r.raw?.stderr ?? ''}`);
      dernier = {id, agent, role, round, nature, modele: r.modele, ok, errorKind, error, startedAt, fin, durationSec: r.durationSec, usage: r.usage ?? null,
        anomalies, output: ok ? output : null, sources: r.sources ?? null, tentative};
      log(`    ${agent} : ${ok ? 'ok' : errorKind} en ${Math.round((r.durationSec ?? 0) * 10) / 10} s${anomalies.length ? ` ⚠ ${anomalies.join(', ')}` : ''}`);
      if (ok) { run.writeJson(resFile, dernier); run.append({type: 'etape.fin', etape: id}); return dernier; }
      if (errorKind === 'securite') throw new Pause('arret-securite', {agent, message: error});
      if (errorKind === 'quota') throw new Pause('quota', {agent, retryAt: r.retryAt, message: error});
      if (!RETRIABLES.has(errorKind)) break;
    }
    throw new Pause('echec', {agent, message: `${agent} (${id}) en échec après ${maxRetries + 1} tentative(s) : ${dernier?.errorKind} — ${dernier?.error ?? ''}`});
  }

  // Étapes indépendantes en parallèle (concurrence plafonnée). Tous les appels sont menés à terme avant de propager une pause :
  // ce qui a réussi est conservé et ne sera pas refacturé à la reprise.
  async function parallele(specs) {
    const resultats = new Array(specs.length);
    const erreurs = [];
    let i = 0;
    const worker = async () => {
      while (i < specs.length) {
        const k = i++;
        try { resultats[k] = await appel(specs[k]); } catch (e) { erreurs.push(e); }
      }
    };
    await Promise.all(Array.from({length: Math.min(maxConc, specs.length)}, worker));
    if (erreurs.length) throw erreurs.find((e) => e instanceof Pause) ?? erreurs[0];
    return resultats;
  }

  return {appel, parallele, reconcilier, abort, engage, wallS: () => (Date.now() - wallStart) / 1000,
    artefact: (name, obj) => run.writeJson(`artefacts/${name}.json`, obj), attempts};
}
