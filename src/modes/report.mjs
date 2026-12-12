// DUEL V4 — rapport final DÉTERMINISTE : assemblé par le code à partir des résultats structurés, sans aucun appel IA
// (c'est le cas de Verif : le moteur assemble le rapport ; la section FINOPS l'est toujours).
import {agregerMesures} from '../finops/mesures.mjs';
import {sectionFiabilite, sourcesSection} from './report-preuves.mjs';
import {sectionComplexeQualite} from './report-complexe.mjs';
import {sectionContributionTroisiemeIA, sectionFiabiliteNormal, sectionProvenance} from './report-normal.mjs';

const VERDICT_FR = {confirme: 'Confirmé', probablement_vrai: 'Probablement vrai', partiellement_vrai: 'Partiellement vrai', trompeur: 'Trompeur', faux: 'Faux', non_verifiable: 'Non vérifiable'};
const liste = (a) => (a?.length ? a.map((x) => `- ${x}`).join('\n') : '- (aucun)');
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const fmt = (v, u = '') => (v == null ? 'inconnu' : `${v}${u}`);
const usd = (v) => (v == null ? 'inconnu' : `${(Math.round(v * 10000) / 10000).toFixed(4)} $`);
const sec = (v) => (v == null ? 'inconnue' : `${Math.round(v * 10) / 10} s`);

export function sectionFinops({mesures, plan, registry, statutFinops, wallS, nature, mode}) {
  const g = agregerMesures(mesures);
  const reel = nature === 'reel';
  const parAgent = {};
  for (const m of mesures) (parAgent[m.agent] ??= []).push(m);
  const lignesAgents = Object.entries(parAgent).map(([ag, ms]) => {
    const a = agregerMesures(ms);
    const role = Object.entries(plan?.participants ?? {}).filter(([, v]) => v === ag).map(([k]) => k).join('/');
    return `${ag} (${registry?.[ag]?.fournisseur ?? '?'}${role ? `, ${role}` : ''}) : ${a.appels} appel(s)${a.echecs ? `, ${a.echecs} échec(s)` : ''}, entrée ${fmt(a.entree_totale.total)}, sortie ${fmt(a.sortie.total)}, recherches ${fmt(a.recherches_web.total)}, durée ${sec(a.duree_s.total)}`;
  });
  const parFact = {};
  for (const m of mesures.filter((x) => x.donnees_reelles)) { const f = m.facturation.mode; parFact[f] = (parFact[f] ?? 0) + 1; }
  const quota = Object.entries(parFact).map(([f, n]) => `${f} : ${n} appel(s)`).join(' ; ') || 'aucun appel réel';
  const sansEq = g.cout_equivalent_api_usd.inconnus, sansMa = g.cout_marginal_reel_usd.inconnus;
  return `## FINOPS
${reel ? '' : '> ⚠ SIMULATION : aucun coût ni quota réel, ces chiffres n\'entrent dans aucun budget ni statistique.\n\n'}- Mode : ${mode}
- Durée : ${sec(wallS)} (cumulée des appels : ${sec(g.duree_s.total)})
- Appels : ${g.appels} (échecs ${g.echecs}, retries ${g.retries}, annulés ${g.annules})
${lignesAgents.map((l) => `- ${l}`).join('\n')}
- Tokens entrants : ${fmt(g.entree_totale.total)}${g.entree_totale.inconnus ? ` (inconnus pour ${g.entree_totale.inconnus} appel(s))` : ''} dont neufs ${fmt(g.entree_neuve.total)} et cache lu ${fmt(g.cache_lu.total)}
- Tokens sortants : ${fmt(g.sortie.total)}${g.sortie.inconnus ? ` (inconnus pour ${g.sortie.inconnus} appel(s))` : ''}
- Recherches : ${fmt(g.recherches_web.total)}${g.recherches_web.inconnus ? ` (inconnues pour ${g.recherches_web.inconnus} appel(s))` : ''}
- Coût équivalent API : ${reel ? `${usd(g.cout_equivalent_api_usd.total)} — estimation au prix catalogue, PAS une facture${sansEq ? ` (${sansEq} appel(s) sans estimation, non comptés)` : ''}` : 'non applicable (simulation)'}
- Coût marginal réel : ${reel ? `${usd(g.cout_marginal_reel_usd.total)}${sansMa ? ` (${sansMa} appel(s) à coût inconnu, non comptés)` : ''}` : 'non applicable (simulation)'}
- Consommation des quotas : ${reel ? quota : 'non applicable'} ; quota restant : inconnu (non publié par les fournisseurs)
- Statut FINOPS : ${statutFinops}
`;
}


function corps(mode, res, plan, mesures) {
  const s = res.synthese;
  if (mode === 'simple') {
    return `## Réponse retenue\n\n${s.reponse_retenue}\n\n## Points d'accord\n\n${liste(s.accords)}\n\n## Divergences\n\n${liste(s.divergences)}\n\n## Incertitudes\n\n${liste(s.incertitudes)}\n\n## Recommandation\n\n${s.recommandation ?? '(sans objet)'}\n`;
  }
  if (mode === 'verif') {
    const v = res.verdict, r = res.recherche;
    const rech = mesures.filter((m) => m.appel_id === 'recherche' && m.statut === 'ok').at(-1);
    const ver = mesures.filter((m) => m.appel_id === 'verdict' && m.statut === 'ok').at(-1);
    const ext = (m, demande) => (!demande ? 'aucune recherche Internet disponible pour cette étape' : m?.recherches_web == null ? 'recherches non mesurées' : m.recherches_web === 0 ? 'AUCUNE recherche effectuée malgré la demande' : `${m.recherches_web} recherche(s) mesurée(s)`);
    const lignes = (v.verdicts ?? []).map((x) => { const a = (r.affirmations ?? []).find((y) => y.id === x.affirmation_id); return `| ${cell(x.affirmation_id)} | ${cell(a?.texte ?? '(affirmation non retrouvée)')} | ${cell(a?.statut_declare ?? '—')} | **${VERDICT_FR[x.verdict] ?? x.verdict}** | ${cell(x.argument)} |`; });
    return `## Verdict : ${VERDICT_FR[v.verdict_global] ?? v.verdict_global}\n\n${v.resume}\n\n### Affirmations\n\n| Id | Affirmation | Statut annoncé (1ʳᵉ étape) | Verdict | Argument |\n|---|---|---|---|---|\n${lignes.join('\n') || '| — | — | — | — | — |'}\n\n### Erreurs détectées\n\n${liste((v.verdicts ?? []).flatMap((x) => x.erreurs_detectees ?? []))}\n\n### Omissions\n\n${liste(v.omissions)}\n\n### Sources douteuses\n\n${liste(v.sources_douteuses)}\n\n### Contre-exemples\n\n${liste(v.contre_exemples)}\n\n${sectionFiabilite(res.fiabilite)}
### Réponse documentée de la première étape\n\n${r.reponse}\n${res.synthese ? `\n### Synthèse (option explicite)\n\n${res.synthese.reponse_retenue}\n` : ''}`;
  }
  if (mode === 'normal') {
    return `## Conclusion\n\n${s.conclusion}\n\n## Faits démontrés\n\n${liste(s.faits_demontres)}\n\n## Hypothèses\n\n${liste(s.hypotheses)}\n\n## Points d'accord\n\n${liste(s.accords)}\n\n## Désaccords\n\n${liste(s.desaccords)}\n\n## Apports de la recherche documentaire\n\n${liste(s.apports_troisieme_ia)}\n\n## Limites\n\n${liste(s.limites)}\n\n${sectionContributionTroisiemeIA(res.analyse)}\n${sectionProvenance(res.provenance)}\n${sectionFiabiliteNormal(res.fiabilite)}`;
  }
  // complexe
  const cl = res.classement;
  const tab = cl ? `\n## Classement agrégé (heuristique, avis de modèles ≠ preuve)\n\n${cl.methode}\n\n| Rang | Contribution (agent) | Score /5 | Évaluateurs | Écart | Ex æquo |\n|---|---|---|---|---|---|\n${cl.classement.map((l) => `| ${l.rang} | ${l.contribution} | ${fmt(l.score)} | ${l.nb_evaluateurs} | ${l.ecart_evaluateurs} | ${l.ex_aequo ? 'oui' : 'non'} |`).join('\n')}\n\n### Contradictions persistantes (calculées par le code)\n\n${liste(cl.contradictions.map((c) => `${c.contribution} : ${c.type}`))}\n${cl.anomalies.length ? `\n### Anomalies d'évaluation\n\n${liste(cl.anomalies)}\n` : ''}` : '\n_Round de critique désactivé : pas de classement._\n';
  return `## Décision de l'arbitre\n\n${s.decision}\n\n## Arguments retenus\n\n${liste(s.arguments_retenus.map((a) => `${a.argument} _(origine : ${a.origine_reelle ?? 'non identifiée'})_`))}\n\n## Désaccords non résolus\n\n${liste(s.desaccords_non_resolus)}\n\n## Limites\n\n${liste(s.limites)}\n\nConfiance indicative : ${s.confiance_indicative}/100 — indicateur heuristique, pas une probabilité calibrée.\n${tab}${sectionComplexeQualite(res)}`;
}

export function renderRapport({run, mode, label, plan, res, mesures, registry, statutFinops, wallS, nature, question}) {
  const degrade = plan.statut_mode === 'degrade';
  const entete = `# DUEL ${label} — \`${run.id}\`\n\n- Mode : ${mode} · statut du mode : ${degrade ? '**DÉGRADÉ**' : 'complet'} · nature : ${nature === 'reel' ? 'exécution réelle' : '**SIMULATION** (aucune IA réelle consultée)'}\n- Question : ${String(question).slice(0, 500).replace(/\r?\n/g, ' ')}\n${degrade ? `\n> ⚠ ${(plan.limites ?? []).join(' ; ')}\n` : plan.limites?.length ? `\n> ${plan.limites.join(' ; ')}\n` : ''}\n`;
  return `${entete}${corps(mode, res, plan, mesures)}\n${sourcesSection(res.sources)}\n${sectionFinops({mesures, plan, registry, statutFinops, wallS, nature, mode: label})}`;
}
