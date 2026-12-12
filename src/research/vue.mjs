// Deep Research V1 — vue HTML statique de l'état d'une recherche : aucun script, aucune ressource externe.
// Seuls des états réels sont affichés (aucun pourcentage d'avancement). Tout texte externe est échappé.
import {STATUTS} from './contrats.mjs';
import {actives, libelle, ligne, prendre, registreSur, urlSure} from './rapport.mjs';

const ETATS = {terminee: 'terminée', echec: 'échec', en_attente: 'en attente', en_cours: 'en cours'};
const h = (s, max = 600) => ligne(s, max).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const lien = (u, texte) => { const x = urlSure(u); return x ? `<a href="${h(x, 4000)}" rel="noopener noreferrer">${h(texte || x, 200)}</a>` : `${h(texte || 'URL non http', 200)}`; };
const liste = (a, vide = 'Aucun.') => (a.length ? `<ul>${a.map((x) => `<li>${x}</li>`).join('')}</ul>` : `<p class="m">${vide}</p>`);
const section = (titre, corps) => `<section><h2>${titre}</h2>${corps}</section>`;

const CSS = `:root{color-scheme:light dark;--f:#fff;--t:#1a1a1a;--m:#666;--b:#ddd;--c:#f5f5f5;--a:#8a4b00}
@media (prefers-color-scheme:dark){:root{--f:#141414;--t:#e8e8e8;--m:#9a9a9a;--b:#333;--c:#1f1f1f;--a:#ffb454}}
body{margin:0 auto;max-width:52rem;padding:1rem;background:var(--f);color:var(--t);font:16px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
h1{font-size:1.3rem}h2{font-size:1.05rem;border-bottom:1px solid var(--b)}ul{padding-left:1.1rem}a{color:inherit}.m{color:var(--m)}
.bandeau{border:2px solid var(--a);color:var(--a);padding:.5rem;border-radius:6px;font-weight:600}
.e{display:inline-block;border:1px solid var(--b);background:var(--c);border-radius:4px;padding:0 .35rem;font-size:.8rem}
dl{display:grid;grid-template-columns:auto 1fr;gap:.1rem .8rem}dd{margin:0}`;

export function renderVue(etat = {}) {
  const {runId, question, nature, statut, profil, limites = {}, plan = null, roles = {}, agents = {}, vagues = [], couverture = [], consommation: k = {}, arret = null, maj} = etat ?? {};
  const r = registreSur(etat?.reg);
  const claims = actives(r);
  const agent = (n) => h(agents?.[n]?.label || n || 'inconnu');

  const arbre = vagues.map((v) => `<li>Vague ${h(v.vague)}${liste((v.missions ?? []).map((m) => `<span class="e">${h(ETATS[m.etat] ?? m.etat)}</span> ${h(m.id)} · ${h(m.specialisation)} — ${h(m.question, 300)}<ul><li>Agent ${agent(m.agent)} <span class="m">(${h(m.fournisseur ?? 'fournisseur inconnu')})</span>${m.raison ? ` — ${h(m.raison, 300)}` : ''}</li></ul>`), 'Aucune mission.')}${v.decision ? `<p class="m">Décision : ${h(v.decision.decision)} — ${h(v.decision.raison)}</p>` : ''}</li>`).join('');

  const parStatut = [...STATUTS, undefined].map((s) => {
    const l = claims.filter((a) => (s ? a.statut === s : !STATUTS.includes(a.statut)));
    return l.length ? `<details><summary>${libelle(s)} : ${l.length}</summary>${liste(l.map((a) => `<b>${h(a.id)}</b> ${h(a.texte)} <span class="m">${(a.preuves ?? []).map((id) => h(prendre(r.preuves, id)?.source)).filter(Boolean).join(', ') || 'sans source'}</span>`))}</details>` : '';
  }).join('');

  const val = (x) => (Number.isFinite(x) ? h(Math.round(x * 10000) / 10000) : 'inconnu');
  const conso = [
    ['Appels', k.appels, limites?.maxAppels], ['Tokens neufs', k.tokens_neufs, limites?.maxTokensNeufs], ['Durée (min)', k.duree_min, limites?.maxDureeMin],
    ['Missions', vagues.reduce((n, v) => n + (v.missions?.length ?? 0), 0), limites?.maxMissions], ['Vagues', vagues.length, limites?.maxVagues],
  ].map(([n, x, max]) => `<dt>${n}</dt><dd>${val(x)} / ${val(max)}</dd>`).join('')
    + `<dt>Coût facturé ($)</dt><dd>${nature === 'reel' ? val(k.usd) : 'non applicable (simulation)'}</dd>`
    + Object.entries(k.par_fournisseur ?? {}).map(([n, x]) => `<dt>Appels ${h(n)}</dt><dd>${val(x)} / ${val(limites?.maxAppelsParFournisseur)}</dd>`).join('');

  const manques = [
    ...couverture.filter((q) => q.niveau !== 'couverte').map((q) => `${h(q.sous_question)} ${h(q.texte)} : couverture ${h(q.niveau)}`),
    ...r.inaccessibles.map((x) => `Non consultable : ${lien(x.url)} — ${h(x.raison, 300)}`),
    ...r.limites.map((x) => h(x.texte)),
    ...r.signalements.map((x) => `Signalement : ${h(x.texte)}`),
  ];

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DUEL Recherche ${h(runId, 100)}</title>
<style>${CSS}</style>
</head>
<body>
<h1>DUEL — recherche approfondie</h1>
<p>${h(question, 2000)}</p>
<p class="m">${h(runId, 100)} · profil ${h(profil)} · état : ${h(statut || 'inconnu')}${maj ? ` · mis à jour ${h(maj)}` : ''}</p>
${nature !== 'reel' ? '<p class="bandeau">SIMULATION : aucune IA réelle consultée.</p>' : ''}
${statut === 'partiel' ? '<p class="bandeau">Résultat PARTIEL, non exhaustif.</p>' : ''}
${arret ? `<p class="bandeau">Arrêt : ${h(arret.code)} — ${h(arret.raison)}</p>` : ''}
${section('Organisation', `<ul><li>Coordinateur : ${agent(roles?.coordinateur)} · Relecteur : ${roles?.relecteur ? agent(roles.relecteur) : 'aucun'}${arbre ? `<ul>${arbre}</ul>` : `<p class="m">${plan ? 'Aucune vague lancée.' : 'Planification non terminée.'}</p>`}</li></ul>`)}
${plan ? section('Plan', `<p>${h(plan.objectif)}</p>${liste((plan.sous_questions ?? []).map((q) => `${h(q.id)} ${h(q.texte)}`))}`) : ''}
${section('Affirmations par statut', parStatut || '<p class="m">Aucune.</p>')}
${section('Sources', liste(Object.values(r.sources).map((s) => `<span class="e">${h(s.statut_acces)}</span> ${h(s.id)} ${lien(s.url, s.titre)}`), 'Aucune.'))}
${section('Contradictions', liste(r.contradictions.map((c) => `${h(c.a)} ↔ ${h(c.b)} — ${h(c.description)} <span class="m">(${c.resolue ? 'résolue' : 'non résolue'})</span>`)))}
${section('Manques', liste(manques, 'Rien de signalé.'))}
${section('Consommation / limites', `<dl>${conso}</dl>`)}
</body>
</html>
`;
}
