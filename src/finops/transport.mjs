// DUEL V4 — transmission des mesures à FINOPS, découplée du moteur.
// Transport « commande » : une commande locale reçoit {lot_id, mesures} en JSON sur stdin et répond en JSON sur stdout
// {acceptes: [ids], doublons: [ids], rejetes: [{mesure_id, raison}]}. DUEL n'importe rien de FINOPS.
// Sans transport configuré : statut « local_seul » (les mesures restent dans le registre local, rien n'est perdu).
import {runBounded, tryJson, sha256} from '../util.mjs';

export function transportCommande({cmd, cwd, timeoutMs = 60000}) {
  if (!Array.isArray(cmd) || !cmd.length) throw new Error('transport commande : cmd = [exécutable, ...arguments] requis');
  return {
    nom: 'commande',
    async envoyer(mesures) {
      const lot_id = sha256(mesures.map((m) => m.mesure_id).join(',')).slice(0, 16);
      const r = await runBounded(cmd[0], cmd.slice(1), {cwd, input: JSON.stringify({lot_id, mesures}), timeoutMs});
      if (r.timedOut) throw new Error('FINOPS : délai dépassé');
      const rep = tryJson(r.stdout.trim());
      if (r.code !== 0 || !rep || !Array.isArray(rep.acceptes)) throw new Error(`FINOPS indisponible ou réponse invalide (code ${r.code}) : ${(r.stderr || r.stdout).slice(0, 200)}`);
      return {acceptes: rep.acceptes, doublons: rep.doublons ?? [], rejetes: rep.rejetes ?? []};
    },
  };
}

export function creerTransport(config) {
  const t = config.v4?.finops?.transport;
  if (!t || !t.type) return null;
  if (t.type === 'commande') return transportCommande(t);
  throw new Error(`transport FINOPS inconnu : ${t.type}`);
}

// Envoie les mesures non acquittées. Une panne de FINOPS n'efface rien : tout reste en attente pour réconciliation.
export async function synchroniser(ledger, transport, {lotMax = 200} = {}) {
  const attente = ledger.pending();
  if (!transport) return {statut: attente.length ? `local_seul (${attente.length} en attente)` : 'local_seul', envoyees: 0, en_attente: attente.length};
  if (!attente.length) return {statut: 'synchronise', envoyees: 0, en_attente: 0};
  let acceptes = 0, doublons = 0, rejetes = 0;
  try {
    for (let i = 0; i < attente.length; i += lotMax) {
      const rep = await transport.envoyer(attente.slice(i, i + lotMax));
      ledger.acquitter([...rep.acceptes, ...rep.doublons]);
      ledger.rejeter(rep.rejetes);
      acceptes += rep.acceptes.length; doublons += rep.doublons.length; rejetes += rep.rejetes.length;
    }
  } catch (e) {
    const reste = ledger.pending().length;
    return {statut: `indisponible (${reste} en attente, conservées localement)`, erreur: String(e.message), envoyees: acceptes, en_attente: reste};
  }
  const reste = ledger.pending().length;
  return {statut: rejetes ? `synchronise avec ${rejetes} rejet(s)` : reste ? `partiel (${reste} en attente)` : 'synchronise', envoyees: acceptes + doublons, acceptes, doublons, rejetes, en_attente: reste};
}
