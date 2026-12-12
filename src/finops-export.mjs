// Export neutre des mesures d'une exécution, prêt à être lu par un outil de suivi des coûts (FINOPS) SANS dépendance :
// DUEL n'importe rien de FINOPS, FINOPS n'est pas modifié, et rien n'est envoyé nulle part. Le fichier est local.
//
// Règle d'honnêteté : chaque valeur porte sa provenance.
//  - « simule »  : exécution simulée, aucune valeur réelle (donnees_reelles: false) ;
//  - « mesure »  : lue dans la sortie de la CLI du fournisseur (tokens, durées d'appel horodatées par DUEL) ;
//  - « estime »  : calculée par DUEL (prompt_estime = caractères ÷ 4, outils_estime = entrée − prompt) ;
//  - « indicatif » : équivalent au prix catalogue publié par la CLI (total_cost_usd), PAS une facture (abonnements, aucune clé API) ;
//  - absent → null, jamais 0 inventé.
// Une exécution simulée est marquée donnees_reelles: false : ses chiffres ne doivent entrer dans aucune statistique de coût.
export const FORMAT = 'duel-mesures/1';

const num = (v) => (Number.isFinite(v) ? v : null);

export function exportFinops(run, config) {
  const ev = run.events();
  const debut = ev.find((e) => e.type === 'execution.debut');
  const nature = debut?.nature ?? 'reel';
  const reel = nature === 'reel';
  const appels = ev.filter((e) => e.type === 'appel').map((e) => {
    const u = e.usage ?? {};
    const fournisseur = config.agents?.[e.agent]?.fournisseur ?? null;
    return {
      etape: e.etape, agent: e.agent, fournisseur, modele: e.modele ?? null, role: e.role,
      ok: Boolean(e.ok), erreur: e.errorKind ?? null, debut: e.startedAt ?? null, duree_s: num(e.durationSec),
      tokens: {source: reel ? 'mesure' : 'simule', entree_neuve: num(u.entree_neuve), cache_lu: num(u.cache_lu), cache_ecrit: num(u.cache_ecrit),
        entree_totale: num(u.entree), sortie: num(u.sortie), raisonnement: num(u.raisonnement)},
      estimations: {source: reel ? 'estime' : 'simule', prompt_estime: num(u.prompt_estime), outils_estime: num(u.outils_estime)},
      recherches_web: {source: reel ? 'mesure' : 'simule', n: num(u.recherches_web)},
      cout: {source: reel ? 'indicatif' : 'simule', usd: num(u.cout_indicatif_usd), note: 'prix catalogue indicatif, pas une facture ; abonnement existant'},
    };
  });
  const total = (f) => appels.reduce((a, c) => a + (f(c) ?? 0), 0);
  return {
    format: FORMAT, execution: run.id, nature, donnees_reelles: nature === 'reel', mode: debut?.mode ?? null,
    appels,
    totaux: {appels: appels.length, echecs: appels.filter((c) => !c.ok).length, reprises: ev.filter((e) => e.type === 'execution.reprise').length,
      duree_cumulee_s: Math.round(total((c) => c.duree_s) * 10) / 10,
      entree_neuve: total((c) => c.tokens.entree_neuve), sortie: total((c) => c.tokens.sortie), cout_indicatif_usd: Math.round(total((c) => c.cout.usd) * 100) / 100},
  };
}
