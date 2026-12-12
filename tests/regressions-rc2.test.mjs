// Régressions du second contrôle indépendant (RC1 → RC2) : réserve des coûts inconnus et horodatages des mesures.
// Tout est local : aucun fournisseur n'est appelé.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {runBounded} from '../src/util.mjs';
import {BudgetRefus, verifierAvantAppel} from '../src/finops/budget.mjs';
import {Ledger} from '../src/finops/ledger.mjs';
import {buildMesure, mesuresDepuisJournal} from '../src/finops/mesures.mjs';
import {tmp} from './helpers-v4.mjs';

const payant = (cap) => ({facturation: {mode: 'api_payant', cout_max_par_appel_usd: cap}});
const budget = (api_payant, quotas = {}) => ({v4: {finops: {budgets: {api_payant, quotas}}}});
const code = (c) => (e) => e instanceof BudgetRefus && e.code === c;
const mesure = (cap, extra = {}) => buildMesure({duelId: 'd', appelId: 'a', mode: 'simple', agent: 'cher', agentCfg: payant(cap),
  debut: new Date().toISOString(), ok: false, errorKind: 'delai', usage: null, ...extra});
const avant = (ledger, cap, config) => verifierAvantAppel({ledger, agentName: 'econome', agentCfg: payant(cap), config});

test('flux : un refus sur stderr sans saut de ligne final est pris en compte, sans observateur stdout', async () => {
  const res = await runBounded(process.execPath, ['-e', "process.stderr.write('a\\ninterdit')"], {timeoutMs: 20000,
    onErrLine: (l) => (l === 'interdit' ? 'refus-stderr' : null)});
  assert.equal(res.killedReason, 'refus-stderr');
});

test('coût inconnu : le plafond de la tentative d\'origine reste réservé face à un agent moins cher', () => {
  const ledger = new Ledger(tmp());
  ledger.record(mesure(1));
  assert.throws(() => avant(ledger, 0.01, budget({max_usd_jour: 0.1})), code('budget_jour'));
  assert.throws(() => avant(ledger, 0.01, budget({max_usd_mois: 0.1})), code('budget_mois'));
});

test('coût inconnu sans réserve d\'origine : refus prudent', () => {
  const ledger = new Ledger(tmp());
  const m = mesure(1);
  delete m.cout.reserve_usd; // mesure écrite par une version antérieure
  writeFileSync(ledger.file, `${JSON.stringify(m)}\n`);
  assert.throws(() => avant(ledger, 0.01, budget({max_usd_jour: 100})), code('reserve_historique_inconnue'));
});

test('reprise depuis le journal : la réserve vient du journal, jamais de la configuration actuelle', () => {
  const evenement = (extra) => ({type: 'appel', appel_id: 'a', agent: 'cher', ok: false, errorKind: 'delai', usage: null,
    startedAt: new Date().toISOString(), ...extra});
  const reprise = (e) => mesuresDepuisJournal({id: 'd', events: () => [e]}, {agents: {cher: payant(0.01)}})[0];
  assert.equal(reprise(evenement({reserve_usd: 1})).cout.reserve_usd, 1);
  assert.equal(reprise(evenement({})).cout.reserve_usd, null);
});

for (const debut of ['2026-99-99T00:00:00Z', '2026-02-30T10:00:00.000Z', '2026-12-12T24:00:00Z', '2026-12-12', '2026-12-12T10:00:00+02:00', null]) {
  test(`horodatage ${debut} : mesure réelle signalée, budget et quota refusés`, () => {
    const ledger = new Ledger(tmp());
    writeFileSync(ledger.file, `${JSON.stringify({...mesure(0.05), debut})}\n`);
    assert.equal(ledger.corrompues(), 1);
    assert.throws(() => avant(ledger, 0.05, budget({max_usd_jour: 1})), code('registre_incomplet'));
    assert.throws(() => verifierAvantAppel({ledger, agentName: 'local', agentCfg: {facturation: {mode: 'abonnement'}},
      config: budget(null, {local: {max_appels_jour: 5}})}), code('registre_incomplet'));
  });
}

test('horodatage valide (29 février) accepté ; une mesure mal datée n\'est pas réécrite à chaque reprise', () => {
  const ledger = new Ledger(tmp());
  ledger.record(mesure(0.05, {appelId: 'b', debut: '2028-02-29T23:59:59.999Z'}));
  assert.equal(ledger.corrompues(), 0);
  const fausse = {...mesure(0.05), debut: '2026-99-99T00:00:00Z'};
  ledger.record(fausse);
  ledger.record(fausse);
  assert.equal(readFileSync(ledger.file, 'utf8').trim().split('\n').length, 2);
  assert.equal(ledger.corrompues(), 1);
});
