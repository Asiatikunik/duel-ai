// Deep Research V1 — rapport final : assemblé par le code à partir du registre des preuves, sans appel IA.
// Tout texte externe (question, affirmations, titres, extraits, URL, prose des IA) est hostile : neutralisé avant le markdown.
import {agregerMesures} from '../finops/mesures.mjs';
import {LIBELLES_STATUT, STATUTS} from './contrats.mjs';

const ETAYE = ['verifie', 'corrobore', 'partiel'];
const FAITS = ['verifie', 'corrobore'];
const PRIMAIRES = ['primaire', 'institutionnel', 'scientifique'];
const ACCES = {non_verifiee: 'non vérifiée', accessible: 'accessible', inaccessible: 'inaccessible', bloquee: 'bloquée', non_textuelle: 'non textuelle', refusee: 'refusée'};
const EXTRAIT = {trouve: 'extrait retrouvé dans la page', approx: 'extrait retrouvé approximativement', absent: 'extrait ABSENT de la page',
  inaccessible: 'page inaccessible', obstacle: 'page protégée', non_verifiable: 'extrait non vérifiable'};

export const libelle = (s) => LIBELLES_STATUT[s] ?? 'Statut inconnu';

// Seules les URL http(s) sont émises ; les caractères capables de sortir d'un lien sont encodés.
export function urlSure(u) {
  try {
    const x = new URL(String(u));
    if (x.protocol !== 'http:' && x.protocol !== 'https:') return null;
    return x.href.replace(/[<>"'`\s\\|]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`);
  } catch { return null; }
}

// Texte sur une ligne, sans caractères de contrôle ni de sens d'écriture, borné.
export function ligne(s, max = 600) {
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\s]+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

// Valeur insérée en ligne dans le markdown : ni HTML, ni lien, ni image, ni titre, ni bloc de code.
const md = (s, max) => ligne(s, max).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\\`*_[\]()#|~!]/g, '\\$&');
// Valeur placée en début de ligne : ni liste, ni soulignement de titre.
const debut = (s, max) => md(s, max).replace(/^([-+=])/, '\\$1').replace(/^(\d+)\./, '$1\\.');
const paragraphes = (s) => String(s ?? '').slice(0, 6000).split(/\r?\n/).map((l) => debut(l, 3000)).filter(Boolean).join('\n\n');
const lien = (u) => { const h = urlSure(u); return h ? `<${h}>` : '(URL non http, non affichée)'; };
const liste = (a, vide = '- (aucun)') => (a.length ? a.map((x) => `- ${x}`).join('\n') : vide);

export function registreSur(reg) {
  return {sources: {}, preuves: {}, affirmations: {}, entites: {}, relations: [], contradictions: [], signalements: [], pistes: [], limites: [], inaccessibles: [], groupes: [], stats: {}, ...(reg ?? {})};
}
export const prendre = (o, id) => (typeof id === 'string' && Object.hasOwn(o, id) ? o[id] : null);
export const actives = (r) => Object.values(r.affirmations).filter((a) => !a.fusionnee_dans);

// Synthèse de l'IA coordinatrice : seuls survivent les identifiants présents et non fusionnés.
function filtrerSynthese(s, r) {
  if (!s) return null;
  const garder = (item) => {
    const ids = [...new Set(item.affirmations ?? [])].filter((id) => { const a = prendre(r.affirmations, id); return a && !a.fusionnee_dans; });
    return {...item, affirmations: ids, non_etaye: !ids.some((id) => ETAYE.includes(r.affirmations[id].statut))};
  };
  return {resume: s.resume ?? '', axes: (s.axes ?? []).map(garder), chronologie: (s.chronologie ?? []).map(garder), hypotheses: s.hypotheses ?? [],
    informations_manquantes: s.informations_manquantes ?? [], limites: s.limites ?? [], prochaines_recherches: s.prochaines_recherches ?? []};
}

const refs = (ids, r) => ids.map((id) => `${md(id)} (${libelle(r.affirmations[id]?.statut)})`).join(', ');

// Chaîne de traçabilité : affirmation → statut → sources → URL et extrait.
function bloc(a, r) {
  const preuves = (a.preuves ?? []).map((id) => prendre(r.preuves, id)).filter(Boolean);
  const lignes = preuves.map((p) => {
    const s = prendre(r.sources, p.source);
    return `  - ${md(p.source)} (${p.sens === 'contre' ? 'contre' : 'appui'}) : ${s ? `${lien(s.url)} — accès ${ACCES[s.statut_acces] ?? 'inconnu'}` : 'source inconnue du registre'}\n    - Extrait (${EXTRAIT[p.extrait_statut] ?? 'non contrôlé'}) : « ${md(p.extrait, 400)} »${p.note ? `\n    - Note : ${md(p.note, 300)}` : ''}`;
  });
  const revues = (a.revues ?? []).map((v) => `  - Revue par ${md(v.agent)} (${md(v.fournisseur)}) : ${md(v.verdict)}${v.commentaire ? ` — ${md(v.commentaire, 300)}` : ''}`);
  return `- **${md(a.id)}** [${libelle(a.statut)}] ${md(a.texte)}${a.origines_independantes != null ? ` _(origines indépendantes : ${md(a.origines_independantes)})_` : ''}\n${[...(lignes.length ? lignes : ['  - Aucune source rattachée.']), ...revues].join('\n')}`;
}

function couts(mesures, nature) {
  const g = agregerMesures(mesures);
  const reels = mesures.filter((m) => m.donnees_reelles);
  return {agregat: g, simulation: nature !== 'reel',
    appels_abonnement: reels.filter((m) => m.facturation?.mode === 'abonnement').length,
    appels_locaux: reels.filter((m) => /\blocal\b|ollama/i.test(m.fournisseur ?? '')).length};
}

function sectionCout(c, {dureeSec, limites}) {
  const g = c.agregat;
  const val = (x, suffixe = '') => (x.total == null ? 'inconnu' : `${x.total}${suffixe}${x.inconnus ? ` (${x.inconnus} appel(s) sans mesure, non comptés)` : ''}`);
  const argent = (x) => (c.simulation ? 'non applicable (simulation)' : val(x, ' $'));
  const max = (k) => md(limites?.[k] ?? 'inconnu');
  return [
    `- Durée : ${Number.isFinite(dureeSec) ? `${Math.round(dureeSec)} s` : 'inconnue'} (limite : ${max('maxDureeMin')} min)`,
    `- Appels : ${g.appels} (échecs ${g.echecs}, retries ${g.retries}, annulés ${g.annules} ; limite : ${max('maxAppels')})`,
    `- Coût réellement facturé en plus (marginal) : ${argent(g.cout_marginal_reel_usd)}`,
    `- Estimation au prix catalogue (PAS une facture) : ${argent(g.cout_equivalent_api_usd)}`,
    `- Appels sous abonnement (consomment le quota ; quota restant inconnu) : ${c.appels_abonnement}`,
    `- Tokens observés — entrée neuve : ${val(g.entree_neuve)} ; cache lu : ${val(g.cache_lu)} ; sortie : ${val(g.sortie)} (limite de tokens neufs : ${max('maxTokensNeufs')})`,
    `- Appels locaux : ${c.appels_locaux}`,
  ].join('\n');
}

export function renderRapport(ctx) {
  const {runId, question, nature, profil, limites = {}, plan = null, vagues = [], couverture = [], mesures = [], agents = {}, roles = {}, arret = null, statut, dureeSec = null} = ctx;
  const r = registreSur(ctx.reg);
  const syn = filtrerSynthese(ctx.synthese, r);
  const claims = actives(r);
  const faits = claims.filter((a) => FAITS.includes(a.statut));
  const autres = claims.filter((a) => !FAITS.includes(a.statut));
  const missions = vagues.flatMap((v) => (v.missions ?? []).map((m) => ({...m, vague: v.vague})));
  const sources = Object.values(r.sources);
  const lues = sources.filter((s) => s.statut_acces === 'accessible');
  const nonLues = sources.filter((s) => s.statut_acces !== 'accessible');
  const c = couts(mesures, nature);
  const coord = `l'IA coordinatrice (${md(roles.coordinateur ?? 'inconnue')})`;
  const mention = `_Rédigé par ${coord} : prose non vérifiée par le code._`;
  const etayage = (x) => `${x.non_etaye ? ' **(non étayé)**' : ''}${x.affirmations.length ? ` — ${refs(x.affirmations, r)}` : ''}`;
  const src = (s) => `**${md(s.id)}** ${md(s.titre || '(sans titre)', 200)} — ${lien(s.url)} · type déclaré : ${md(s.type_source ?? 'inconnu')}${s.auteur ? ` · ${md(s.auteur, 120)}` : ''}${s.date_publication ? ` · ${md(s.date_publication, 40)}` : ''}${s.origine_declaree ? ` · reprend : ${md(s.origine_declaree, 200)}` : ''}${s.consulte_le ? ` · consultée le ${md(s.consulte_le, 40)}` : ''}`;

  const resume = syn?.resume
    ? `${mention}\n\n${paragraphes(syn.resume)}`
    : `_Assemblé par le code à partir du registre (aucune synthèse d'IA)._\n\n- Affirmations : ${claims.length}\n${STATUTS.map((s) => [s, claims.filter((a) => a.statut === s).length]).filter(([, n]) => n).map(([s, n]) => `- ${libelle(s)} : ${n}`).join('\n')}\n- Sources lues : ${lues.length} sur ${sources.length}\n\n${liste(faits.slice(0, 10).map((a) => `${md(a.id)} [${libelle(a.statut)}] ${md(a.texte)}`), '- Aucun fait vérifié ou corroboré.')}`;

  const distincts = [...new Set(Object.values(agents).map((a) => a.fournisseur ?? 'inconnu'))];
  const participants = liste(Object.entries(agents).map(([nom, a]) => `${md(nom)}${a.label ? ` (${md(a.label)})` : ''} : fournisseur ${md(a.fournisseur ?? 'inconnu')}, modèle ${md(a.modele ?? 'inconnu')}, ${missions.filter((m) => m.agent === nom).length} mission(s)`));

  const vaguesMd = vagues.map((v) => `### Vague ${md(v.vague)}\n\n${liste((v.missions ?? []).map((m) => `${md(m.id)} [${md(m.etat)}] ${md(m.specialisation)} — ${md(m.question, 300)} (agent ${md(m.agent)}, ${md(m.fournisseur)})${m.raison ? ` — raison : ${md(m.raison, 300)}` : ''}${m.justification ? ` — justification : ${md(m.justification, 300)}` : ''}`), '- Aucune mission.')}${v.decision ? `\n\nDécision : ${md(v.decision.decision)} — ${md(v.decision.raison)}` : ''}`).join('\n\n');

  const axes = [
    syn?.axes.length ? `${mention}\n\n${syn.axes.map((x) => `### ${md(x.titre, 200) || 'Axe'}${etayage(x)}\n\n${paragraphes(x.texte)}`).join('\n\n')}` : '',
    couverture.length ? `### Couverture des sous-questions\n\n${liste(couverture.map((q) => { const ids = (q.affirmations ?? []).filter((id) => { const a = prendre(r.affirmations, id); return a && !a.fusionnee_dans; }); return `${md(q.sous_question)} ${md(q.texte)} : couverture ${md(q.niveau)}${ids.length ? ` — ${refs(ids, r)}` : ' — aucune affirmation'}`; }))}` : '',
  ].filter(Boolean).join('\n\n') || '(aucun résultat)';

  const chrono = syn?.chronologie.length
    ? `${mention}\n\n${liste(syn.chronologie.map((x) => `${md(x.date, 40)} : ${md(x.texte)}${etayage(x)}`))}`
    : liste(claims.filter((a) => a.date).sort((a, b) => String(a.date).localeCompare(String(b.date))).map((a) => `${md(a.date, 40)} : ${md(a.texte)} — ${refs([a.id], r)}`), '- Aucune date relevée.');

  const nom = (x) => md(prendre(r.entites, x)?.nom ?? x, 200);
  const entites = `### Entités\n\n${liste(Object.values(r.entites).map((e) => `${md(e.id)} ${md(e.nom, 200)} (${md(e.type)}${e.qualificatif ? `, ${md(e.qualificatif, 200)}` : ''})${e.homonymes?.length ? ` — homonymes : ${e.homonymes.map(nom).join(', ')}` : ''}${e.affirmations?.length ? ` — ${e.affirmations.map((i) => md(i)).join(', ')}` : ''}`))}\n\n### Relations\n\n${liste(r.relations.map((x) => `${nom(x.de)} — ${md(x.relation)} → ${nom(x.vers)} (affirmation : ${x.affirmation ? md(x.affirmation) : 'aucune'} ; statut : ${LIBELLES_STATUT[x.statut] ?? md(x.statut || 'inconnu')})`))}`;

  const contra = liste(r.contradictions.map((k) => `${md(k.id)} : ${md(k.a)} ↔ ${md(k.b)} — ${md(k.description)}${k.source ? ` (signalée par ${md(k.source)})` : ''} — ${k.resolue ? 'résolue' : 'NON résolue'}`), '- Aucune contradiction enregistrée (ce qui ne prouve pas leur absence).');

  const manques = [
    ...couverture.filter((q) => q.niveau !== 'couverte').map((q) => `Sous-question ${md(q.sous_question)} ${md(q.texte)} : couverture ${md(q.niveau)}`),
    ...missions.filter((m) => m.etat !== 'terminee').map((m) => `Mission ${md(m.id)} non aboutie (${md(m.etat)}) : ${md(m.question, 300)}`),
    ...r.inaccessibles.map((x) => `Source non consultable : ${lien(x.url)} — ${md(x.raison, 300)}`),
    ...(syn?.informations_manquantes ?? []).map((x) => `${md(x)} _(selon ${coord})_`),
  ];
  const nonRelues = Object.values(r.affirmations).filter((a) => !a.fusionnee_dans && !(a.revues ?? []).length).length;
  const limitesMd = [
    ...(nonRelues ? [`${nonRelues} affirmation(s) n'ont reçu aucun avis d'un relecteur (extrait introuvable, plafond ou interruption).`] : []),
    'Un extrait retrouvé dans une page prouve que la page le contient, pas que le propos est vrai.',
    'Le type de source (primaire, institutionnel…) est déclaré par les agents, non vérifié.',
    ...r.limites.map((x) => md(x.texte)),
    ...r.signalements.map((x) => `Signalement (mission ${md(x.mission)}) : ${md(x.texte)}`),
    ...(plan?.risques ?? []).map((x) => `Risque identifié au plan : ${md(x)}`),
    ...(syn?.limites ?? []).map((x) => `${md(x)} _(selon ${coord})_`),
  ];
  const suites = [
    ...(syn?.prochaines_recherches ?? []).map((x) => `${md(x)} _(selon ${coord})_`),
    ...r.pistes.map((x) => `${md(x.question)}${x.justification ? ` — ${md(x.justification, 300)}` : ''}`),
  ];

  const bandeaux = [
    nature !== 'reel' ? '> **SIMULATION** : aucune IA réelle consultée ; ce rapport n\'établit aucun fait.' : '',
    statut !== 'complet' ? `> **RAPPORT PARTIEL** : recherche interrompue, NON exhaustive. Motif d'arrêt : ${arret ? `${md(arret.code)} — ${md(arret.raison)}` : 'inconnu'}.` : '',
  ].filter(Boolean).join('\n>\n');

  const sections = [
    ['Question et périmètre', `- Question : ${md(question, 2000)}\n- Profil : ${md(profil)}\n- Objectif : ${md(plan?.objectif || 'non établi')}\n- Périmètre : ${md(plan?.perimetre || 'non établi')}\n\n${liste((plan?.sous_questions ?? []).map((q) => `${md(q.id)} ${md(q.texte)}`), '- Aucune sous-question.')}`],
    ['Résumé exécutif', resume],
    ['Méthodologie', 'Un coordinateur IA planifie, des agents mènent des missions par vagues et proposent des affirmations sourcées, puis un relecteur les examine. Le code consulte les pages citées, y cherche les extraits et attribue lui-même les statuts : le consensus des IA ne vaut pas preuve.'],
    ['Plan réellement exécuté', plan ? `Version du plan : ${md(plan.version ?? 'inconnue')}\n\n${vaguesMd || 'Aucune vague exécutée.'}` : `Aucun plan établi.${vaguesMd ? `\n\n${vaguesMd}` : ''}`],
    ['Agents et fournisseurs', `${participants}\n\n- Coordinateur : ${md(roles.coordinateur ?? 'inconnu')} ; relecteur : ${md(roles.relecteur ?? 'aucun')}\n- ${Object.keys(agents).length} agent(s) pour ${distincts.length} fournisseur(s) distinct(s). Plusieurs agents d'un même modèle ou fournisseur ne sont PAS des avis indépendants.`],
    ['Résultats par axe', axes],
    ['Faits vérifiés', faits.map((a) => bloc(a, r)).join('\n') || '- Aucun fait vérifié ou corroboré.'],
    ['Chronologie', chrono],
    ['Entités et relations', entites],
    ['Contradictions', contra],
    ['Hypothèses et affirmations non confirmées', `${autres.map((a) => bloc(a, r)).join('\n') || '- (aucune)'}${syn?.hypotheses.length ? `\n\n### Hypothèses formulées par ${coord}\n\n${liste(syn.hypotheses.map((x) => md(x)))}` : ''}`],
    ['Sources primaires', liste(lues.filter((s) => PRIMAIRES.includes(s.type_source)).map(src))],
    ['Sources secondaires', `${liste(lues.filter((s) => !PRIMAIRES.includes(s.type_source)).map(src))}\n\n### Citée, non lue\n\n${liste(nonLues.map((s) => `${src(s)} · ${ACCES[s.statut_acces] ?? 'inconnu'}`))}`],
    ['Informations manquantes', liste(manques, '- Rien de signalé (ce qui ne garantit pas l\'exhaustivité).')],
    ['Limites', liste(limitesMd)],
    ['Coût et durée', sectionCout(c, {dureeSec, limites})],
    ['Prochaines recherches recommandées', liste(suites)],
  ];
  const markdown = `# DUEL Recherche approfondie — \`${ligne(runId, 100).replace(/`/g, '')}\`\n\n${bandeaux ? `${bandeaux}\n\n` : ''}${sections.map(([t, corps], i) => `## ${i + 1}. ${t}\n\n${corps}`).join('\n\n')}\n`;

  const source = (id) => { const s = prendre(r.sources, id); return s ? {...s, url: urlSure(s.url), urls: (s.urls ?? []).map(urlSure).filter(Boolean)} : null; };
  const json = {
    format: 'duel-recherche/1', runId, question, nature, statut, profil, limites, plan, roles, agents,
    missions, decisions: vagues.filter((v) => v.decision).map((v) => ({vague: v.vague, ...v.decision})),
    affirmations: claims.map((a) => ({...a, preuves: (a.preuves ?? []).map((id) => prendre(r.preuves, id)).filter(Boolean).map((p) => ({...p, source: source(p.source) ?? {id: p.source}}))})),
    sources: sources.map((s) => source(s.id)).filter(Boolean),
    entites: Object.values(r.entites), relations: r.relations, contradictions: r.contradictions, couverture,
    signalements: r.signalements, limites_signalees: r.limites, inaccessibles: r.inaccessibles.map((x) => ({...x, url: urlSure(x.url)})), pistes: r.pistes,
    synthese: syn, arret, couts: c, duree_s: dureeSec, stats: r.stats,
  };
  return {markdown, json};
}
