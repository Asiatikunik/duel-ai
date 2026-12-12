// DUEL V4 — point d'entrée des modes simple / verif / normal / complexe : création, approbation, exécution, reprise.
import {guard, nowIso, sha256} from '../util.mjs';
import {Run} from '../store.mjs';
import {Pause, natureOf} from '../pipeline.mjs';
import {buildRegistry} from '../providers.mjs';
import {BudgetRefus, verifierAvantAppel} from '../finops/budget.mjs';
import {mesuresDepuisJournal} from '../finops/mesures.mjs';
import {synchroniser} from '../finops/transport.mjs';
import {STRATEGIES} from './strategies.mjs';
import {approveV4, createEngine, loadApprovalV4, MODES_V4} from './engine.mjs';
import {renderRapport} from './report.mjs';

export {MODES_V4, STRATEGIES};
export const estModeV4 = (m) => MODES_V4.includes(m);

// Alias de compatibilité : AUCUNE correspondance silencieuse. quick/standard/deep restent le protocole à registre (pipeline.mjs).
export const MODES_HERITES = ['quick', 'standard', 'deep'];

export function planifier(mode, {config, adapters, options = {}}) {
  const strat = STRATEGIES[mode];
  if (!strat) throw new Error(`mode inconnu : ${mode}`);
  const registry = buildRegistry(config, adapters);
  return {strat, registry, plan: strat.planifier({config, registry, options})};
}

// Création + approbation. L'approbation est le geste humain (CLI explicite, ou Runner via /ok) : rien n'est envoyé avant.
export function preparerV4(run, {question, mode, config, adapters, options = {}, accepterGarde = false}) {
  const q = String(question ?? '').trim();
  if (!q) throw new Error('question vide');
  const fuites = guard(q, config.garde?.motifsSupplementaires);
  if (fuites.length && !accepterGarde) throw new Error(`garde-fou : ${fuites.join(', ')} — question refusée`);
  const {plan} = planifier(mode, {config, adapters, options});
  if (!run.exists()) { run.create(); run.write('prompt-initial.md', `${q}\n`); run.append({type: 'execution.creee', sha256_prompt: sha256(`${q}\n`)}); }
  return approveV4(run, {config, mode, plan, question: q});
}

// Exposition maximale avant lancement : tous les appels nominaux d'un agent payant ou plafonné sont réservés d'un coup.
function verifierExposition({plan, config, ledger, nature}) {
  const engage = {usd: 0, appels: {}};
  for (const etape of plan.etapes) {
    const cle = etape.split('.').pop();
    const agent = plan.participants[{arbitrage: 'arbitre'}[cle] ?? cle];
    if (!agent) continue;
    verifierAvantAppel({ledger, agentName: agent, agentCfg: config.agents[agent], config, engage, nature});
    const f = config.agents[agent]?.facturation;
    engage.usd += f?.mode === 'api_payant' ? f.cout_max_par_appel_usd ?? 0 : 0;
    engage.appels[agent] = (engage.appels[agent] ?? 0) + 1;
  }
}

export async function lancerV4(run, {adapters, ledger, transport = null, log = () => {}, forcer = false, maintenant = false, onEngine = null, fetchImpl = null}) {
  const approval = loadApprovalV4(run);
  const config = JSON.parse(run.read('config-figee.json'));
  const nature = natureOf(adapters);
  const mode = approval.mode;
  const {strat, registry, plan} = planifier(mode, {config, adapters, options: approval.options});
  if (JSON.stringify(plan.etapes) !== JSON.stringify(approval.protocole)) throw new Error('plan actuel différent du plan approuvé (fournisseurs disponibles modifiés) : refaire l\'approbation');
  const st = run.state();
  if (st.statut === 'arret-securite' && !forcer) throw new Error(`exécution arrêtée pour raison de sécurité (${st.raison}) : examiner brut/ puis relancer avec --forcer-reprise`);
  if (st.statut === 'pause' && st.retryAt && new Date(st.retryAt) > new Date() && !maintenant) throw new Error(`quota épuisé pour ${st.agent} : reprise possible après ${st.retryAt} (ou --maintenant)`);
  const lock = run.lock({nature});
  const question = run.read('prompt-initial.md').trim();
  let engine = null, wall0 = Date.now(), resultat = null;
  const finops = async () => {
    let mesures = [];
    try { for (const m of mesuresDepuisJournal(run, config)) ledger.record(m); } catch { /* journal illisible : le registre direct fait foi */ }
    mesures = ledger.forDuel(run.id).sort((a, b) => String(a.debut).localeCompare(String(b.debut)));
    run.writeJson('mesures.json', {format: 'duel-mesures/2', execution: run.id, nature, mesures});
    const sync = await synchroniser(ledger, transport).catch((e) => ({statut: `indisponible (${e.message})`}));
    return {mesures, sync};
  };
  try {
    try {
      verifierExposition({plan, config, ledger, nature});
    } catch (e) {
      if (e instanceof BudgetRefus) throw new Pause('budget', {message: e.message, code: e.code});
      throw e;
    }
    const debut = run.events().find((e) => e.type === 'execution.debut');
    run.setState({statut: 'en-cours', depuis: nowIso(), raison: null, retryAt: null, agent: null, nature});
    if (lock?.repris) run.append({type: 'verrou.repris', ancien: lock.repris});
    if (!debut) run.append({type: 'execution.debut', moteur: 'v4', mode, nature, statut_mode: plan.statut_mode, protocole: plan.etapes, participants: plan.participants});
    else run.append({type: 'execution.reprise', nature});
    engine = createEngine(run, {config, approval, adapters, ledger, registry, log, nature});
    onEngine?.(engine);
    if (debut) { const n = engine.reconcilier(); if (n) log(`  réconciliation : ${n} appel(s) interrompu(s) enregistré(s) comme annulés (consommation inconnue)`); }
    resultat = await strat.executer({question, plan, engine, run, registry, config, nature, fetchImpl});
    const {mesures, sync} = await finops();
    const wallS = (Date.now() - wall0) / 1000;
    run.writeJson('artefacts/finops.json', {statut_finops: sync.statut, sync, mesures: mesures.length, nature});
    const rapport = renderRapport({run, mode, label: strat.label, plan, res: resultat, mesures, registry, statutFinops: sync.statut, wallS, nature, question});
    run.write('rapport.md', rapport);
    run.writeJson('resultat.json', {mode, statut_mode: plan.statut_mode, nature, plan, resultat: {...resultat, appels: undefined}});
    const statut = plan.statut_mode === 'degrade' ? 'termine-avec-reserves' : 'termine';
    const reserves = plan.statut_mode === 'degrade' ? plan.limites : [];
    run.setState({statut, etape: null, fin: nowIso(), ...(reserves.length ? {reserves} : {})});
    run.append({type: 'execution.fin', statut, ...(reserves.length ? {reserves} : {})});
    return {statut, ...(reserves.length ? {reserves} : {}), statut_finops: sync.statut};
  } catch (e) {
    if (e instanceof Pause) {
      const statut = e.message === 'arret-securite' ? 'arret-securite' : e.message === 'annule' ? 'annule' : 'pause';
      await finops().catch(() => {});
      run.setState({statut, raison: e.details.message ?? e.message, agent: e.details.agent ?? null, retryAt: e.details.retryAt ?? null});
      run.append({type: 'execution.pause', raison: e.message, details: e.details});
      return {statut, raison: e.details.message ?? e.message, retryAt: e.details.retryAt ?? null, code: e.details.code ?? e.message};
    }
    run.setState({statut: 'erreur', raison: String(e.message)});
    run.append({type: 'execution.erreur', message: String(e.message)});
    throw e;
  } finally { run.unlock(); }
}
