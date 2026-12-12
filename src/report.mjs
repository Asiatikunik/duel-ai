// Rapport lisible (rapport.md), dossier approfondi (dossier.md) et mesures (mesures.json).
import {isFactual, proofStatus} from './registry.mjs';
import {LOGIC_CATEGORIES} from './schemas.mjs';
import {DEFAULT_SCORING, objectionStates, sourceQualification} from './scoring.mjs';
import {addUsage} from './usage.mjs';
import {renderClassement, renderEvaluations} from './classement.mjs';

const DIAG = {etayee: 'étayée', preuve_insuffisante: 'preuve insuffisante', obstacle_technique: 'obstacle technique', contredite: 'contredite (objection démontrée)',
  contestee: 'contestée (non tranchée)', premisse_invalide: 'prémisse invalide'};
const ETAT = {demontree: 'démontrée', reconnue: 'erreur reconnue', contestee: 'contestée (preuve authentique)', non_tranchee: 'non tranchée (preuve authentique, sans réponse)',
  non_demontree: 'non démontrée', acceptee_non_demontree: 'acceptée, non démontrée', rejetee_non_demontree: 'rejetée, non démontrée',
  refutee: 'invalidée (contre-preuve introuvable)', resolue: 'résolue', version_anterieure: 'vise une version antérieure', en_attente: 'en attente de vérification', doute: 'doute'};
const ICON = {trouve: '✓', approx: '≈', absent: '✗', inaccessible: '✗', non_verifiable: '⊘', obstacle: '⊘'};

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
const short = (s, n = 140) => { const t = esc(s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export function measures(run, reg) {
  const ev = run.events();
  const calls = ev.filter((e) => e.type === 'appel');
  const byAgent = {};
  for (const c of calls) {
    const a = (byAgent[c.agent] ??= {appels: 0, echecs: 0, duree_s: 0, entree: 0, sortie: 0, recherches_web: 0, modeles: new Set(), cout_indicatif_usd: 0});
    a.appels += 1;
    if (!c.ok) a.echecs += 1;
    a.duree_s += c.durationSec ?? 0;
    addUsage(a, c.usage);
    a.cout_indicatif_usd += c.usage?.cout_indicatif_usd ?? 0;
    if (c.modele) a.modeles.add(c.modele);
  }
  for (const a of Object.values(byAgent)) { a.modeles = [...a.modeles]; a.duree_s = Math.round(a.duree_s); a.cout_indicatif_usd = Math.round(a.cout_indicatif_usd * 100) / 100; }
  const contrib = {};
  const inc = (ag, k, n = 1) => { (contrib[ag] ??= {contributions: 0, porteuses: 0, retirees: 0, sources_apportees: 0, objections_emises: 0,
    objections_acceptees_par_la_cible: 0, objections_rejetees_par_la_cible: 0, confirmations: 0, corrections_faites: 0})[k] += n; };
  for (const c of Object.values(reg.contributions)) {
    inc(c.agent, 'contributions');
    if (c.porteuse) inc(c.agent, 'porteuses');
    if (c.statut === 'retiree') inc(c.agent, 'retirees');
    for (const v of c.versions.slice(1)) inc(v.agent, 'corrections_faites');
  }
  for (const s of Object.values(reg.sources)) inc(s.agent, 'sources_apportees');
  for (const o of Object.values(reg.objections)) {
    inc(o.agent, 'objections_emises');
    if (['acceptee', 'partielle'].includes(o.statut)) inc(o.agent, 'objections_acceptees_par_la_cible');
    if (o.statut === 'rejetee') inc(o.agent, 'objections_rejetees_par_la_cible');
  }
  for (const k of Object.values(reg.confirmations)) inc(k.agent, 'confirmations');
  const t0 = ev.find((e) => e.type === 'execution.debut')?.at;
  const t1 = ev.findLast((e) => e.type === 'etape.fin')?.at;
  // Parallélisation (mesurée à partir des horodatages d'appel) : durée « murale » d'une étape (du premier départ à la dernière fin)
  // contre cumul des durées de ses appels. Le gain n'existe que pour les étapes à plusieurs appels simultanés.
  const parEtape = {};
  for (const c of calls.filter((x) => x.startedAt && Number.isFinite(x.durationSec))) (parEtape[c.etape] ??= []).push(c);
  const parallelisme = Object.entries(parEtape).filter(([, l]) => l.length > 1).map(([etape, l]) => {
    const deb = Math.min(...l.map((c) => Date.parse(c.startedAt)));
    const fin = Math.max(...l.map((c) => Date.parse(c.startedAt) + c.durationSec * 1000));
    const cumul = l.reduce((a, c) => a + c.durationSec, 0);
    const mur = (fin - deb) / 1000;
    return {etape, appels: l.length, mur_s: Math.round(mur * 10) / 10, cumul_s: Math.round(cumul * 10) / 10, gain_s: Math.round((cumul - mur) * 10) / 10};
  });
  // Reprises et appels répétés (aucune nouvelle tentative automatique : toute répétition vient d'une reprise manuelle).
  const vus = {};
  for (const c of calls) vus[`${c.etape}.${c.agent}`] = (vus[`${c.etape}.${c.agent}`] ?? 0) + 1;
  const repetes = Object.values(vus).reduce((a, n) => a + Math.max(0, n - 1), 0);
  return {duree_totale_s: t0 && t1 ? Math.round((new Date(t1) - new Date(t0)) / 1000) : null, appels: calls.length, par_agent: byAgent, contributions: contrib,
    parallelisme, reprises: ev.filter((e) => e.type === 'execution.reprise').length, appels_repetes: repetes,
    erreurs_par_nature: calls.filter((c) => !c.ok).reduce((a, c) => ({...a, [c.errorKind ?? 'inconnue']: (a[c.errorKind ?? 'inconnue'] ?? 0) + 1}), {}),
    sources: Object.keys(reg.sources).length, verifications: summarizeVerif(reg), rejets: reg.rejets.length};
}

function summarizeVerif(reg) {
  const out = {};
  for (const p of Object.values(reg.preuves)) {
    const k = p.verification?.extrait ?? 'non verifie';
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

const EVAL_LABEL = {
  idee: (e) => `faisabilité : ${e?.faisabilite ?? '—'} ; intérêt : ${e?.interet ?? '—'}`,
  recommandation: (e) => `pertinence : ${e?.pertinence ?? '—'} ; faisabilité : ${e?.faisabilite ?? '—'}`,
  hypothese: (e) => `à valider par : ${e?.conditions_validation ?? '—'}`,
  prevision: (e) => `probabilité estimée : ${e?.probabilite ?? '—'} % ; horizon : ${e?.horizon ?? '—'}`,
  opinion: () => 'opinion attribuée, subjective (pas de note de vérité)',
};

// Premier signal (expérimental) d'anti-régression intellectuelle : retrait ou correction en réponse à une objection
// factuelle sans contre-preuve authentique (les erreurs de raisonnement reconnues n'en ont pas besoin).
export function suspiciousAbandons(reg) {
  const authentic = (o) => o.preuves.some((pid) => ['trouve', 'approx'].includes(reg.preuves[pid].verification?.extrait)
    && reg.sources[reg.preuves[pid].source].verification?.statut === 'accessible');
  return Object.values(reg.contributions).flatMap((c) => {
    const causes = [...(c.statut === 'retiree' && c.retrait?.objection ? [[c.retrait.objection, 'retirée']] : []),
      ...c.versions.filter((v) => v.objection).map((v) => [v.objection, `corrigée (v${v.v})`])];
    return causes.filter(([oid]) => !authentic(reg.objections[oid]) && !LOGIC_CATEGORIES.includes(reg.objections[oid].categorie))
      .map(([oid, quoi]) => ({contribution: c.id, agent: c.agent, quoi, objection: oid, par: reg.objections[oid].agent}));
  });
}

export function renderReport(run, {config, approval, reg, scores, global, steps, synth, nature, configFigee = true, scfg = DEFAULT_SCORING, reserves = []}) {
  const m = measures(run, reg);
  const ostates = objectionStates(reg, scfg);
  const debut = run.events().find((e) => e.type === 'execution.debut');
  nature ??= debut?.nature ?? 'reel';
  run.writeJson('mesures.json', m);
  const q = run.read('prompt-initial.md').trim();
  const cad = run.readJson('cadrage.json');
  const active = Object.values(reg.contributions);
  const porteuses = active.filter((c) => c.porteuse);
  const st = (c) => {
    if (c.statut === 'retiree') return 'retirée';
    const open = c.objections.map((o) => reg.objections[o]).filter((o) => o.force !== 'doute' && ['ouverte', 'rejetee'].includes(o.statut));
    if (open.some((o) => o.statut === 'rejetee')) return 'désaccord persistant';
    if (open.length) return 'contestée';
    if (c.versions.length > 1) return 'corrigée';
    if (c.confirmations.length) return 'confirmée';
    return 'non contestée';
  };
  const scoreCell = (c) => {
    const s = scores[c.id];
    if (c.statut === 'retiree') return '—';
    if (isFactual(c)) return `**${s?.score ?? '—'}** (${s?.tranche ?? '—'})`;
    return `${EVAL_LABEL[c.type]?.(c.evaluation) ?? '—'}${s?.premisses != null ? ` ; prémisse la plus faible ${s.premisse_faible} : ${s.premisses}` : ''}`;
  };
  const agentsLine = Object.entries(m.par_agent).map(([ag, a]) => `${ag} : ${a.modeles.join(', ') || '—'}`).join(' · ');
  const L = [];
  const clas = run.has('classement.json') ? run.readJson('classement.json') : null;
  L.push(`# DUEL — ${short(cad.problematique, 120)}`, '');
  if (nature === 'simulation') L.push('> **SIMULATION** : agents et réseau simulés. Aucun contenu de ce rapport ne provient d\'une IA réelle.', '');
  if (clas?.degrade) L.push('> **ÉVALUATION COMPARATIVE DÉGRADÉE** : ce rapport ne repose pas sur une confrontation complète des réponses (voir la section « Classement des réponses »).', '');
  if (!configFigee) L.push('> **Configuration non figée** (exécution antérieure au gel) : notes recalculées avec la configuration actuelle.', '');
  if (reserves.length) {
    L.push(`> **TERMINÉ AVEC RÉSERVES** : la synthèse${synth?.revisee ? ' corrigée' : ''} présente encore ${reserves.length} signalement(s) majeur(s) des contrôles du code :`,
      ...reserves.map((x) => `> - ${x.description}`), '> Lire la réponse avec prudence ; voir « Audit de fidélité ».', '');
  }
  L.push(`> Exécution \`${run.id}\` · mode **${approval.mode}** · ${agentsLine}`, '>', `> Question initiale : « ${short(q, 400)} »`, '');
  if (!synth) L.push('**Aucune synthèse disponible** (exécution interrompue ?).', '');
  else {
    L.push('## Réponse', '', synth.output.reponse_courte.trim(), '');
    L.push(`*Synthèse : ${synth.agent} (${synth.modele})${synth.revisee ? ', corrigée après l\'audit de fidélité' : ''}. Dossier approfondi : [dossier.md](dossier.md).*`, '');
  }
  L.push('## Solidité', '');
  L.push('> Indices **expérimentaux et non calibrés** : niveaux de preuve et plafonds calculés par le code à partir des sources vérifiées et des objections. Ce ne sont pas des probabilités de vérité.', '');
  L.push('| Indicateur | Valeur | Ce qu\'il mesure |', '| --- | --- | --- |');
  const rp = global.reponse_principale;
  L.push(`| 1. Solidité de la réponse principale | ${global.indice != null ? `**${global.indice}/100** (${global.tranche})` : '— (aucune affirmation factuelle porteuse)'} | toutes les affirmations factuelles porteuses${rp?.ajoutees_par_la_synthese?.length ? ` + ${rp.ajoutees_par_la_synthese.join(', ')} (citées par la réponse courte)` : ''} ; le synthétiseur ne peut pas en retirer |`);
  L.push(`| 2. Solidité globale du dossier | ${global.dossier ? `**${global.dossier.indice}/100** (${global.dossier.tranche})` : '—'} | toutes les affirmations factuelles actives (${global.dossier?.nb ?? 0}) |`);
  L.push(`| 3. Couverture documentaire | ${global.couverture ? `${global.couverture.verifiees}/${global.couverture.total} (${global.couverture.part} %)` : '—'} | porteuses factuelles dont une citation est retrouvée sur la page |`);
  L.push(`| 4. Vérifiabilité technique | ${global.verifiabilite ? `${global.verifiabilite.n}/${global.verifiabilite.total} (${global.verifiabilite.part} %)` : '—'} | preuves actives dont la page a pu être lue, quoi qu'elle prouve |`);
  L.push(`| Maillon critique le plus faible | ${global.maillon_faible ? `${global.maillon_faible.id} : ${global.maillon_faible.score}/100 — ${short(reg.contributions[global.maillon_faible.id].texte, 90)}` : '—'} | |`);
  L.push(`| Désaccords porteurs ouverts | ${global.desaccords_porteurs.length ? global.desaccords_porteurs.join(', ') : 'aucun'} | |`);
  L.push(`| Méthode | ${esc(global.explication)} | |`, '');
  L.push('## Affirmations importantes', '');
  L.push('| Id | Type | Contribution | Apportée par | Solidité / évaluation | Diagnostic | Statut | Preuves (version courante) |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const c of porteuses) {
    const pv = c.preuves.map((pid) => reg.preuves[pid]).filter((p) => p.version === c.versions.length)
      .map((p) => { const e = proofStatus(reg, c, p).etat; return `${p.source}${ICON[p.verification?.extrait] ?? '?'}${e === 'active' ? '' : ` (${e})`}`; }).join(' ');
    const old = c.preuves.length - c.preuves.filter((pid) => reg.preuves[pid].version === c.versions.length).length;
    L.push(`| ${c.id} | ${c.type} | ${short(c.texte)} | ${c.agent}${c.confirmations.length ? ` (+ ${[...new Set(c.confirmations.map((k) => reg.confirmations[k].agent))].join(', ')})` : ''} | ${scoreCell(c)} | ${DIAG[scores[c.id]?.diagnostic] ?? '—'} | ${st(c)}${c.versions.length > 1 ? ` (v${c.versions.length})` : ''} | ${pv || '—'}${old ? ` · ${old} inactive(s)` : ''} |`);
  }
  L.push('', 'Preuves : ✓ citation retrouvée sur la page, ≈ retrouvée en partie, ✗ citation introuvable ou page introuvable, ⊘ obstacle technique (robots bloqués, PDF, délai, page vide ou anti-robot), ? non vérifiée. « inactive » : preuve d\'une version antérieure, conservée dans le dossier. Non comptées : « provisoire » (ancienne citation re-citée après correction, pertinence non contrôlée par un autre agent), « incompatible » (porte les valeurs de l\'ancienne version), « non_pertinente » (écartée par un contrôle contradictoire).',
    'Diagnostic : « contredite » = objection démontrée ; « contestée » = contre-preuve authentique dont la pertinence n\'est pas établie (désaccord tracé, sans effet sur la note) ; « preuve insuffisante » = pas de citation retrouvée ou source faible ; « obstacle technique » = vérification impossible, ni confirmée ni infirmée.', '');
  if (reg.doublons?.length) {
    L.push('**Doublons** (contributions d\'origine conservées ; un groupe ne compte une fois dans les indices que si un autre agent a confirmé l\'équivalence) :', '');
    for (const g of reg.doublons) {
      L.push(`- ${g.id} : ${g.ids.map((i) => `${i} (${reg.contributions[i].agent})`).join(' = ')} — proposé par ${g.agent} : ${short(g.justification, 200)} — `
        + (g.confirme ? `**confirmé** par ${g.confirmations.map((k) => k.agent).join(', ')}` : 'proposé seulement, **sans effet sur les indices**'));
    }
    L.push('');
  }
  const disagreements = Object.values(reg.objections).filter((o) => o.force !== 'doute' && ['ouverte', 'rejetee'].includes(o.statut) && reg.contributions[o.cible]?.statut !== 'retiree');
  L.push('## Désaccords et objections non résolues', '');
  if (!disagreements.length) L.push('Aucun.', '');
  for (const o of disagreements) {
    L.push(`- **${o.id}** (${o.force}, ${o.categorie}) de **${o.agent}** contre ${o.cible} (${reg.contributions[o.cible].agent}) : ${short(o.argument, 400)}`
      + `${o.reponse ? `\n  - Réponse de ${o.reponse.agent} (${o.reponse.decision}) : ${short(o.reponse.justification, 400)}` : '\n  - Sans réponse.'}`);
  }
  L.push('');
  // Traçabilité des objections (§6) : une objection ne pèse que si elle est démontrée ou documentée ; les objections
  // invalidées servent à évaluer les agents critiques.
  const objs = Object.values(reg.objections);
  if (objs.length) {
    L.push('## Objections : état et effet sur la note', '');
    L.push('| Objection | De | Contre | Force · catégorie | Réponse de l\'auteur | État | Effet |', '| --- | --- | --- | --- | --- | --- | --- |');
    for (const o of objs) {
      const s = ostates[o.id];
      const eff = s.effet?.plafond != null ? `plafond ${s.effet.plafond}` : s.effet?.penalite ? `−${s.effet.penalite}` : 'aucun';
      L.push(`| ${o.id} | ${o.agent} | ${o.cible} | ${o.force} · ${o.categorie} | ${o.reponse?.decision ?? '—'} | ${ETAT[s.etat] ?? s.etat} | ${eff} |`);
    }
    const critics = {};
    for (const o of objs) {
      const k = (critics[o.agent] ??= {emises: 0, demontrees: 0, documentees: 0, non_demontrees: 0, invalidees: 0, resolues: 0, doutes: 0});
      const e = ostates[o.id].etat;
      k.emises += 1;
      if (['demontree', 'reconnue'].includes(e)) k.demontrees += 1;
      else if (['contestee', 'non_tranchee'].includes(e)) k.documentees += 1;
      else if (e === 'refutee') k.invalidees += 1;
      else if (e === 'resolue') k.resolues += 1;
      else if (e === 'doute') k.doutes += 1;
      else k.non_demontrees += 1;
    }
    L.push('', 'Bilan des agents critiques (objections et attaques Red Team émises) :', '', '| Agent | Émises | Démontrées | Documentées, non tranchées | Résolues par l\'auteur | Non démontrées | Invalidées par la vérification | Doutes |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const [ag, k] of Object.entries(critics)) L.push(`| ${ag} | ${k.emises} | ${k.demontrees} | ${k.documentees} | ${k.resolues} | ${k.non_demontrees} | ${k.invalidees} | ${k.doutes} |`);
    L.push('');
  }
  // Red Team (DUEL-010) : apports identifiés et tracés.
  const alts = Object.values(reg.contributions).filter((c) => c.etape?.startsWith('redteam') && c.type === 'hypothese');
  const rems = Object.values(reg.remarques ?? {});
  if (alts.length || rems.length) {
    const dossierTxt = synth?.output?.dossier ?? '';
    L.push('## Red Team : apports tracés', '');
    for (const c of alts) L.push(`- ${c.id} (conclusion alternative, hypothèse non notée, ${c.agent}) : ${short(c.texte, 300)} — ${dossierTxt.includes(c.id) ? 'traitée dans le dossier' : '**non traitée dans le dossier**'}`);
    for (const r of rems) L.push(`- ${r.id} (${r.nature === 'erreur_commune' ? 'erreur commune possible' : 'angle mort'}, ${r.agent}) : ${short(r.texte, 300)} — ${dossierTxt.includes(r.id) ? 'traitée dans le dossier' : '**non traitée dans le dossier**'}`);
    L.push('');
  }
  // Premier signal, expérimental, de l'anti-régression INTELLECTUELLE (à ne pas confondre avec les tests de
  // non-régression logicielle) : une contribution retirée ou corrigée en réponse à une objection non démontrée
  // ou invalidée a peut-être été abandonnée à tort.
  const abandons = suspiciousAbandons(reg).map((a) => `- ${a.contribution} (${a.agent}) ${a.quoi} après ${a.objection} (${a.par}), objection sans contre-preuve authentique : vérifier que l'idée n'a pas été abandonnée à tort.`);
  if (abandons.length) L.push('## Abandons à vérifier (signal expérimental d\'anti-régression intellectuelle)', '', ...abandons, '');
  L.push('## Traçabilité par IA', '');
  const agents = Object.keys(m.contributions);
  L.push(`| | ${agents.join(' | ')} |`, `| --- | ${agents.map(() => '---').join(' | ')} |`);
  const rows = [['contributions', 'contributions'], ['dont porteuses', 'porteuses'], ['retirées', 'retirees'], ['sources apportées', 'sources_apportees'],
    ['objections émises', 'objections_emises'], ['… acceptées par la cible', 'objections_acceptees_par_la_cible'], ['… rejetées par la cible', 'objections_rejetees_par_la_cible'],
    ['confirmations indépendantes', 'confirmations'], ['corrections faites', 'corrections_faites']];
  for (const [label, k] of rows) L.push(`| ${label} | ${agents.map((a) => m.contributions[a][k]).join(' | ')} |`);
  L.push('');
  const auditStep = steps.filter((s) => s.name === 'audit').at(-1);
  if (auditStep) {
    const ag = [config.roles.audit].flat()[0];
    const f = `brut/${auditStep.id}.${ag}.json`;
    const a = run.has(f) ? run.readJson(f).output : null;
    const mech = run.has(`brut/${auditStep.id}.mecanique.json`) ? run.readJson(`brut/${auditStep.id}.mecanique.json`) : [];
    L.push('## Audit de fidélité', '');
    if (a) {
      L.push(`Auditeur : ${ag}. Verdict : **${a.conforme ? 'conforme' : 'corrections demandées'}**.`);
      for (const p of a.problemes) L.push(`- [${p.gravite}] ${p.type} : ${short(p.description, 300)}${p.ids.length ? ` (${p.ids.join(', ')})` : ''}`);
    }
    for (const f2 of mech) L.push(`- [${f2.gravite}] contrôle du code : ${f2.description}`);
    const rev = steps.filter((s) => s.name === 'revision').at(-1);
    const revMech = rev && run.has(`brut/${rev.id}.mecanique.json`) ? run.readJson(`brut/${rev.id}.mecanique.json`) : null;
    if (synth?.revisee) L.push('', `Synthèse corrigée par ${synth.agent}. Contrôles du code après correction : ${revMech?.length ? revMech.map((x) => x.description).join(' ; ') : 'aucun signalement'}. La version corrigée n'est pas réauditée par Claude (limite du POC).`);
    L.push('');
  }
  if (clas) L.push(...renderClassement(clas));
  else if (run.has('evaluations.json')) L.push(...renderEvaluations(run.readJson('evaluations.json')));
  L.push('## Mesures', '');
  L.push(`Durée : ${m.duree_totale_s != null ? `${Math.round(m.duree_totale_s / 60)} min` : '—'} · appels : ${m.appels} · sources : ${m.sources} · vérification des citations : ${Object.entries(m.verifications).map(([k, v]) => `${k} ${v}`).join(', ') || '—'} · éléments rejetés par le code : ${m.rejets}`, '');
  const fmt = (v) => (v ?? 0).toLocaleString('fr-FR');
  L.push('| Agent | Modèles | Appels (échecs) | Durée | Entrée neuve | Cache lu / écrit | Sortie (dont raisonnement) | Prompts estimés | Recherches web |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const [ag, a] of Object.entries(m.par_agent)) {
    L.push(`| ${ag} | ${a.modeles.join(', ')} | ${a.appels} (${a.echecs}) | ${Math.round(a.duree_s / 60)} min | ${fmt(a.entree_neuve)} | ${fmt(a.cache_lu)} / ${fmt(a.cache_ecrit)} | ${fmt(a.sortie)} (${fmt(a.raisonnement)}) | ${fmt(a.prompt_estime)} | ${a.recherches_web} |`);
  }
  if (m.parallelisme.length) {
    L.push('', `Parallélisation (horodatages d'appel, mesurés) : ${m.parallelisme.map((p) => `${p.etape} : ${p.appels} appels, ${p.mur_s} s au mur pour ${p.cumul_s} s cumulées (gain ${p.gain_s} s)`).join(' ; ')}${nature === 'simulation' ? ' — simulation : durées sans valeur.' : '.'}`);
  }
  if (m.reprises || m.appels_repetes || Object.keys(m.erreurs_par_nature).length) {
    L.push('', `Fiabilité : ${m.reprises} reprise(s), ${m.appels_repetes} appel(s) répété(s) après reprise, erreurs par nature : ${JSON.stringify(m.erreurs_par_nature)}.`);
  }
  L.push('', 'Entrée neuve : tokens d\x27entrée hors cache. « Prompts estimés » : taille des prompts envoyés par l\x27orchestrateur (caractères ÷ 4) ; le reste de l\x27entrée vient des pages lues, des résultats d\x27outils et du contexte relu à chaque tour.');
  const env = debut?.environnement;
  if (env) {
    const reprises = run.events().filter((e) => e.type === 'execution.reprise');
    L.push('', `Environnement : Node ${env.node} (${env.plateforme}) · moteur ${env.git ? `${env.git.commit.slice(0, 7)}${env.git.modifie ? ' (modifié)' : ''}` : '—'}, empreinte ${env.sha256_moteur.slice(0, 12)}`
      + ` · CLI : ${Object.entries(env.cli).map(([k, v]) => `${k} ${v ?? '—'}`).join(', ')} · config ${approval.version_config ?? '—'} (${configFigee ? 'figée' : 'non figée'})`
      + `${reprises.length ? ` · ${reprises.length} reprise(s)${reprises.some((e) => e.moteur_modifie) ? ', **moteur modifié entre deux reprises**' : ''}` : ''}.`);
  }
  L.push('', 'Coût : abonnements existants uniquement (aucune clé API). Le « coût indicatif » éventuel de `mesures.json` est un équivalent au prix catalogue, pas une facture.', '');
  L.push('## Fichiers', '', '- `dossier.md` : dossier approfondi de la synthèse', '- `registre.json` : registre complet (contributions, versions, sources, preuves, objections, notes et règles appliquées)',
    '- `evenements.jsonl` : journal en ajout seul', '- `brut/` : prompts envoyés et réponses originales intégrales', '- `cadrage.json`, `brief.md`, `prompt-initial.md`, `mesures.json`', '');
  run.write('rapport.md', L.join('\n'));

  const D = [`# Dossier — ${cad.problematique}`, ''];
  if (synth) {
    D.push(synth.output.dossier.trim(), '');
    if (synth.output.desaccords_persistants.length) D.push('## Désaccords persistants (déclarés par le synthétiseur)', '', ...synth.output.desaccords_persistants.map((x) => `- ${x}`), '');
    if (synth.output.limites.length) D.push('## Limites', '', ...synth.output.limites.map((x) => `- ${x}`), '');
  }
  D.push('## Sources', '');
  for (const s of Object.values(reg.sources)) {
    const v = s.verification;
    D.push(`- ${s.id} [${s.titre || s.url}](${s.url}) — type déclaré : ${s.type_source}${s.date ? `, ${s.date}` : ''} — apportée par ${s.agent} — page : ${v?.statut ?? 'non vérifiée'}`
      + `${v?.obstacle ? ` (obstacle technique : ${v.obstacle})` : ''}`);
    // Qualification par affirmation soutenue (§5) : type identifié par le programme, pertinence, autorité attestée.
    const uses = [...new Set(Object.values(reg.preuves).filter((p) => p.source === s.id && p.role === 'soutien').map((p) => p.contribution))];
    for (const cid of uses) {
      const q = sourceQualification(reg, reg.contributions[cid], s.id, scfg, ostates);
      D.push(`  - pour ${cid} : type identifié ${q.type_identifie ?? 'aucun (domaine non reconnu)'} · type déclaré ${q.type_confirme ? 'retenu' : 'non confirmé'}`
        + ` · autorité attestée : ${q.autorite_attestee.length ? q.autorite_attestee.map((a) => `${a.agent} (${short(a.justification, 120)})`).join(' ; ') : 'non'}`
        + ` · pertinence contestée : ${q.pertinence_contestee.length ? q.pertinence_contestee.join(', ') : 'non'}`);
    }
  }
  // Historique des versions et de leurs preuves (rien n'est effacé).
  const revised = Object.values(reg.contributions).filter((c) => c.versions.length > 1 || c.dependances_historique?.length);
  if (revised.length) {
    D.push('', '## Historique des versions', '');
    for (const c of revised) {
      D.push(`- ${c.id} (${c.agent})`);
      for (const v of c.versions) {
        const pv = c.preuves.map((pid) => reg.preuves[pid]).filter((p) => p.version === v.v).map((p) => `${p.id}${ICON[p.verification?.extrait] ?? '?'}`).join(' ');
        D.push(`  - v${v.v}${v.objection ? ` (après ${v.objection})` : ''}${v.v === c.versions.length ? ' — courante' : ''} : ${esc(v.texte)}${pv ? ` — preuves : ${pv}` : ''}`);
      }
      for (const h of c.dependances_historique ?? []) D.push(`  - dépendances modifiées après ${h.objection} : ${h.avant.join(', ') || '—'} → ${h.apres.join(', ')}`);
    }
  }
  run.write('dossier.md', D.join('\n') + '\n');
}
