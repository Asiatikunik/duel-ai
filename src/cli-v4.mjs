// Commandes V4 de la CLI (duel.mjs) : modes simple / verif / normal / complexe et FINOPS. Chaque fonction renvoie un code de sortie.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {buildAdapters} from './adapters/index.mjs';
import {Run} from './store.mjs';
import {tryJson} from './util.mjs';
import {construireIndex, historique, lireSection, rejouer} from './modes/artefacts.mjs';
import {RUNS} from './store.mjs';
import {appliquerParticipants} from './modes/participants-cli.mjs';
import {preflight, rendrePreflight, sonderAides} from './modes/validation.mjs';
import {MODES_V4, estModeV4, lancerV4, preparerV4} from './modes/index.mjs';
import {STRATEGIES} from './modes/strategies.mjs';
import {Ledger} from './finops/ledger.mjs';
import {creerTransport, synchroniser} from './finops/transport.mjs';
import {agregerMesures, mesuresDepuisJournal} from './finops/mesures.mjs';
import {buildRegistry, ModeIndisponible} from './providers.mjs';

const optionsDe = (flags) => ({degrade: Boolean(flags.degrade), syntheseGpt: Boolean(flags['synthese-gpt'])});
const fakeEnv = () => tryJson(process.env.DUEL_FAKE ?? '') ?? {};

function refus(e, log) {
  log(`MODE REFUSÉ (${e.code}) : ${e.message}${e.alternatives.length ? `\nAlternatives :\n- ${e.alternatives.join('\n- ')}` : ''}`);
  return 3;
}

export function v4Approve({run, mode, config, flags, log}) {
  const sel = appliquerParticipants(config, mode, flags);
  if (sel.erreurs.length) { log(`Erreur de sélection des participants : ${sel.erreurs.join(' ; ')}`); return 1; }
  config = sel.config;
  try {
    const ad = buildAdapters(config, {simulate: Boolean(flags.simulate), fake: fakeEnv()});
    const a = preparerV4(run, {question: run.read('prompt-initial.md'), mode, config, adapters: ad, options: optionsDe(flags), accepterGarde: Boolean(flags['accepter-garde'])});
    run.append({type: 'cadrage.valide', moteur: 'v4', mode, sha256_config: a.sha256_config});
    run.setState({statut: 'valide'});
    log(`Mode ${mode} approuvé (${a.statut_mode}) : ${a.appels_nominaux} appel(s) nominal(aux), plafond ${a.maxAppels}. Protocole : ${a.protocole.join(' → ')}\nLancer : node duel.mjs run ${run.id}`);
    return 0;
  } catch (e) {
    if (e instanceof ModeIndisponible) return refus(e, log);
    throw e;
  }
}

async function executer(run, adapters, config, flags, log) {
  const ledger = new Ledger();
  let engine = null;
  const stop = () => engine?.abort();
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  const res = await lancerV4(run, {adapters, ledger, transport: creerTransport(config), log, forcer: Boolean(flags['forcer-reprise']), maintenant: Boolean(flags.maintenant), onEngine: (e) => { engine = e; }});
  if (res.statut === 'termine' || res.statut === 'termine-avec-reserves') {
    log(`\nTerminé${res.reserves ? ` AVEC RÉSERVES (${res.reserves.join(' ; ')})` : ''}. Rapport : ${run.path('rapport.md')} · FINOPS : ${res.statut_finops}`);
    return 0;
  }
  log(`\nEn pause (${res.statut}) : ${res.raison}${res.retryAt ? ` (reprise possible après ${res.retryAt})` : ''}\nAvancement conservé. Reprendre : node duel.mjs resume ${run.id}`);
  return 2;
}

export async function v4Run({run, flags, log}) {
  const frozen = JSON.parse(run.read('config-figee.json'));
  log(`DUEL ${run.id}${flags.simulate ? ' (SIMULATION : aucun appel réel)' : ''}`);
  const ad = buildAdapters(frozen, {simulate: Boolean(flags.simulate), fake: fakeEnv()});
  return executer(run, ad, frozen, flags, log);
}

// Taper « ask » EST l'approbation : l'exécution réelle exige --reel (quotas et crédits), sinon --simulate.
export async function v4Ask({id, flags, config, log}) {
  const mode = flags.mode ?? 'simple';
  if (!estModeV4(mode)) { log(`Erreur : mode attendu : ${MODES_V4.join(', ')} (quick/standard/deep : protocole new/approve/run)`); return 1; }
  const q = flags['question-file'] ? readFileSync(flags['question-file'], 'utf8') : flags.question;
  if (!q || q === true || !String(q).trim()) { log('Erreur : usage : node duel.mjs ask [<id>] --mode=… --question="…" (--simulate | --reel) [--degrade]'); return 1; }
  if (!flags.simulate && !flags.reel) { log('Erreur : exécution RÉELLE : ajouter --reel (consomme les quotas, et des crédits payants si une IA payante est utilisée) ou --simulate'); return 1; }
  const sel = appliquerParticipants(config, mode, flags);
  if (sel.erreurs.length) { log(`Erreur de sélection des participants : ${sel.erreurs.join(' ; ')}`); return 1; }
  config = sel.config;
  const run = new Run(id ?? `d-${Date.now().toString(36)}`);
  const ad = buildAdapters(config, {simulate: Boolean(flags.simulate), fake: fakeEnv()});
  try { preparerV4(run, {question: q, mode, config, adapters: ad, options: optionsDe(flags)}); } catch (e) {
    if (e instanceof ModeIndisponible) return refus(e, log);
    throw e;
  }
  return executer(run, ad, config, flags, log);
}

export function v4Modes(log) {
  for (const s of Object.values(STRATEGIES)) log(`${s.id.padEnd(9)} ${s.objectif}`);
  log('Hérités (inchangés) : quick, standard, deep');
  return 0;
}

export function v4Fournisseurs(config, log) {
  const reg = buildRegistry(config, buildAdapters(config));
  for (const p of Object.values(reg)) {
    log(`${p.nom.padEnd(11)} ${(p.disponible ? 'disponible' : `indisponible (${p.raison_indisponibilite})`).padEnd(44)} ${p.fournisseur ?? '?'} · facturation ${p.facturation.mode} · recherche ${p.capacites.recherche_web ? 'oui' : 'non'} · citations ${p.capacites.citations || 'non'}`);
  }
  return 0;
}

export async function v4FinopsSync({run, config, log}) {
  const ledger = new Ledger();
  if (run) for (const m of mesuresDepuisJournal(run, config)) ledger.record(m);
  log(JSON.stringify(await synchroniser(ledger, creerTransport(config)), null, 2));
  return 0;
}

export function v4FinopsEtat(log) {
  const ledger = new Ledger();
  const all = ledger.all();
  log(JSON.stringify({mesures: all.length, en_attente: ledger.pending().length, rejetees: ledger.rejetees().length, lignes_corrompues: ledger.corrompues(),
    reelles: agregerMesures(all.filter((m) => m.donnees_reelles))}, null, 2));
  return 0;
}

// Contrôles préalables à la recette réelle : lit seulement l'aide des CLI (texte local), n'appelle aucun modèle.
export async function v4ValiderReel({config, flags = {}, log}) {
  const aides = await sonderAides(config);
  const r = preflight({config, adapters: buildAdapters(config), aides});
  log(flags.json ? JSON.stringify(r, null, 2) : rendrePreflight(r));
  return r.pret ? 0 : 4;
}

// Consultation des résultats intermédiaires (aucun appel IA) : index, section, replay, historique.
export function v4Artefacts({run, flags = {}, log}) {
  if (flags.section && flags.section !== true) { log(JSON.stringify(lireSection(run, String(flags.section)), null, 2)); return 0; }
  log(JSON.stringify(construireIndex(run), null, 2));
  return 0;
}
export function v4Replay({run, flags = {}, log}) {
  const r = rejouer(run);
  if (flags.ecrire) run.write('rapport-replay.md', r.rapport);
  log(flags.afficher ? r.rapport : `Replay ${run.id} (${r.mode}) : rapport régénéré sans appel, ${r.identique ? 'IDENTIQUE à rapport.md (hors durée et statut FINOPS)' : 'DIFFÉRENT de rapport.md : artefacts altérés ou générateur modifié'}${flags.ecrire ? ' ; écrit dans rapport-replay.md' : ''}`);
  return r.identique ? 0 : 5;
}
export function v4Historique({log, flags = {}}) {
  const h = historique(RUNS, {limite: Number(flags.limite) || 50});
  for (const x of h) log(`${x.id.padEnd(34)} ${String(x.mode ?? '?').padEnd(9)} ${String(x.statut ?? '?').padEnd(16)} ${x.question ?? ''}`);
  if (!h.length) log('(aucune exécution)');
  return 0;
}
