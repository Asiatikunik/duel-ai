// Commandes `duel.mjs recherche …` (Deep Research V1). Désactivé par défaut : config.v4.recherche.enabled.
import {readFileSync} from 'node:fs';
import {buildAdapters} from '../adapters/index.mjs';
import {Ledger} from '../finops/ledger.mjs';
import {creerTransport} from '../finops/transport.mjs';
import {ID_RE, Run, listRuns} from '../store.mjs';
import {LIBELLES_STATUT, PROFILS} from './contrats.mjs';
import {historiqueMesure, registreCapacites} from './capacites.mjs';
import {RechercheRefusee, approuverPlan, charger, demanderAnnulation, ecrireRapport, ecrireVue, etatRecherche, executer, preparer} from './orchestrateur.mjs';
import {adaptateursSimules, fetchSimule} from './simulation.mjs';

const USAGE = `Deep Research V1 (désactivé par défaut : config.v4.recherche.enabled) :
  node duel.mjs recherche plan <id> --question="…" | --question-file=<f> [--profil=light|standard|deep|intensive] (--simulate | --reel)
  node duel.mjs recherche lancer <id> (--simulate | --reel)        approuve le plan affiché puis exécute
  node duel.mjs recherche ask [<id>] --question="…" (--simulate | --reel)   les deux sans pause
  node duel.mjs recherche reprendre <id> (--simulate | --reel) [--maintenant]
  node duel.mjs recherche annuler <id> · statut [<id>] · rapport <id> · capacites`;

export function afficherPlan(plan, log) {
  log(`\nPlan v1 — coordinateur : ${plan.coordinateur} — profil : ${plan.profil}\nObjectif : ${plan.objectif}\nPérimètre : ${plan.perimetre}`);
  for (const s of plan.sous_questions) log(`  ${s.id}  ${s.texte}`);
  log(`Missions de la vague 1 :`);
  for (const m of plan.missions) log(`  ${m.id}  [${m.specialisation}] ${m.question}`);
  for (const m of plan.missions_refusees ?? []) log(`  (refusée : ${m.raison}) ${m.question}`);
  const b = plan.budget;
  log(`Budget maximal : ${b.maxAppels} appels (${b.maxAppelsParFournisseur} par fournisseur), ${b.maxMissions} missions, ${b.maxVagues} vagues, ${b.maxTokensNeufs} tokens, ${b.maxDureeMin} min, 0 USD.`);
  log(`Critères d'arrêt : ${plan.criteres_arret.join(' ; ') || '—'}\nRisques et limites : ${plan.risques.join(' ; ') || '—'}`);
}

async function lancer(run, {flags, log, planSeul = false}) {
  if (!flags.simulate && !flags.reel) throw new RechercheRefusee('préciser --simulate, ou --reel (consomme les quotas des abonnements)');
  const {config} = charger(run);
  const adapters = flags.simulate ? adaptateursSimules(config) : buildAdapters(config);
  let engine = null;
  const stop = () => { demanderAnnulation(run); engine?.abort(); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  const res = await executer(run, {adapters, ledger: new Ledger(), transport: creerTransport(config), log, planSeul, maintenant: Boolean(flags.maintenant),
    fetchImpl: flags.simulate ? fetchSimule : null, onEngine: (e) => { engine = e; }});
  process.off('SIGINT', stop); process.off('SIGTERM', stop);
  if (res.statut === 'plan-pret') {
    afficherPlan(res.plan, log);
    log(`\nRien d'autre n'a été exécuté. Après lecture : node duel.mjs recherche lancer ${run.id} ${flags.simulate ? '--simulate' : '--reel'}`);
    return 0;
  }
  log(`\nStatut : ${res.statut}${res.raison ? ` — ${res.raison}` : ''}${res.retryAt ? ` (reprise possible après ${res.retryAt})` : ''}`);
  if (run.has('rapport.md')) log(`Rapport : ${run.path('rapport.md')}\nExport JSON : ${run.path('resultat.json')}\nSuivi : ${run.path('vue.html')}`);
  return res.statut.startsWith('termine') ? 0 : 2;
}

export async function cliRecherche({sub, id, flags, config, log}) {
  const ouvrir = (x) => {
    if (!ID_RE.test(x)) throw new RechercheRefusee(`identifiant invalide : « ${x} » (3 caractères au moins : minuscules, chiffres, tirets)`);
    return new Run(x);
  };
  const existant = () => {
    if (!id) throw new RechercheRefusee('identifiant d\'exécution manquant');
    const r = ouvrir(id);
    if (!r.exists()) throw new RechercheRefusee(`exécution introuvable : ${id}`);
    return r;
  };
  const nouveau = () => {
    const q = flags['question-file'] ? readFileSync(flags['question-file'], 'utf8') : flags.question;
    if (!q || q === true) throw new RechercheRefusee('question manquante (--question="…" ou --question-file=<f>)');
    const run = ouvrir(id ?? `r-${Date.now().toString(36)}`);
    if (run.exists()) throw new RechercheRefusee(`l'exécution ${run.id} existe déjà`);
    if (!flags.simulate && !flags.reel) throw new RechercheRefusee('préciser --simulate ou --reel');
    preparer(run, {question: q, config, profil: typeof flags.profil === 'string' ? flags.profil : null});
    log(`Recherche ${run.id}${flags.simulate ? ' (SIMULATION : aucun appel réel)' : ''}`);
    return run;
  };
  try {
    switch (sub) {
      case 'plan': return await lancer(nouveau(), {flags, log, planSeul: true});
      case 'ask': {
        const run = nouveau();
        const code = await lancer(run, {flags, log, planSeul: true});
        if (run.state().statut !== 'plan-pret') return code;
        approuverPlan(run);
        return await lancer(run, {flags, log});
      }
      case 'lancer': { const run = existant(); if (!charger(run).approbation.sha256_plan) approuverPlan(run); return await lancer(run, {flags, log}); }
      case 'reprendre': { const run = existant(); return await lancer(run, {flags, log, planSeul: !charger(run).approbation.sha256_plan}); }
      case 'annuler': { demanderAnnulation(existant()); log('Annulation demandée : plus aucun appel ne sera lancé.'); return 0; }
      case 'rapport': { const run = existant(); ecrireRapport(run); ecrireVue(run); log(`Rapport régénéré sans appel : ${run.path('rapport.md')}`); return 0; }
      case 'statut': {
        if (!id) { for (const r of listRuns().filter((x) => x.moteur === 'recherche')) log(`${r.id.padEnd(30)} ${r.statut}`); return 0; }
        const e = etatRecherche(existant());
        log(`${e.runId} : ${e.statut}${e.arret ? ` (${e.arret.code} : ${e.arret.raison})` : ''}`);
        for (const v of e.vagues) for (const m of v.missions) log(`  vague ${v.vague} ${m.id} ${m.etat.padEnd(11)} ${m.agent ?? '-'}  ${m.question}`);
        log(`Sources : ${e.reg.stats.sources} (${e.reg.stats.sources_accessibles} lues) · affirmations : ${Object.entries(e.reg.stats.par_statut).map(([k, n]) => `${LIBELLES_STATUT[k] ?? k} ${n}`).join(', ') || 'aucune'}`);
        log(`Consommation : ${e.consommation.appels}/${e.limites.maxAppels} appels, ${e.consommation.tokens_neufs} tokens, ${e.consommation.duree_min}/${e.limites.maxDureeMin} min`);
        return 0;
      }
      case 'capacites': {
        const reg = registreCapacites(config, buildAdapters(config), {historique: historiqueMesure()});
        for (const p of Object.values(reg)) {
          const h = p.historique;
          log(`${p.nom.padEnd(16)} ${(p.eligible ? 'éligible' : `exclu : ${p.raison_ineligibilite}`).padEnd(52)} web ${p.capacites.recherche_web ? 'oui' : 'non'} · pages ${p.lecture_pages ? 'oui' : 'non'} · ${p.categorie}`
            + (h ? ` · mesuré : ${h.appels} appels, ${h.echecs} échecs, ${h.quotas} quotas, médiane ${h.duree_mediane_s ?? '?'} s` : ' · aucune mesure'));
        }
        log(`Profils : ${Object.keys(PROFILS).join(', ')}`);
        return 0;
      }
      default: log(USAGE); return sub ? 1 : 0;
    }
  } catch (e) {
    if (e instanceof RechercheRefusee) { log(`REFUSÉ : ${e.message}`); return 3; }
    throw e;
  }
}
