// node bench/cli.mjs --simulate [--systemes=a,b] [--out=<dossier>]   exécute le banc SIMULÉ (aucun appel réel, aucun score de qualité).
// --reel est volontairement NON implémenté dans cette livraison : un run réel exige un accord explicite, un budget FINOPS et un juge indépendant.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {agregerBanc, lancerBanc, SYSTEMES} from './bench.mjs';

const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, ...v] = a.slice(2).split('='); return [k, v.length ? v.join('=') : true]; }));
if (flags.reel) { console.error('Refusé : le banc réel n\'est pas activé (accord, budget FINOPS et juge indépendant requis).'); process.exit(3); }
if (!flags.simulate) { console.error('Usage : node bench/cli.mjs --simulate [--systemes=gpt_seul,duel_simple] [--out=dossier]'); process.exit(1); }
const racine = join(fileURLToPath(import.meta.url), '..', '..');
const config = JSON.parse(readFileSync(join(racine, 'config.json'), 'utf8'));
config.agents.recherche.enabled = true; config.sources.verifier = false;
config.v4.fournisseurs.categories_autorisees = ['local', 'gratuit', 'abonnement', 'api_payant']; // simulation : aucune dépense possible
const systemes = flags.systemes ? SYSTEMES.filter((s) => String(flags.systemes).split(',').includes(s.id)) : SYSTEMES;
const r = await lancerBanc({config, systemes, sortie: flags.out === true ? null : flags.out ?? null});
console.log(JSON.stringify({dossier: r.dossier, manifeste: r.manifeste, agregat: agregerBanc(r.lignes)}, null, 2));
