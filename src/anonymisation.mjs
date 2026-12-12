// Anonymisation et ordre aléatoire de présentation (V3, option config.v3.anonymisation / config.v3.classement).
//
// Limites assumées : l'anonymisation réduit le biais d'identité et, avec l'ordre aléatoire, le biais de position.
// Elle ne supprime PAS la reconnaissance du style : un modèle peut reconnaître sa propre rédaction, et avec deux
// participants seulement, « l'autre » reste évident. Les correspondances restent dans les métadonnées internes.
//
// L'aléa est pseudo-aléatoire et REPRODUCTIBLE : il est dérivé de « exécution | étape | évaluateur » (SHA-256), pour
// qu'une reprise donne le même ordre et que les tests soient déterministes. Ce n'est pas un secret.
import {createHash} from 'node:crypto';

// mulberry32 initialisé par les 4 premiers octets du SHA-256 de la graine.
export function rng(seed) {
  let a = createHash('sha256').update(String(seed)).digest().readUInt32BE(0);
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Mélange de Fisher-Yates ; ne modifie pas la liste d'origine.
export function shuffled(list, seed) {
  const a = [...list];
  const rand = rng(seed);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const LETTRES = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Réponses à évaluer : « Réponse A », « Réponse B »… attribuées dans un ordre aléatoire.
// Retourne {ordre: [agents dans l'ordre de présentation], label: {agent: 'Réponse A'}, agent: {'Réponse A': agent}}.
export function etiquettesReponses(agents, seed) {
  const ordre = shuffled(agents, `${seed}|reponses`);
  const label = {};
  const agent = {};
  ordre.forEach((ag, i) => { label[ag] = `Réponse ${LETTRES[i]}`; agent[label[ag]] = ag; });
  return {ordre, label, agent};
}

// Participants vus par un évaluateur : lui-même = « toi », les autres = « Participant-X » (lettres tirées au hasard).
export function etiquettesParticipants(agents, self, seed) {
  const autres = shuffled(agents.filter((a) => a !== self), `${seed}|participants`);
  const label = {[self]: 'toi'};
  autres.forEach((ag, i) => { label[ag] = `Participant-${LETTRES[i]}`; });
  return label;
}
