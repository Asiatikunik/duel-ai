// Garde des tests, chargé par « npm test » (node --import) : toute sortie réseau hors de la machine est refusée ET fait
// échouer le processus de test, même si le code testé rattrape l'erreur. Les connexions loopback restent permises, y
// compris par un résolveur injecté (tests SSRF). Ce n'est pas un bac à sable : un processus lancé avec un environnement
// réduit, ou un programme non Node, n'est pas couvert.
import dns from 'node:dns';
import {syncBuiltinESMExports} from 'node:module';
import net from 'node:net';

const locale = (h) => /^(localhost|::1|(::ffff:)?127(\.\d{1,3}){3})$/i.test(String(h));
const violations = [];
function refus(cible) {
  if (!violations.length) process.on('exit', () => {
    process.stderr.write(`GARDE RÉSEAU : sortie externe non simulée vers ${[...new Set(violations)].join(', ')}\n`);
    process.exitCode = 1;
  });
  violations.push(cible);
  return Object.assign(new Error(`garde réseau : sortie externe refusée (${cible})`), {code: 'EGARDERESEAU'});
}

const connecter = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect() passe des arguments déjà normalisés ([options, rappel]) ; socket.connect() les passe tels quels.
  const a = Array.isArray(args[0]) ? args[0][0] : args[0];
  const o = a && typeof a === 'object' ? a : typeof a === 'string' && !(Number(a) >= 0) ? {path: a} : {port: a, host: typeof args[1] === 'string' ? args[1] : undefined};
  if (o.path) return connecter.apply(this, args); // socket local ou tube nommé
  const host = o.host ?? 'localhost';
  if (locale(host)) return connecter.apply(this, args);
  if (!net.isIP(host) && typeof o.lookup === 'function') {
    const resoudre = o.lookup; // résolveur injecté : on contrôle l'adresse obtenue, avant toute connexion
    o.lookup = (nom, options, cb) => resoudre(nom, options, (err, adresse, famille) => {
      if (err) return cb(err);
      const externe = [adresse].flat().map((x) => x.address ?? x).find((x) => !locale(x));
      return externe ? cb(refus(`${nom} (${externe})`)) : cb(null, adresse, famille);
    });
    return connecter.apply(this, args);
  }
  const erreur = refus(host);
  process.nextTick(() => this.destroy(erreur));
  return this;
};

for (const api of [dns, dns.promises]) {
  const lookup = api.lookup;
  api.lookup = function (nom, ...reste) {
    if (locale(nom) || net.isIP(nom)) return lookup.call(this, nom, ...reste);
    const erreur = refus(nom);
    const cb = reste.at(-1);
    if (typeof cb === 'function') return process.nextTick(cb, erreur);
    return Promise.reject(erreur);
  };
}
syncBuiltinESMExports();

// Les processus Node enfants qui héritent de l'environnement sont gardés eux aussi.
const option = `--import=${import.meta.url}`;
if (!process.env.NODE_OPTIONS?.includes(option)) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} ${option}`.trim();
