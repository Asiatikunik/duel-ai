#!/usr/bin/env node
// DUEL V2 (POC n°2) — laboratoire personnel d'intelligence collective multi-IA. Voir README.md.
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {buildAdapters} from './src/adapters/index.mjs';
import {approveRun, critiqueCadrage, execute, frozenConfig, idsIn, loadApproval, protocolSteps} from './src/pipeline.mjs';
import {fold} from './src/registry.mjs';
import {renderReport} from './src/report.mjs';
import {CADRAGE, SCHEMAS, validate} from './src/schemas.mjs';
import {extraireJson} from './src/adapters/relais.mjs';
import {globalIndex, scoreAll} from './src/scoring.mjs';
import {Run, RUNS, listRuns} from './src/store.mjs';
import {renderBrief} from './src/prompts.mjs';
import {scoringConfig} from './src/pipeline.mjs';
import {ROOT, exists, guard, nowIso, sha256, tryJson} from './src/util.mjs';
import {recomputeFromBrut} from './src/usage.mjs';
import {exportFinops} from './src/finops-export.mjs';
import {estModeV4} from './src/modes/index.mjs';
import {cliRecherche} from './src/research/cli.mjs';
import {v4Approve, v4Ask, v4FinopsEtat, v4FinopsSync, v4Modes, v4Fournisseurs, v4Run, v4ValiderReel, v4Artefacts, v4Replay, v4Historique} from './src/cli-v4.mjs';

const config = JSON.parse(readFileSync(process.env.DUEL_CONFIG || join(ROOT, 'config.json'), 'utf8'));
const [cmd, id, ...rest] = process.argv.slice(2);
const flags = Object.fromEntries(rest.concat(id?.startsWith('--') ? [id] : []).filter((a) => a.startsWith('--')).map((a) => {
  const i = a.indexOf('=');
  return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const runId = id && !id.startsWith('--') ? id : null;
const fail = (m) => { console.error(`Erreur : ${m}`); process.exit(1); };
const log = (m) => console.log(m);
const getRun = () => {
  if (!runId) fail('identifiant d\'exécution manquant');
  const r = new Run(runId);
  if (!r.exists()) fail(`exécution introuvable : ${runId} (dans ${RUNS})`);
  return r;
};
const adapters = () => buildAdapters(config, {simulate: Boolean(flags.simulate), fake: tryJson(process.env.DUEL_FAKE ?? '') ?? {}});

function checkCadrage(run) {
  if (!run.has('cadrage.json')) fail(`cadrage.json absent : le rédiger dans ${run.dir}`);
  const c = tryJson(run.read('cadrage.json'));
  if (!c) fail('cadrage.json n\'est pas du JSON valide');
  const errs = validate(CADRAGE, c);
  if (errs.length) fail(`cadrage.json non conforme :\n- ${errs.join('\n- ')}`);
  return c;
}

const TEMPLATE = {
  reformulation: '', intention: '', problematique: '', ambiguites: [], hypotheses_par_defaut: [],
  perimetre: {inclus: [], exclus: []}, angles: [], informations_manquantes: [], profil_utilisateur: null,
  criteres_reussite: [], mode: 'standard', criteres_arret: [], confidentialite: '',
};

switch (cmd) {
  case 'new': {
    if (!runId) fail('usage : node duel.mjs new <id> --question-file=<fichier> | --question="…"');
    const q = flags['question-file'] ? readFileSync(flags['question-file'], 'utf8') : flags.stdin ? readFileSync(0, 'utf8') : flags.question;
    if (!q || q === true || !String(q).trim()) fail('question vide');
    const run = new Run(runId);
    try { run.create(); } catch (e) { fail(e.message); }
    run.write('prompt-initial.md', String(q).trim() + '\n');
    run.setState({statut: 'cadrage', cree: nowIso()});
    run.append({type: 'execution.creee', sha256_prompt: sha256(String(q).trim() + '\n')});
    log(`Exécution créée : ${run.dir}\nÉtape suivante : rédiger ${run.path('cadrage.json')} (modèle : node duel.mjs modele-cadrage), puis « check ».`);
    break;
  }
  case 'modele-cadrage':
    log(JSON.stringify(TEMPLATE, null, 2));
    break;
  case 'check': {
    const run = getRun();
    const c = checkCadrage(run);
    const leaks = guard(`${run.read('prompt-initial.md')}\n${renderBrief(run.read('prompt-initial.md'), c)}`, config.garde?.motifsSupplementaires);
    log(`cadrage.json conforme · mode ${c.mode} · protocole : ${protocolSteps(c.mode, config).map((s) => s.id).join(' → ')}`);
    if (leaks.length) log(`⚠ garde-fou : ${leaks.join(', ')} — à retirer avant validation`);
    break;
  }
  case 'critique': {
    const run = getRun();
    checkCadrage(run);
    if (run.has('approbation.json')) fail('cadrage déjà validé');
    const c = JSON.parse(run.read('cadrage.json'));
    const leaks = guard(`${run.read('prompt-initial.md')}\n${JSON.stringify(c)}`, config.garde?.motifsSupplementaires);
    if (leaks.length) fail(`garde-fou : ${leaks.join(', ')} — rien n'est envoyé`);
    const r = await critiqueCadrage(run, {config, adapters: adapters(), log});
    if (!r.ok) fail(`critique impossible : ${r.error}${r.retryAt ? ` (reprise après ${r.retryAt})` : ''}`);
    log(JSON.stringify(r.output, null, 2));
    break;
  }
  case 'approve': {
    const run = getRun();
    const c = checkCadrage(run);
    if (estModeV4(c.mode)) { // modes V4 : plan figé, refus explicite si une capacité manque
      if (run.events().some((e) => e.type === 'execution.debut')) fail('exécution déjà lancée : le plan est figé');
      process.exitCode = v4Approve({run, mode: c.mode, config, flags, log});
      break;
    }
    if (run.events().some((e) => e.type === 'execution.debut')) fail('exécution déjà lancée : le cadrage est figé');
    const q = run.read('prompt-initial.md');
    const brief = renderBrief(q, c);
    const leaks = guard(`${q}\n${brief}`, config.garde?.motifsSupplementaires);
    if (leaks.length && !flags['accepter-garde']) fail(`garde-fou : ${leaks.join(', ')} — corriger le cadrage (ou --accepter-garde après accord explicite)`);
    const wanted = flags.agents ? String(flags.agents).split(',') : Object.keys(config.agents).filter((a) => config.agents[a].enabled);
    for (const a of wanted) if (!config.agents[a]?.enabled) fail(`agent indisponible : ${a}`);
    if (wanted.length < 2) fail('il faut au moins deux agents');
    const approval = approveRun(run, {config, cadrage: c, agents: wanted});
    run.append({type: 'cadrage.valide', mode: c.mode, agents: wanted, sha256_brief: approval.sha256_brief, sha256_config: approval.sha256_config});
    run.setState({statut: 'valide'});
    log(`Cadrage validé, configuration figée (config-figee.json, version ${approval.version_config}). Mode ${c.mode}, agents ${wanted.join(' + ')}, `
      + `au plus ${approval.maxAppels} appels réussis et ${approval.maxTentatives} tentatives.\nProtocole : ${approval.protocole.join(' → ')}\nLancer : node duel.mjs run ${run.id}`);
    break;
  }
  case 'run':
  case 'resume': {
    const run = getRun();
    if (run.has('approbation.json') && run.readJson('approbation.json').moteur === 'v4') {
      try { process.exitCode = await v4Run({run, flags, log}); } catch (e) { fail(e.message); }
      break;
    }
    let frozen;
    try { frozen = frozenConfig(run, loadApproval(run)); } catch (e) { fail(e.message); }
    if (!frozen.fige) fail('approbation antérieure au gel de la configuration : refaire « approve »');
    log(`DUEL ${run.id}${flags.simulate ? ' (SIMULATION : aucun appel réel)' : ''}`);
    let res;
    try {
      const ad = buildAdapters(frozen.config, {simulate: Boolean(flags.simulate), fake: tryJson(process.env.DUEL_FAKE ?? '') ?? {}});
      res = await execute(run, {adapters: ad, log, forcer: Boolean(flags['forcer-reprise']), maintenant: Boolean(flags.maintenant)});
    } catch (e) { fail(e.message); }
    if (res.statut === 'termine') log(`\nTerminé. Rapport : ${run.path('rapport.md')}`);
    else if (res.statut === 'termine-avec-reserves') log(`\nTerminé AVEC RÉSERVES (${res.reserves.join(' ; ')}). Rapport : ${run.path('rapport.md')}`);
    else {
      log(`\n${res.statut === 'arret-securite' ? 'ARRÊT DE SÉCURITÉ' : 'En pause'} : ${res.raison}${res.retryAt ? ` (reprise possible après ${res.retryAt})` : ''}`);
      log(`Tout l'avancement est conservé. Reprendre : node duel.mjs resume ${run.id}`);
      process.exitCode = 2;
    }
    break;
  }
  case 'report': {
    const run = getRun();
    let approval, frozen;
    try { approval = loadApproval(run); frozen = frozenConfig(run, approval, config); } catch (e) { fail(e.message); }
    const cfg = frozen.config; // configuration figée ; à défaut (exécution antérieure au gel), config actuelle signalée dans le rapport
    const reg = fold(run.events());
    const scfg = scoringConfig(cfg);
    const scores = scoreAll(reg, scfg);
    const steps = protocolSteps(approval.mode, cfg);
    const find = (name, role) => steps.filter((s) => s.name === name).reverse().map((s) => `brut/${s.id}.${[cfg.roles[role]].flat()[0]}.json`).find((f) => run.has(f) && run.readJson(f).ok);
    const f = find('revision', 'revision') ?? find('synthese', 'synthese');
    const synth = f ? {...run.readJson(f), revisee: f.includes('revision')} : null;
    const mstep = synth && steps.filter((s) => s.name === (synth.revisee ? 'revision' : 'audit')).at(-1);
    const reserves = mstep && run.has(`brut/${mstep.id}.mecanique.json`) ? run.readJson(`brut/${mstep.id}.mecanique.json`).filter((x) => x.gravite === 'majeure') : [];
    renderReport(run, {config: cfg, approval, reg, scores, global: globalIndex(reg, scores, scfg, {citesReponse: idsIn(synth?.output?.reponse_courte)}), steps, synth,
      configFigee: frozen.fige, scfg, reserves});
    log(`Rapport régénéré : ${run.path('rapport.md')}${frozen.fige ? '' : ' (configuration non figée : config actuelle utilisée, signalé dans le rapport)'}`);
    break;
  }
  case 'reparer': {
    // Fin de journal incomplète après un arrêt brutal : mise de côté (fichier séparé) puis troncature. À n'utiliser
    // qu'après accord de l'utilisateur ; rien n'est effacé.
    const run = getRun();
    let res;
    try { res = run.repairJournal(); } catch (e) { fail(e.message); }
    log(res ? `Journal réparé : ${res.octets} octets (${res.type}) mis de côté dans ${res.mis_de_cote}. Reprendre ensuite avec « resume ».`
      : 'Journal complet : rien à réparer.');
    break;
  }
  case 'status': {
    if (runId) {
      const run = getRun();
      const st = run.state();
      const done = run.events().filter((e) => e.type === 'etape.fin' && !e.etape.includes(':')).map((e) => e.etape);
      log(JSON.stringify({...st, etapes_terminees: done, appels: run.calls().length}, null, 2));
    } else {
      for (const r of listRuns()) log(`${r.id.padEnd(50)} ${r.statut ?? '—'}${r.etape ? ` (${r.etape})` : ''}`);
    }
    break;
  }
  case 'mesures': {
    // V3, étape 1 : mesures séparées recalculées hors ligne depuis brut/ (aucun appel, aucune écriture).
    const run = getRun();
    const families = Object.fromEntries(Object.entries(config.agents).map(([k, a]) => [k, {'claude-cli': 'anthropic', 'codex-cli': 'openai'}[a.adapter]]).filter(([, f]) => f));
    const brut = run.path('brut');
    const files = readdirSync(brut);
    const m = recomputeFromBrut(files, (f) => readFileSync(join(brut, f), 'utf8'), families);
    log(JSON.stringify(m, null, 2));
    break;
  }
  case 'export-mesures': {
    // Export local neutre (compatible FINOPS, sans dépendance) : lecture seule du journal, aucune écriture hors stdout.
    log(JSON.stringify(exportFinops(getRun(), config), null, 2));
    break;
  }
  case 'relais': {
    // V3, intégration A : état des relais manuels (lecture seule ; la reprise reste « resume »).
    const run = getRun();
    const dir = run.path('relais');
    const fichiers = existsSync(dir) ? readdirSync(dir) : [];
    const cles = fichiers.filter((f) => f.endsWith('.prompt.md')).map((f) => f.replace(/.prompt.md$/, ''));
    if (!cles.length) { log('aucun relais manuel dans cette exécution'); break; }
    for (const cle of cles) {
      const meta = fichiers.includes(`${cle}.meta.json`) ? JSON.parse(readFileSync(join(dir, `${cle}.meta.json`), 'utf8')) : {};
      if (!fichiers.includes(`${cle}.reponse.json`)) { log(`${cle.padEnd(32)} en attente : coller relais/${cle}.prompt.md dans ${meta.service ?? 'le service'}`); continue; }
      let verdict;
      try {
        const errs = validate(SCHEMAS[meta.role === 'revision' ? 'synthese' : meta.role], extraireJson(readFileSync(join(dir, `${cle}.reponse.json`), 'utf8')));
        verdict = errs.length ? `NON CONFORME : ${errs.slice(0, 3).join(' ; ')}` : 'conforme au schéma, prête pour « resume »';
      } catch { verdict = 'illisible (JSON attendu)'; }
      log(`${cle.padEnd(32)} réponse déposée : ${verdict}`);
    }
    break;
  }
  case 'agents': {
    const ad = buildAdapters(config);
    for (const [name, a] of Object.entries(config.agents)) {
      const avail = !a.enabled ? 'désactivé' : !ad[name] ? 'adaptateur absent' : ad[name].available?.() === false ? 'CLI introuvable' : 'disponible';
      log(`${name.padEnd(11)} ${avail.padEnd(18)} ${a.label} — ${a.model ?? 'modèle par défaut'} — ${a.cout ?? a.note ?? ''}`);
    }
    break;
  }
  case 'recherche': process.exitCode = await cliRecherche({sub: runId, id: rest[0]?.startsWith('--') ? null : rest[0] ?? null, flags, config, log}); break;
  case 'ask': process.exitCode = await v4Ask({id: runId, flags, config, log}); break;
  case 'modes': process.exitCode = v4Modes(log); break;
  case 'fournisseurs': process.exitCode = v4Fournisseurs(config, log); break;
  case 'finops-sync': process.exitCode = await v4FinopsSync({run: runId ? getRun() : null, config, log}); break;
  case 'finops-etat': process.exitCode = v4FinopsEtat(log); break;
  case 'artefacts': process.exitCode = v4Artefacts({run: getRun(), flags, log}); break;
  case 'replay': process.exitCode = v4Replay({run: getRun(), flags, log}); break;
  case 'historique': process.exitCode = v4Historique({flags, log}); break;
  case 'valider-reel': process.exitCode = await v4ValiderReel({config, flags, log}); break;
  default:
    log(`DUEL V4 — modes simple | verif | normal | complexe :
  node duel.mjs ask [<id>] --mode=<mode> --question="…" (--simulate | --reel) [--degrade] [--synthese-gpt]
  node duel.mjs modes · fournisseurs · finops-sync [<id>] · finops-etat · valider-reel [--json]
  node duel.mjs recherche …                    Deep Research V1 (désactivé par défaut)
  node duel.mjs artefacts <id> [--section=<s>] · replay <id> [--ecrire|--afficher] · historique
  (via Runner : cadrage.mode = <mode>, puis approve / run comme ci-dessous)
`);
    log(`DUEL V2 — commandes :
  node duel.mjs new <id> --question-file=<f> | --question="…"   créer une exécution (prompt initial conservé)
  node duel.mjs modele-cadrage                                    modèle de cadrage.json
  node duel.mjs check <id>                                        valider cadrage.json + garde-fou
  node duel.mjs critique <id>                                     critique indépendante du cadrage (GPT)
  node duel.mjs approve <id> [--agents=claude,gpt]                figer le brief après accord de l'utilisateur
  node duel.mjs run <id> [--simulate]                             exécution autonome (reprenable)
  node duel.mjs resume <id> [--maintenant] [--forcer-reprise]     reprendre après pause
  node duel.mjs reparer <id>                                      mettre de côté une fin de journal incomplète (après accord)
  node duel.mjs mesures <id>                                      mesures séparées des tokens, recalculées depuis brut/
  node duel.mjs export-mesures <id>                               export JSON local des mesures (provenance par valeur ; compatible FINOPS, sans dépendance)
  node duel.mjs relais <id>                                       relais manuels : prompts en attente, réponses déposées
  node duel.mjs status [<id>] · report <id> · agents`);
    if (cmd && cmd !== 'help') process.exitCode = 1;
}
