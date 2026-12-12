// DUEL V4 — les quatre modes officiels sont des STRATÉGIES explicites : un plan (participants, appels nominaux, plafond) et un
// graphe d'appels. Aucune condition de mode dans le moteur ; aucun fournisseur concret dans les stratégies (capacités seulement).
// Identifiants techniques stables : simple, verif, normal, complexe. Anciens modes quick/standard/deep : inchangés (pipeline.mjs).
import {ModeIndisponible, choisirRecherche, peut} from '../providers.mjs';
import * as P from './prompts.mjs';
import {etiquettes, fuitesIdentite, masquer, motifsIdentite} from './anonymat.mjs';
import {agregerEvaluations, ajouterContradictionsPositions} from './classement.mjs';
import {CRITERES_V4} from './schemas.mjs';
import {inventairePreuves, rapportFiabilite, verifierPreuves} from './preuves-v4.mjs';
import {analyseNouveaute, verifierProvenance} from './normal-analyse.mjs';
import {borda, comparerClassements, paquetPreuves, tracerArbitrage, verifierCritiques} from './complexe-qualite.mjs';

const ids = (...x) => x.filter(Boolean);

function agentOk(registry, nom, besoin = 'texte') {
  const p = registry[nom];
  if (!p) throw new ModeIndisponible('agent_inconnu', `agent « ${nom} » absent de la configuration`);
  if (!p.disponible) throw new ModeIndisponible('agent_indisponible', `agent « ${nom} » indisponible : ${p.raison_indisponibilite}`, ['vérifier « node duel.mjs fournisseurs »']);
  if (!p.capacites[besoin]) throw new ModeIndisponible('capacite_absente', `agent « ${nom} » sans capacité « ${besoin} »`);
  return p;
}

// Troisième IA : explicite (nom) ou « auto » ; toujours INDÉPENDANTE des autres participants (fournisseur distinct).
function resoudreRecherche(cfgMode, registry, autres, degrade, config = {}) {
  const voulu = cfgMode.participants?.recherche ?? 'auto';
  const exclus = autres.flatMap((n) => [registry[n]?.fournisseur, registry[n]?.famille]).filter(Boolean);
  const f = config.v4?.fournisseurs ?? {};
  const priorite = cfgMode.priorite_recherche ?? f.priorite_recherche ?? null;
  const categories = cfgMode.categories_autorisees ?? f.categories_autorisees ?? undefined;
  try {
    if (voulu !== 'auto') {
      // Choix explicite de l'utilisateur : toute catégorie acceptée (le budget FINOPS reste vérifié avant chaque appel).
      const p = registry[voulu];
      if (!p) throw new ModeIndisponible('agent_inconnu', `IA de recherche « ${voulu} » absente de la configuration`);
      const ex = exclus.map((x) => x.toLowerCase());
      if ([p.fournisseur, p.famille].filter(Boolean).some((x) => ex.includes(String(x).toLowerCase()))) throw new ModeIndisponible('recherche_non_independante', `« ${voulu} » n'est pas indépendante (même famille ou fournisseur qu'un autre participant)`);
      return choisirRecherche({[voulu]: p}, {exclureFournisseurs: exclus, categories: ['local', 'gratuit', 'abonnement', 'api_payant', 'inconnu']});
    }
    return choisirRecherche(registry, {exclureFournisseurs: exclus, priorite, categories});
  } catch (e) {
    if (e instanceof ModeIndisponible && degrade) return null; // dégradé explicite, étiqueté comme tel dans le plan et le rapport
    throw e;
  }
}

function plafond(cfgMode, nominal, id) {
  const max = cfgMode.maxAppels ?? nominal + 2;
  if (max < nominal) throw new ModeIndisponible('plafond_insuffisant', `v4.modes.${id}.maxAppels (${max}) inférieur au nombre nominal d'appels (${nominal})`);
  return max;
}

const lire = (rec) => rec.output;
export function collecterSources(recs) {
  const vus = new Set(), out = [];
  for (const rec of recs) {
    for (const s of rec.output?.sources ?? rec.output?.sources_retenues ?? []) {
      const k = `d|${s.url}`; if (!vus.has(k)) { vus.add(k); out.push({...s, provenance: 'declaree_par_le_modele', agent: rec.agent, verifiee_par_le_code: false}); }
    }
    for (const s of rec.sources ?? []) {
      const k = `n|${s.url}`; if (!vus.has(k)) { vus.add(k); out.push({url: s.url, titre: s.titre, extrait: s.extrait, date: s.date, provenance: 'fournisseur_de_recherche', agent: rec.agent, verifiee_par_le_code: false}); }
    }
  }
  return out;
}

export const STRATEGIES = {
  simple: {
    id: 'simple', label: 'Simple', objectif: 'deux perspectives indépendantes et une synthèse',
    planifier({config, registry}) {
      const c = config.v4?.modes?.simple ?? {};
      const p = {a: c.participants?.a ?? 'gpt', b: c.participants?.b ?? 'claude', synthese: c.participants?.synthese ?? 'gpt'};
      for (const n of new Set(Object.values(p))) agentOk(registry, n);
      return {participants: p, etapes: ['analyse.a', 'analyse.b', 'synthese'], appelsNominaux: 3, maxAppels: plafond(c, 3, 'simple'), statut_mode: 'complet', options: {}};
    },
    async executer(x) {
      const {question, plan, engine, run} = x;
      const q = question;
      const [ra, rb] = await engine.parallele([
        {id: 'analyse.a', agent: plan.participants.a, role: 'v4_reponse', prompt: P.simpleParticipant(q), web: false},
        {id: 'analyse.b', agent: plan.participants.b, role: 'v4_reponse', prompt: P.simpleParticipant(q), web: false}]);
      engine.artefact('reponses-initiales', {a: {agent: ra.agent, ...lire(ra)}, b: {agent: rb.agent, ...lire(rb)}});
      const s = await engine.appel({id: 'synthese', agent: plan.participants.synthese, role: 'v4_synthese_simple', prompt: P.simpleSynthese(q, lire(ra), lire(rb), run.id), web: false});
      engine.artefact('synthese', lire(s));
      const sources = collecterSources([ra, rb]); engine.artefact('sources', sources);
      return {synthese: lire(s), reponses: {a: lire(ra), b: lire(rb)}, sources, appels: [ra, rb, s]};
    },
  },

  verif: {
    id: 'verif', label: 'Verif', objectif: 'vérification contradictoire d\'une affirmation (pas un débat d\'opinion)',
    planifier({config, registry, options = {}}) {
      const c = config.v4?.modes?.verif ?? {};
      const p = {recherche: c.participants?.recherche ?? 'gpt', verdict: c.participants?.verdict ?? 'claude'};
      const pr = agentOk(registry, p.recherche), pv = agentOk(registry, p.verdict);
      const limites = [];
      if (!peut(pr, 'recherche_web')) {
        if (!options.degrade) throw new ModeIndisponible('recherche_absente', `« ${p.recherche} » n'a pas de recherche Internet réelle : DUEL Verif refusé (option --degrade pour une vérification sans sources externes, étiquetée comme telle)`);
        limites.push(`${p.recherche} sans recherche Internet : aucune source externe consultée par la première étape`);
      }
      if (!peut(pv, 'recherche_web')) limites.push(`${p.verdict} sans recherche Internet : le verdict repose sur le raisonnement et les connaissances du modèle, pas sur une vérification externe`);
      const synthese = Boolean(options.syntheseGpt);
      const etapes = ids('recherche', 'verdict', synthese && 'synthese');
      return {participants: {...p, ...(synthese ? {synthese: c.participants?.synthese ?? 'gpt'} : {})}, etapes, appelsNominaux: etapes.length, maxAppels: plafond(c, etapes.length, 'verif'),
        statut_mode: limites.length ? 'degrade' : 'complet', limites, options: {syntheseGpt: synthese, degrade: Boolean(options.degrade)},
        web: {recherche: peut(pr, 'recherche_web'), verdict: peut(pv, 'recherche_web')}};
    },
    async executer(x) {
      const {question, plan, engine, run} = x;
      const rech = await engine.appel({id: 'recherche', agent: plan.participants.recherche, role: 'v4_verif_recherche', prompt: P.verifRecherche(question), web: plan.web.recherche});
      engine.artefact('reponses-initiales', {recherche: {agent: rech.agent, ...lire(rech)}});
      const ver = await engine.appel({id: 'verdict', agent: plan.participants.verdict, role: 'v4_verif_verdict', prompt: P.verifVerdict(question, lire(rech), run.id, {web: plan.web.verdict}), web: plan.web.verdict});
      engine.artefact('critiques', {verdict: {agent: ver.agent, ...lire(ver)}});
      let synthese = null, appels = [rech, ver];
      if (plan.options.syntheseGpt) {
        synthese = await engine.appel({id: 'synthese', agent: plan.participants.synthese, role: 'v4_synthese_simple', prompt: P.simpleSynthese(question, lire(rech), lire(ver), run.id), web: false});
        appels.push(synthese); engine.artefact('synthese', lire(synthese));
      }
      // Contrôles déterministes (aucun appel IA) : cohérence du verdict, accessibilité des sources, extraits retrouvés, niveau de vérification.
      const cv = x.config.v4?.verif?.sources ?? {};
      const actif = cv.actif !== false && (Boolean(x.fetchImpl) || x.nature === 'reel');
      const resultats = await verifierPreuves(inventairePreuves(lire(rech), lire(ver)), {fetchImpl: x.fetchImpl ?? null, actif, max: cv.max, timeoutMs: cv.timeoutMs, maxBytes: cv.maxBytes, maxRedirects: cv.maxRedirects});
      const fiabilite = rapportFiabilite({recherche: lire(rech), verdict: lire(ver), resultats, mesureRecherche: rech.usage?.recherches_web ?? null, mesureVerdict: ver.usage?.recherches_web ?? null, plan, verificationActive: actif});
      engine.artefact('verification-sources', {resultats});
      engine.artefact('fiabilite', fiabilite);
      const sources = collecterSources([rech, ver]).map((s) => { const r = resultats.find((y) => y.url === s.url); return r ? {...s, verifiee_par_le_code: r.source === 'accessible', verification: {source: r.source, extrait: r.extrait_statut}} : s; });
      engine.artefact('sources', sources);
      return {recherche: lire(rech), verdict: lire(ver), synthese: synthese && lire(synthese), sources, fiabilite, appels};
    },
  },

  normal: {
    id: 'normal', label: 'Normal', objectif: 'trois perspectives dont une recherche documentaire indépendante, synthétisées',
    planifier({config, registry, options = {}}) {
      const c = config.v4?.modes?.normal ?? {};
      const p = {a: c.participants?.a ?? 'gpt', b: c.participants?.b ?? 'claude', synthese: c.participants?.synthese ?? 'gpt'};
      for (const n of new Set(Object.values(p))) agentOk(registry, n);
      const r = resoudreRecherche(c, registry, [p.a, p.b, p.synthese], options.degrade, config);
      const degrade = !r;
      if (r) p.recherche = r.nom;
      const etapes = degrade ? ['analyse.a', 'analyse.b', 'synthese'] : ['analyse.a', 'analyse.b', 'analyse.recherche', 'synthese'];
      return {participants: p, etapes, appelsNominaux: etapes.length, maxAppels: plafond(c, etapes.length, 'normal'), statut_mode: degrade ? 'degrade' : 'complet',
        limites: degrade ? ['MODE DÉGRADÉ : aucune IA de recherche indépendante ; ce n\'est PAS un DUEL Normal complet'] : [], options: {degrade: Boolean(options.degrade)}};
    },
    async executer(x) {
      const {question, plan, engine, run, registry} = x;
      const web = x.config.v4?.modes?.normal?.web ?? {};
      const specs = [
        {id: 'analyse.a', agent: plan.participants.a, role: 'v4_reponse', prompt: P.analyseIndependante(question, {web: Boolean(web.a), role: 'analyse'}), web: Boolean(web.a)},
        {id: 'analyse.b', agent: plan.participants.b, role: 'v4_reponse', prompt: P.analyseIndependante(question, {web: Boolean(web.b), role: 'analyse'}), web: Boolean(web.b)}];
      if (plan.participants.recherche) specs.push({id: 'analyse.recherche', agent: plan.participants.recherche, role: 'v4_reponse', prompt: P.analyseIndependante(question, {web: true, role: 'recherche'}), web: true});
      const recs = await engine.parallele(specs);
      const et = etiquettes(recs.map((r) => r.agent), `${run.id}|synthese`);
      const motif = motifsIdentite(registry);
      const contributions = et.ordre.map((ag) => { const r = recs.find((y) => y.agent === ag); return {label: et.label[ag], recherche: ag === plan.participants.recherche, contenu: masquer(lire(r), motif)}; });
      engine.artefact('reponses-initiales', Object.fromEntries(recs.map((r) => [r.id, {agent: r.agent, ...lire(r)}])));
      engine.artefact('anonymisation', {synthese: et.agent, note: 'étiquettes présentées au synthétiseur ; la troisième IA est signalée comme « recherche documentaire » sans nom'});
      // Mesures déterministes de la contribution de la troisième IA (avant la synthèse : résumé fourni au synthétiseur, sans coût d'appel).
      const sourcesRecs = collecterSources(recs);
      const analyse = plan.participants.recherche ? analyseNouveaute({contributions: {a: lire(recs.find((r) => r.id === 'analyse.a')), b: lire(recs.find((r) => r.id === 'analyse.b')),
        recherche: lire(recs.find((r) => r.id === 'analyse.recherche'))}, agents: plan.participants, sources: sourcesRecs}) : null;
      const resume = analyse ? `${analyse.sources.nouvelles}/${analyse.sources.recherche} source(s) de la recherche absentes des autres contributions ; ${analyse.complementaires} point(s) complémentaire(s), ${analyse.redondants} redondant(s) (heuristique lexicale)` : null;
      const s = await engine.appel({id: 'synthese', agent: plan.participants.synthese, role: 'v4_synthese_normale', prompt: P.syntheseNormale(question, contributions, run.id, resume), web: false});
      engine.artefact('synthese', lire(s));
      const provenance = verifierProvenance(lire(s), {labels: et.agent, sources: sourcesRecs});
      // Vérification des sources (accessibilité, extraits) : mêmes contrôles et mêmes garde-fous réseau que Verif ; aucun appel IA.
      const cv = x.config.v4?.verif?.sources ?? {};
      const actif = cv.actif !== false && (Boolean(x.fetchImpl) || x.nature === 'reel');
      const inv = sourcesRecs.filter((u) => u.extrait).map((u) => ({affirmation_id: u.agent, origine: u.provenance, url: u.url, titre: u.titre ?? '', extrait: u.extrait}));
      const resultats = await verifierPreuves(inv, {fetchImpl: x.fetchImpl ?? null, actif, max: cv.max, timeoutMs: cv.timeoutMs, maxBytes: cv.maxBytes, maxRedirects: cv.maxRedirects});
      const nb = (f) => resultats.filter(f).length;
      const fiabilite = {verification_sources: actif ? 'effectuee' : 'non_effectuee', totaux: {preuves: resultats.length, sources_accessibles: nb((r) => r.source === 'accessible'),
        extraits_retrouves: nb((r) => ['trouve', 'approx'].includes(r.extrait_statut)), extraits_absents: nb((r) => r.extrait_statut === 'absent'),
        sources_inaccessibles: nb((r) => ['inaccessible', 'refusee', 'obstacle_technique'].includes(r.source))},
        provenance: {absente: provenance.provenance_absente, anomalies: provenance.anomalies}, contradictions_sources: provenance.contradictions_sources,
        avertissement: "Indicateurs mécaniques : une source accessible et un extrait retrouvé ne démontrent pas l'affirmation ; la nouveauté mesurée n'est pas une preuve de qualité."};
      engine.artefact('verification-sources', {resultats});
      if (analyse) engine.artefact('contribution-troisieme-ia', analyse);
      engine.artefact('provenance', provenance);
      engine.artefact('fiabilite', fiabilite);
      const sources = collecterSources([...recs, s]).map((u) => { const r = resultats.find((y) => y.url === u.url); return r ? {...u, verifiee_par_le_code: r.source === 'accessible', verification: {source: r.source, extrait: r.extrait_statut}} : u; });
      engine.artefact('sources', sources);
      return {synthese: lire(s), contributions: Object.fromEntries(recs.map((r) => [r.id, lire(r)])), sources, analyse, provenance, fiabilite, appels: [...recs, s]};
    },
  },

  complexe: {
    id: 'complexe', label: 'Complexe', objectif: 'confrontation approfondie : réflexions indépendantes, critique croisée + évaluation anonymisées, arbitrage',
    planifier({config, registry, options = {}}) {
      const c = config.v4?.modes?.complexe ?? {};
      const p = {a: c.participants?.a ?? 'gpt', b: c.participants?.b ?? 'claude', arbitre: c.participants?.arbitre ?? 'gpt'};
      for (const n of new Set(Object.values(p))) agentOk(registry, n);
      const r = resoudreRecherche(c, registry, [p.a, p.b, p.arbitre], options.degrade, config);
      if (r) p.recherche = r.nom;
      const critique = c.critique !== false && (c.rounds?.critique ?? 1) > 0;
      const n = r ? 3 : 2;
      const etapes = [...Array.from({length: n}, (_, i) => `r1.${['a', 'b', 'recherche'][i]}`), ...(critique ? Array.from({length: n}, (_, i) => `r2.${['a', 'b', 'recherche'][i]}`) : []), 'arbitrage'];
      return {participants: p, etapes, appelsNominaux: etapes.length, maxAppels: plafond(c, etapes.length, 'complexe'), statut_mode: r ? 'complet' : 'degrade',
        limites: r ? [] : ['MODE DÉGRADÉ : aucune IA de recherche indépendante ; ce n\'est PAS un DUEL Complexe complet'], options: {degrade: Boolean(options.degrade), critique}};
    },
    async executer(x) {
      const {question, plan, engine, run, registry, config} = x;
      const c = config.v4?.modes?.complexe ?? {};
      const part = ['a', 'b', 'recherche'].filter((k) => plan.participants[k]).map((k) => ({cle: k, agent: plan.participants[k]}));
      const agents = part.map((p) => p.agent);
      const motif = motifsIdentite(registry);
      const r1 = await engine.parallele(part.map((p) => ({id: `r1.${p.cle}`, agent: p.agent, role: 'v4_reponse', round: 1,
        web: p.cle === 'recherche' || Boolean(c.web?.[p.cle]), prompt: P.analyseIndependante(question, {web: p.cle === 'recherche' || Boolean(c.web?.[p.cle]), role: p.cle === 'recherche' ? 'recherche' : 'analyse'})})));
      const contrib = Object.fromEntries(r1.map((r) => [r.agent, lire(r)]));
      engine.artefact('reponses-initiales', Object.fromEntries(r1.map((r) => [r.agent, {cle: r.id, ...lire(r)}])));
      // Paquet de preuves : sources des réflexions initiales vérifiées par le CODE (aucun appel IA), transmises aux évaluateurs par étiquette.
      const cvs = config.v4?.verif?.sources ?? {};
      const actifPreuves = cvs.actif !== false && (Boolean(x.fetchImpl) || x.nature === 'reel');
      const invR1 = r1.flatMap((r) => [...(lire(r).sources ?? []), ...(r.sources ?? [])].filter((u) => u?.url).map((u) => ({affirmation_id: r.agent, origine: 'r1', url: u.url, titre: u.titre ?? '', extrait: u.extrait ?? ''})));
      const preuvesR1 = await verifierPreuves(invR1, {fetchImpl: x.fetchImpl ?? null, actif: actifPreuves, max: cvs.max, timeoutMs: cvs.timeoutMs, maxBytes: cvs.maxBytes, maxRedirects: cvs.maxRedirects});
      engine.artefact('preuves-verifiees', {verification_sources: actifPreuves ? 'effectuee' : 'non_effectuee', resultats: preuvesR1});
      const anon = {round2: {}, arbitre: null, fuites_residuelles: []};
      let classement = null, critiquesParAgent = {}, positions = {}, revisions = {}, evalsBrutes = [], r2 = [];
      if (plan.options.critique) {
        const specs = part.map((p) => {
          const et = etiquettes(agents.filter((a) => a !== p.agent), `${run.id}|r2|${p.agent}`);
          anon.round2[p.agent] = et.agent;
          const autres = et.ordre.map((a) => ({label: et.label[a], contenu: masquer(contrib[a], motif)}));
          const f = fuitesIdentite(autres, motif); if (f.noms.length || f.signatures) anon.fuites_residuelles.push({destinataire: p.agent, ...f});
          const paquet = actifPreuves && preuvesR1.length ? masquer(paquetPreuves(preuvesR1, {labelDe: (ag) => et.label[ag]}), motif) : null;
          return {id: `r2.${p.cle}`, agent: p.agent, role: 'v4_critique_eval', round: 2, web: false, prompt: P.critiqueEval(question, autres, run.id, paquet), _et: et};
        });
        r2 = await engine.parallele(specs.map(({_et, ...s}) => s));
        const anomaliesLabels = [];
        evalsBrutes = r2.map((r, i) => {
          const map = anon.round2[r.agent];
          const tr = (arr) => (arr ?? []).map((e) => { const reel = map[e.cible]; if (!reel) anomaliesLabels.push(`${r.agent} : étiquette inconnue « ${e.cible} »`); return {...e, cibleReelle: reel ?? null}; });
          return {evaluateur: r.agent, evaluations: tr(lire(r).evaluations), critiques: tr(lire(r).critiques), position: lire(r).position, position_revisee: lire(r).position_revisee};
        });
        positions = Object.fromEntries(evalsBrutes.map((e) => [e.evaluateur, e.position]));
        revisions = Object.fromEntries(evalsBrutes.filter((e) => e.position === 'revisee').map((e) => [e.evaluateur, e.position_revisee]));
        for (const e of evalsBrutes) for (const cr of e.critiques) if (cr.cibleReelle) (critiquesParAgent[cr.cibleReelle] ??= []).push({erreurs: cr.erreurs, biais: cr.biais, hypotheses_fragiles: cr.hypotheses_fragiles, contre_exemples: cr.contre_exemples});
        classement = ajouterContradictionsPositions(agregerEvaluations(evalsBrutes, {contributeurs: agents, poids: c.poidsCriteres ?? undefined, ecartContradiction: c.ecartContradiction ?? 2}), positions);
        classement.anomalies.push(...anomaliesLabels);
        const critVerif = verifierCritiques(evalsBrutes, Object.fromEntries(agents.map((a) => [a, masquer(contrib[a], motif)]))); // références = textes MASQUÉS : ce que les évaluateurs ont réellement lu
        classement.critiques_verification = critVerif;
        classement.borda = borda(classement);
        classement.comparaison = comparerClassements(classement, classement.borda, {nbParticipants: agents.length});
        classement.anomalies.push(...critVerif.anomalies);
        engine.artefact('critiques-verification', critVerif);
        engine.artefact('classement-borda', {borda: classement.borda, comparaison: classement.comparaison});
        engine.artefact('positions', {initiales: Object.fromEntries(agents.map((a) => [a, contrib[a]?.reponse ?? null])), par_agent: Object.fromEntries(evalsBrutes.map((e) => [e.evaluateur, {position: e.position, position_revisee: e.position === 'revisee' ? e.position_revisee : null}]))});
        engine.artefact('critiques', {par_evaluateur: evalsBrutes.map((e) => ({evaluateur: e.evaluateur, critiques: e.critiques, position: e.position, position_revisee: e.position_revisee}))});
        engine.artefact('evaluations', {criteres: CRITERES_V4, evaluations: evalsBrutes.map((e) => ({evaluateur: e.evaluateur, evaluations: e.evaluations}))});
        engine.artefact('classement', classement);
        engine.artefact('contradictions', classement.contradictions);
      }
      // Arbitrage : TOUTES les contributions, y compris celle de l'arbitre, sont anonymisées (aucune préférence pour ses propres arguments).
      const ea = etiquettes(agents, `${run.id}|arbitre`);
      anon.arbitre = ea.agent;
      engine.artefact('anonymisation', {...anon, note: 'correspondances étiquette → agent : métadonnées internes, jamais envoyées aux modèles'});
      const items = ea.ordre.map((a) => ({label: ea.label[a], contenu: masquer(contrib[a], motif), critiques: masquer(critiquesParAgent[a] ?? [], motif), position: positions[a] === 'revisee' ? masquer(revisions[a], motif) : positions[a] ?? null}));
      const cl = classement ? classement.classement.map((l) => ({contribution: ea.label[l.contribution], rang: l.rang, score: l.score, ex_aequo: l.ex_aequo})) : null;
      const contr = classement ? classement.contradictions.map((k) => ({...k, contribution: ea.label[k.contribution]})) : [];
      const arb = await engine.appel({id: 'arbitrage', agent: plan.participants.arbitre, role: 'v4_arbitrage', round: 3, web: false, prompt: P.arbitrage(question, items, cl, contr, run.id)});
      const sortie = lire(arb);
      const fuiteArb = fuitesIdentite(items, motif); if (fuiteArb.noms.length || fuiteArb.signatures) anon.fuites_residuelles.push({destinataire: 'arbitre', ...fuiteArb});
      const trace = tracerArbitrage(sortie, {labels: ea.agent});
      engine.artefact('arbitrage-trace', trace);
      const synthese = {...sortie, arguments_retenus: sortie.arguments_retenus.map((a) => ({...a, origine_reelle: ea.agent[a.origine] ?? null})), trace};
      engine.artefact('synthese', synthese);
      const sources = collecterSources([...r1, arb]); engine.artefact('sources', sources);
      return {synthese, classement, contradictions: classement?.contradictions ?? [], sources, anonymisation: anon, preuves_r1: preuvesR1, positions: classement ? {par_agent: Object.fromEntries(evalsBrutes.map((e) => [e.evaluateur, {position: e.position, position_revisee: e.position === 'revisee' ? e.position_revisee : null}]))} : null, appels: [...r1, ...r2, arb]};
    },
  },
};

export const MODES_INFO = Object.values(STRATEGIES).map((s) => ({id: s.id, label: s.label, objectif: s.objectif}));
