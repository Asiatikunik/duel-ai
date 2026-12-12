// Mode Normal : mesure DÉTERMINISTE de ce que la troisième IA apporte (sources nouvelles, points complémentaires ou redondants)
// et vérification de la provenance déclarée par la synthèse. Aucun appel IA.
// ATTENTION : « nouveau » signifie « absent des autres contributions » (recouvrement d'URL et de vocabulaire), PAS « meilleur » ni « original ».
// Une source nouvelle peut être mauvaise ; un point redondant peut être le bon. Aucune de ces mesures n'est une preuve de qualité.
import {normText} from '../sources.mjs';

const VIDES = new Set('le la les un une des de du et ou que qui est sont a au aux en dans pour par sur avec sans ce cet cette ces il elle on the of and or to in is are for on with by that this it as at be from'.split(' '));

export function normUrl(u) {
  try {
    const x = new URL(u);
    const q = [...x.searchParams].filter(([k]) => !/^(utm_|fbclid|gclid|ref$)/i.test(k)).sort().map(([k, v]) => `${k}=${v}`).join('&');
    return `${x.hostname.replace(/^www\./, '').toLowerCase()}${x.pathname.replace(/\/+$/, '')}${q ? `?${q}` : ''}`;
  } catch { return String(u).trim().toLowerCase(); }
}
const domaine = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return String(u); } };
const jetons = (t) => new Set(normText(t).split(' ').filter((w) => w.length > 2 && !VIDES.has(w)));
export function jaccard(a, b) {
  const A = jetons(a), B = jetons(b);
  if (!A.size || !B.size) return 0;
  let i = 0; for (const x of A) if (B.has(x)) i++;
  return i / (A.size + B.size - i);
}

// contributions : {a, b, recherche} (sorties v4_reponse) ; sources : collecterSources(...) ({url, agent, provenance}).
export function analyseNouveaute({contributions, agents, sources, seuilRedondance = 0.5}) {
  const urlsDe = (ag) => new Set(sources.filter((s) => s.agent === ag).map((s) => normUrl(s.url)));
  const sA = urlsDe(agents.a), sB = urlsDe(agents.b), sR = agents.recherche ? urlsDe(agents.recherche) : new Set();
  const autres = new Set([...sA, ...sB]);
  const nouvelles = [...sR].filter((u) => !autres.has(u));
  const partagees = [...sR].filter((u) => autres.has(u));
  const domAutres = new Set(sources.filter((s) => s.agent === agents.a || s.agent === agents.b).map((s) => domaine(s.url)));
  const domNouveaux = [...new Set(sources.filter((s) => s.agent === agents.recherche).map((s) => domaine(s.url)))].filter((d) => !domAutres.has(d));
  const pointsAutres = [...(contributions.a?.points_cles ?? []), ...(contributions.b?.points_cles ?? []), contributions.a?.reponse, contributions.b?.reponse].filter(Boolean);
  const points = (contributions.recherche?.points_cles ?? []).map((p) => {
    const sim = pointsAutres.reduce((m, q) => Math.max(m, jaccard(p, q)), 0);
    return {point: p, similarite: Math.round(sim * 100) / 100, classe: sim >= seuilRedondance ? 'redondant' : 'complementaire'};
  });
  return {
    sources: {recherche: sR.size, nouvelles: nouvelles.length, partagees: partagees.length, urls_nouvelles: nouvelles, domaines_nouveaux: domNouveaux,
      taux_nouveaute: sR.size ? Math.round((nouvelles.length / sR.size) * 100) / 100 : null, a: sA.size, b: sB.size},
    points, complementaires: points.filter((p) => p.classe === 'complementaire').length, redondants: points.filter((p) => p.classe === 'redondant').length,
    methode: `recouvrement d'URL normalisées et de vocabulaire (Jaccard ≥ ${seuilRedondance} = redondant) ; heuristique lexicale`,
    avertissement: 'Mesure de NOUVEAUTÉ, pas de qualité ni d\'originalité : une source nouvelle peut être mauvaise, un point redondant peut être juste.',
  };
}

// Provenance déclarée par la synthèse : étiquette valide ? source retrouvée parmi les sources collectées ?
export function verifierProvenance(synthese, {labels, sources}) {
  const connues = new Set(sources.map((s) => normUrl(s.url)));
  const valides = new Set(Object.keys(labels));
  const items = (synthese?.provenance ?? []).map((p) => {
    const origines = String(p.origine ?? '').split(/[,+/&\s]+|et/).map((x) => x.trim().toUpperCase()).filter(Boolean);
    const inconnues = origines.filter((o) => !valides.has(o));
    const url = p.source_url && p.source_url !== '' ? p.source_url : null;
    const retrouvee = url ? connues.has(normUrl(url)) : null;
    return {point: p.point, origine: origines, origine_agents: origines.map((o) => labels[o]).filter(Boolean), source_url: url, source_retrouvee: retrouvee,
      anomalies: [...(inconnues.length ? [`étiquette(s) inconnue(s) : ${inconnues.join(', ')}`] : []), ...(retrouvee === false ? ['source citée absente des sources collectées'] : [])]};
  });
  const sansProv = !(synthese?.provenance?.length);
  return {items, anomalies: items.flatMap((i) => i.anomalies.map((a) => `${i.point?.slice(0, 60)} : ${a}`)), provenance_absente: sansProv,
    contradictions_sources: synthese?.contradictions_sources ?? []};
}
