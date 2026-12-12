// Aides des tests V4 : dossiers temporaires isolés, configuration clonée, adaptateurs simulés. Aucun appel réel, aucun réseau.
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildAdapters} from '../src/adapters/index.mjs';
import {Ledger} from '../src/finops/ledger.mjs';
import {lancerV4, preparerV4} from '../src/modes/index.mjs';
import {Run} from '../src/store.mjs';
import {ROOT} from '../src/util.mjs';

export const tmp = (p = 'duel-v4-') => mkdtempSync(join(tmpdir(), p));
const clone = (o) => JSON.parse(JSON.stringify(o));
const fusion = (a, b) => {
  for (const [k, v] of Object.entries(b ?? {})) a[k] = v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' ? fusion(a[k], v) : v;
  return a;
};

export function baseConfig(patch = {}, {recherche = true} = {}) {
  const c = clone(JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8')));
  c.agents.recherche.enabled = recherche;
  // Les tests historiques exercent l'IA payante simulée : on l'autorise explicitement (la config livrée l'interdit en sélection automatique).
  c.v4.fournisseurs.categories_autorisees = ['local', 'gratuit', 'abonnement', 'api_payant'];
  c.sources.verifier = false;
  return fusion(c, patch);
}

// reel : les adaptateurs simulés se déclarent « réels » (nom ≠ fake) pour exercer budget et coûts comme en exécution réelle.
export function adaptersFor(config, fake = {}, {reel = false} = {}) {
  const ad = buildAdapters(config, {simulate: true, fake});
  if (!reel) return ad;
  return Object.fromEntries(Object.entries(ad).map(([k, a]) => [k, {...a, name: 'test-reel', available: () => true}]));
}

// Pages simulées : une exécution « reel » vérifie les sources, qui ne doivent jamais être demandées à Internet.
export const pageSimulee = async () => new Response('<html><body>page simulée</body></html>', {status: 200, headers: {'content-type': 'text/html'}});

export const appelsDe = (ad) => Object.values(ad).flatMap((a) => a.v4calls ?? []);

export async function go(mode, question, {config = baseConfig(), fake = {}, options = {}, reel = false, id = `t-${mode}-${Math.random().toString(36).slice(2, 7)}`, ledger, runsDir, transport = null, resume = null, fetchImpl = null} = {}) {
  runsDir ??= tmp();
  ledger ??= new Ledger(tmp('duel-finops-'));
  if (reel) fetchImpl ??= pageSimulee;
  const ad = resume?.adapters ?? adaptersFor(config, fake, {reel});
  const run = resume?.run ?? new Run(id, runsDir);
  if (!resume) preparerV4(run, {question, mode, config, adapters: ad, options});
  const res = await lancerV4(run, {adapters: ad, ledger, transport, maintenant: true, fetchImpl});
  return {run, res, ledger, adapters: ad, config, runsDir};
}
