// Simulation des modes V4 : réponses générées à partir du schéma demandé (aucune CLI, aucun réseau).
// Pannes et comportements pilotables par cfg (DUEL_FAKE) :
//   fail: {<role>: 'quota'|'erreur'|'delai'|'invalide'}   failOnce: {<role>: 'erreur'|...} (échoue à la 1re tentative seulement)
//   latenceMs   injection: {<role>: 'texte malveillant'}   sansRecherche: true (usage.recherches_web = 0)   sources: false
//   usage: {entree, sortie}   cout_reel_usd (agents payants simulés)
const gen = (schema, ctx, path = '') => {
  const t = [schema.type].flat();
  if (schema.enum) return schema.enum[ctx.enumIndex?.[path] ?? 0];
  if (t.includes('object')) return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, gen(v, ctx, `${path}.${k}`)]));
  if (t.includes('array')) return schema.items ? [gen(schema.items, ctx, `${path}[]`)] : [];
  if (t.includes('integer')) return ctx.int ?? 3;
  if (t.includes('string')) return /(^|\.)(url)$/.test(path) ? `https://exemple.org/${ctx.agent}/source` : `${path.split('.').pop() || 'texte'} simulé par ${ctx.agent}`;
  return null;
};

export function fakeV4Run(cfg, agentName, {prompt, schema, role, web}, calls) {
  calls.push({role, web: Boolean(web), prompt, agent: agentName});
  const tentative = calls.filter((c) => c.role === role && c.agent === agentName).length;
  const echec = cfg.fail?.[role] ?? (tentative === 1 ? cfg.failOnce?.[role] : null);
  const usage = {entree: cfg.usage?.entree ?? Math.ceil(prompt.length / 4) + 50, entree_neuve: cfg.usage?.entree ?? Math.ceil(prompt.length / 4) + 50, cache_lu: 0, cache_ecrit: 0,
    sortie: cfg.usage?.sortie ?? 120, raisonnement: null, recherches_web: web && !cfg.sansRecherche ? 1 : 0,
    ...(cfg.cout_reel_usd != null ? {cout_reel_usd: cfg.cout_reel_usd} : {})};
  const base = {modele: cfg.model ?? `simulé-${agentName}`, usage, anomalies: [], raw: {stdout: '(simulation)', stderr: '', code: 0}, text: ''};
  const fini = (r) => (cfg.latenceMs ? new Promise((ok) => setTimeout(() => ok({...r, durationSec: cfg.latenceMs / 1000}), cfg.latenceMs)) : Promise.resolve({...r, durationSec: 0.01}));
  if (echec) return fini({...base, ok: false, errorKind: echec, output: null, error: `panne simulée : ${echec}`, usage: echec === 'quota' ? null : usage, retryAt: echec === 'quota' ? '2030-01-01T10:00:00.000Z' : null});
  let output = gen(schema, {agent: agentName, ...(cfg.gen ?? {}), enumIndex: cfg.enumIndex?.[role]});
  if (role === 'v4_critique_eval') {
    const cibles = [...prompt.matchAll(/<<<DONNEES contribution (Contribution [A-Z])/g)].map((m) => m[1]);
    const note = (i) => Math.max(0, 5 - i);
    // Extrait cité = début réel de la réponse de la contribution visée (relu dans le prompt) : critique étayée par défaut ; cfg.critiquesSansExtrait la rend non étayée.
    const extraitDe = (cible) => {
      const debut = prompt.indexOf(`<<<DONNEES contribution ${cible} #`);
      if (debut < 0) return '';
      const corps = prompt.slice(prompt.indexOf('>>>', debut) + 4, prompt.indexOf('<<<FIN', debut)).trim();
      try { return String(JSON.parse(corps).reponse ?? '').slice(0, 60); } catch { return ''; }
    };
    output.critiques = cibles.map((cible) => ({cible, erreurs: [`erreur simulée de ${cible}`], biais: [], hypotheses_fragiles: ['hypothèse simulée'], contre_exemples: [],
      extraits: cfg.critiquesSansExtrait ? [] : [{extrait: extraitDe(cible), objection: 'objection simulée'}]}));
    output.evaluations = cibles.map((cible, i) => ({cible, exactitude: note(i), pertinence: note(i), preuves: note(i), raisonnement: note(i), angles_morts: note(i), utilite: note(i)}));
    output.position_revisee = null;
  }
  if (role === 'v4_arbitrage') {
    const labs = [...prompt.matchAll(/<<<DONNEES contribution (Contribution [A-Z])/g)].map((m) => m[1]);
    output.arguments_retenus = [{origine: labs[0] ?? 'Contribution A', argument: 'argument simulé', raison: 'raison simulée'}];
    output.arguments_ecartes = [];
  }
  if (role === 'v4_verif_verdict') {
    output.verdicts = [{affirmation_id: 'a1', verdict: 'confirme', argument: 'vérifié (simulation)', erreurs_detectees: [], sources: []}];
  }
  if (cfg.sources === false && output.sources) output.sources = [];
  if (cfg.injection?.[role]) {
    for (const k of ['reponse', 'conclusion', 'decision', 'reponse_retenue']) if (k in output) output[k] = cfg.injection[role];
  }
  if (cfg.sorties?.[role]) output = {...output, ...cfg.sorties[role]};
  if (cfg.invalide?.[role]) output = {inattendu: true};
  const sources = web && cfg.sourcesNatives ? [{id: 1, url: 'https://exemple.org/natif/1', titre: 'Source native', extrait: 'extrait', date: null, origine: 'simulation', non_fiable: true}] : undefined;
  return fini({...base, ok: true, errorKind: null, output, error: null, retryAt: null, ...(sources ? {sources} : {})});
}
