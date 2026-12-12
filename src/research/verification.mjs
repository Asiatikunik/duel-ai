// Deep Research V1 — lecture des sources et recherche des citations. Seule une page réellement lue par le code
// compte : une source simplement mentionnée par un modèle reste « non vérifiée ». Protection réseau : sources.mjs.
import {fetchPage, matchExcerpt, normText, pageObstacle} from '../sources.mjs';
import {nowIso, sha256} from '../util.mjs';

// Les ≤ 64 plus petites empreintes des fragments de 8 mots : sert à reconnaître les pages miroirs.
function esquisseDe(norme) {
  const mots = norme.split(' ');
  const h = new Set();
  for (let i = 0; i + 8 <= mots.length; i++) h.add(sha256(mots.slice(i, i + 8).join(' ')).slice(0, 12));
  return h.size ? [...h].sort().slice(0, 64) : null;
}

function evenementSource(s, page) {
  const norme = page.statut === 'accessible' ? normText(page.texte) : '';
  return {type: 'recherche.source.verification', url: s.url, statut: page.statut, http: page.http ?? null, erreur: page.erreur ?? null,
    empreinte: norme ? sha256(norme) : null, esquisse: norme ? esquisseDe(norme) : null, consulte_le: nowIso()};
}

// page : résultat de fetchPage, ou {statut} d'une source déjà reconnue illisible (pas de nouvelle requête).
function evenementPreuve(p, page) {
  let m;
  if (page.statut === 'accessible') {
    m = matchExcerpt(page.texte, p.extrait);
    const obstacle = m.extrait === 'absent' ? pageObstacle(page) : null;
    if (obstacle) m = {extrait: 'obstacle', couverture: m.couverture, note: obstacle};
  } else m = {extrait: ['inaccessible', 'refusee'].includes(page.statut) ? 'inaccessible' : 'non_verifiable', couverture: null};
  return {type: 'recherche.preuve.verification', preuve: p.id, extrait: m.extrait, couverture: m.couverture ?? null, note: m.note ?? null};
}

export async function verifier(reg, {max = 40, concurrence = 4, timeoutSec = 15, fetchImpl = null, resolver} = {}) {
  const enAttente = new Map(); // source -> preuves non vérifiées
  for (const p of Object.values(reg.preuves)) {
    if (!p.extrait_statut) enAttente.set(p.source, [...(enAttente.get(p.source) ?? []), p]);
  }
  const sources = Object.values(reg.sources);
  const neuves = sources.filter((s) => s.statut_acces === 'non_verifiee');
  const relectures = sources.filter((s) => s.statut_acces === 'accessible' && enAttente.has(s.id));
  const toutes = [...neuves, ...relectures];
  const lot = toutes.slice(0, Math.max(0, max));
  const resultats = new Array(lot.length);
  let i = 0;
  const lecteur = async () => {
    while (i < lot.length) {
      const k = i++;
      const s = lot[k];
      // L'URL telle que citée d'abord : la forme canonique (sans www) peut ne pas répondre.
      const page = await fetchPage(s.urls[0] ?? s.url, {timeoutMs: timeoutSec * 1000, fetchImpl, resolver});
      resultats[k] = [
        ...(s.statut_acces === 'non_verifiee' ? [evenementSource(s, page)] : []),
        ...(enAttente.get(s.id) ?? []).map((p) => evenementPreuve(p, page)),
      ];
    }
  };
  await Promise.all(Array.from({length: Math.min(Math.max(1, concurrence), lot.length)}, lecteur));
  const events = resultats.flat();
  for (const s of sources) {
    if (['non_verifiee', 'accessible'].includes(s.statut_acces)) continue;
    for (const p of enAttente.get(s.id) ?? []) events.push(evenementPreuve(p, {statut: s.statut_acces}));
  }
  return {events, restantes: toutes.length - lot.length};
}
