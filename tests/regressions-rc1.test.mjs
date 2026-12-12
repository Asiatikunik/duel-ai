// Régressions de l'audit indépendant (RC1) : fin de flux sans saut de ligne et registre FINOPS incomplet.
// Tout est local : aucun fournisseur n'est appelé.
import assert from 'node:assert/strict';
import {appendFileSync, writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {runBounded} from '../src/util.mjs';
import {Ledger} from '../src/finops/ledger.mjs';
import {buildMesure} from '../src/finops/mesures.mjs';
import {BudgetRefus, verifierAvantAppel} from '../src/finops/budget.mjs';
import {tmp} from './helpers-v4.mjs';

// Fin de flux : la dernière ligne sans saut de ligne doit atteindre les observateurs (stdout et stderr).
test('flux : la dernière ligne sans saut de ligne est transmise à l\'observateur, qui peut refuser l\'appel', async () => {
  const vues = [];
  const res = await runBounded(process.execPath, ['-e', "process.stdout.write('a\\nb'); process.stderr.write('e')"], {timeoutMs: 20000,
    onLine: (l) => { vues.push(l); return l === 'b' ? 'interdit' : null; }, onErrLine: (l) => { vues.push(`err:${l}`); return null; }});
  assert.equal(res.killedReason, 'interdit');
  assert.deepEqual(vues.filter((v) => !v.startsWith('err:')), ['a', 'b']);
});

const PAYANT = {facturation: {mode: 'api_payant', cout_max_par_appel_usd: 0.05}};
const ABO = {facturation: {mode: 'abonnement'}};
const CONFIG = {v4: {finops: {budgets: {api_payant: {max_usd_jour: 1}, quotas: {local: {max_appels_jour: 10}}}}}};
const avant = (ledger, agentName, agentCfg, config = CONFIG) => verifierAvantAppel({ledger, agentName, agentCfg, config});
const mesure = () => buildMesure({duelId: 'd', appelId: 'a', mode: 'simple', agent: 'recherche', agentCfg: PAYANT,
  debut: new Date().toISOString(), ok: true, usage: {cout_reel_usd: 0.01}});
const refus = (e) => e instanceof BudgetRefus && e.code === 'registre_incomplet';

for (const [nom, ligne] of [
  ['ligne tronquée', '{"donnees_reelles":true,"cout":'],
  ['objet qui n\'est pas une mesure', '{}'],
  ['coût négatif', JSON.stringify({...mesure(), cout: {marginal_reel_usd: -5}})],
  ['coût en texte', JSON.stringify({...mesure(), cout: {marginal_reel_usd: '0.5'}})],
  ['mesure payante sans date', JSON.stringify({...mesure(), debut: null})],
]) {
  test(`budget : registre avec ${nom} → appel payant et appel sous quota refusés`, () => {
    const ledger = new Ledger(tmp());
    writeFileSync(ledger.file, `${ligne}\n`);
    assert.equal(ledger.corrompues(), 1);
    assert.throws(() => avant(ledger, 'recherche', PAYANT), refus);
    assert.throws(() => avant(ledger, 'local', ABO), refus);
    assert.equal(avant(ledger, 'claude', ABO).ok, true, 'un abonnement sans plafond local ne dépend pas du registre');
  });
}

test('registre : une mesure ajoutée après une ligne tronquée reste lisible', () => {
  const ledger = new Ledger(tmp());
  appendFileSync(ledger.file, '{"donnees_reelles":true,');
  ledger.record(mesure());
  assert.equal(ledger.all().length, 1);
  assert.equal(ledger.corrompues(), 1);
});

test('budget : plafond ou coût maximal non numérique ou négatif → appel refusé', () => {
  const ledger = new Ledger(tmp());
  const budgets = (b) => ({v4: {finops: {budgets: b}}});
  assert.throws(() => avant(ledger, 'recherche', PAYANT, budgets({api_payant: {max_usd_jour: 'illimite'}})), BudgetRefus);
  assert.throws(() => avant(ledger, 'recherche', PAYANT, budgets({api_payant: {max_usd_mois: -1}})), BudgetRefus);
  assert.throws(() => avant(ledger, 'recherche', {facturation: {mode: 'api_payant', cout_max_par_appel_usd: -1}}), BudgetRefus);
  assert.throws(() => avant(ledger, 'local', ABO, budgets({quotas: {local: {max_appels_jour: 'dix'}}})), BudgetRefus);
});
