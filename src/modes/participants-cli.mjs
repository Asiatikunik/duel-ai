// Sélection explicite des participants depuis la CLI : --participants=a=gpt,b=claude,recherche=recherche-locale  --arbitre=claude
// --synthese=gpt  --priorite-recherche=recherche-locale,recherche  --autoriser-payant (autorise api_payant en sélection AUTOMATIQUE).
// Fonction pure : renvoie une copie de la configuration ; l'approbation gèle ensuite le résultat (config-figee.json).
const ROLES = new Set(['a', 'b', 'recherche', 'verdict', 'synthese', 'arbitre']);

export function appliquerParticipants(config, mode, flags = {}) {
  const c = JSON.parse(JSON.stringify(config));
  const m = ((c.v4 ??= {}).modes ??= {})[mode] ??= {};
  const p = m.participants ??= {};
  const erreurs = [];
  const poser = (role, agent) => {
    if (!ROLES.has(role)) return erreurs.push(`rôle inconnu « ${role} » (rôles : ${[...ROLES].join(', ')})`);
    if (agent !== 'auto' && !c.agents?.[agent]) return erreurs.push(`agent inconnu « ${agent} » pour le rôle ${role}`);
    p[role] = agent;
  };
  if (flags.participants && flags.participants !== true) {
    for (const part of String(flags.participants).split(',').filter(Boolean)) {
      const [role, agent] = part.split('=').map((x) => x?.trim());
      if (!role || !agent) erreurs.push(`« ${part} » : format attendu rôle=agent`); else poser(role, agent);
    }
  }
  if (typeof flags.arbitre === 'string') poser('arbitre', flags.arbitre);
  if (typeof flags.synthese === 'string') poser('synthese', flags.synthese);
  if (typeof flags['priorite-recherche'] === 'string') {
    const liste = flags['priorite-recherche'].split(',').map((x) => x.trim()).filter(Boolean);
    for (const n of liste) if (!c.agents?.[n]) erreurs.push(`priorité : agent inconnu « ${n} »`);
    m.priorite_recherche = liste;
  }
  if (flags['autoriser-payant']) {
    const f = (c.v4.fournisseurs ??= {});
    f.categories_autorisees = [...new Set([...(f.categories_autorisees ?? ['local', 'gratuit', 'abonnement']), 'api_payant'])];
  }
  return {config: c, erreurs};
}
