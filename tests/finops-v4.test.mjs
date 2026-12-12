// Tests FINOPS V4 : mesures (inconnues préservées), registre durable idempotent, budget avant/pendant, 
// et ingestion de bout en bout dans le module Python de FINOPS (base SQLite temporaire isolée).
// Niveaux de preuve : [simulé] adaptateurs simulés ; [local] vraie ingestion FINOPS en processus séparé ; JAMAIS un fournisseur réel.
import assert from 'node:assert/strict';
import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {Ledger} from '../src/finops/ledger.mjs';
import {buildMesure, coutEquivalent, mesureId, mesuresDepuisJournal} from '../src/finops/mesures.mjs';
import {BudgetRefus, verifierAvantAppel} from '../src/finops/budget.mjs';
import {synchroniser, transportCommande} from '../src/finops/transport.mjs';
import {buildRegistry, choisirRecherche} from '../src/providers.mjs';
import {Run} from '../src/store.mjs';
import {baseConfig, adaptersFor, appelsDe, go, tmp} from './helpers-v4.mjs';

const FINOPS_DIR = process.env.FINOPS_REPO || join(process.env.USERPROFILE || process.env.HOME || '', 'Projets', 'FinOps');
const PYTHON = (() => {
  for (const c of [process.env.PYTHON, join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python313', 'python.exe'), 'python3', 'python']) {
    if (!c) continue;
    const r = spawnSync(c, ['-c', 'import sqlite3'], {encoding: 'utf8'});
    if (r.status === 0) return c;
  }
  return null;
})();
const finopsDispo = Boolean(PYTHON) && existsSync(join(FINOPS_DIR, 'finops_duel', 'store.py'));
const skipFinops = finopsDispo ? false : 'module FINOPS (Python) introuvable : définir FINOPS_REPO et PYTHON';

const base = (o = {}) => ({duelId: 'd', appelId: 'a', mode: 'simple', agent: 'gpt', agentCfg: {fournisseur: 'OpenAI', facturation: {mode: 'abonnement'}}, modele: 'm',
  debut: '2026-12-03T10:00:00.000Z', fin: '2026-12-03T10:00:02.000Z', durationSec: 2, ok: true, ...o});

test('mesure : donnée inconnue = null (jamais 0), identifiant déterministe par tentative', () => {
  const m = buildMesure(base({usage: null}));
  assert.equal(m.tokens.sortie, null);
  assert.equal(m.tokens.entree_totale, null);
  assert.equal(m.recherches_web, null);
  assert.equal(m.cout.equivalent_api_usd, null);
  assert.equal(m.provenance.tokens, 'inconnu');
  assert.equal(mesureId('d', 'a', 1), mesureId('d', 'a', 1));
  assert.notEqual(mesureId('d', 'a', 1), mesureId('d', 'a', 2));
});

test('mesure : équivalent API ≠ marginal réel ≠ abonnement ; simulation marquée donnees_reelles=false', () => {
  const usage = {entree: 1000, entree_neuve: 1000, cache_lu: 0, sortie: 500, recherches_web: 1};
  const abo = buildMesure(base({usage}));
  assert.equal(abo.cout.marginal_reel_usd, 0);
  assert.equal(abo.cout.source_marginal, 'forfait_declare');
  assert.equal(abo.cout.equivalent_api_usd, null, 'sans tarif ni coût CLI, l\'équivalent reste inconnu');
  const cfg = {v4: {finops: {tarifs: {m: {date: '2026-12-03', entree_par_mtok: 1, sortie_par_mtok: 2, recherche_par_millier: 10}}}}};
  const avecTarif = buildMesure(base({usage, config: cfg}));
  assert.equal(avecTarif.cout.equivalent_api_usd, 0.001 + 0.001 + 0.01);
  assert.match(avecTarif.cout.source_equivalent, /tarif_config:2026-12-03/);
  const paye = buildMesure(base({agentCfg: {fournisseur: 'Perplexity', facturation: {mode: 'api_payant'}}, usage: {...usage, cout_reel_usd: 0.0123}}));
  assert.equal(paye.cout.marginal_reel_usd, 0.0123);
  assert.equal(paye.cout.source_marginal, 'fournisseur');
  const payeInconnu = buildMesure(base({agentCfg: {fournisseur: 'Perplexity', facturation: {mode: 'api_payant'}}, usage: null, ok: false, errorKind: 'delai'}));
  assert.equal(payeInconnu.cout.marginal_reel_usd, null, 'un appel payant sans coût connu n\'est pas converti en 0');
  const sim = buildMesure(base({usage, nature: 'simulation'}));
  assert.equal(sim.donnees_reelles, false);
  assert.equal(sim.provenance.tokens, 'simule');
  assert.equal(coutEquivalent({entree_neuve: null, sortie: 5}, {entree_par_mtok: 1, sortie_par_mtok: 1}), null);
});

test('registre local : durable, idempotent, ligne finale tronquée tolérée mais comptée', () => {
  const dir = tmp('duel-finops-');
  const l = new Ledger(dir);
  const m = buildMesure(base({usage: {entree: 1, entree_neuve: 1, sortie: 1}}));
  assert.equal(l.record(m).doublon, false);
  assert.equal(l.record(m).doublon, true);
  appendFileSync(l.file, '{"format":"duel-mesures/2","mesure_id":"tron');
  const l2 = new Ledger(dir); // nouveau processus simulé : relecture du disque
  assert.equal(l2.all().length, 1);
  assert.equal(l2.corrompues(), 1);
  assert.throws(() => l2.record({format: 'x'}), /invalide/);
});

test('budget : paiement à l\'usage refusé sans budget configuré ni plafond par appel (jamais de repli silencieux)', () => {
  const ledger = new Ledger(tmp('duel-finops-'));
  const cfg = baseConfig();
  const agent = cfg.agents.recherche;
  assert.throws(() => verifierAvantAppel({ledger, agentName: 'recherche', agentCfg: agent, config: cfg}), (e) => e instanceof BudgetRefus && e.code === 'budget_non_configure');
  const c2 = baseConfig({v4: {finops: {budgets: {api_payant: {max_usd_jour: 1}}}}});
  c2.agents.recherche.facturation = {mode: 'api_payant'};
  assert.throws(() => verifierAvantAppel({ledger, agentName: 'recherche', agentCfg: c2.agents.recherche, config: c2}), (e) => e.code === 'plafond_appel_inconnu');
});

test('budget : plafond du jour, réserve des appels en vol, pire cas pour un coût inconnu, simulation exemptée', () => {
  const ledger = new Ledger(tmp('duel-finops-'));
  const cfg = baseConfig({v4: {finops: {budgets: {api_payant: {max_usd_jour: 0.12}}}}});
  const ag = cfg.agents.recherche;
  const ok = (engage) => verifierAvantAppel({ledger, agentName: 'recherche', agentCfg: ag, config: cfg, engage});
  assert.ok(ok({usd: 0, appels: {}}).ok);
  assert.ok(ok({usd: 0.05, appels: {}}).ok);
  assert.throws(() => ok({usd: 0.10, appels: {}}), (e) => e.code === 'budget_jour', 'appels en vol réservés');
  const maintenant = new Date().toISOString();
  ledger.record(buildMesure({duelId: 'x', appelId: 'p', mode: 'normal', agent: 'recherche', agentCfg: ag, modele: 'perplexity/sonar', debut: maintenant, usage: null, ok: false, errorKind: 'delai'}));
  ledger.record(buildMesure({duelId: 'x', appelId: 'p2', mode: 'normal', agent: 'recherche', agentCfg: ag, modele: 'perplexity/sonar', debut: maintenant, usage: null, ok: false, errorKind: 'delai'}));
  assert.throws(() => ok({usd: 0, appels: {}}), (e) => e.code === 'budget_jour', '2 mesures de coût inconnu comptées au pire cas (2 × 0,05 $)');
  assert.ok(verifierAvantAppel({ledger, agentName: 'recherche', agentCfg: ag, config: cfg, nature: 'simulation'}).simule);
});

test('budget avant exécution : Normal avec IA payante refusé (pause « budget ») sans aucun appel si aucun budget', async () => {
  const r = await go('normal', 'Comparer A et B.', {reel: true});
  assert.equal(r.res.statut, 'pause');
  assert.equal(r.res.code, 'budget_non_configure');
  assert.equal(appelsDe(r.adapters).length, 0, 'aucun appel parti, y compris vers GPT et Claude');
});

test('budget pendant l\'exécution : un coût réel supérieur à la réserve bloque l\'appel payant suivant, reprise possible après relèvement', async () => {
  const cfg = baseConfig({v4: {finops: {budgets: {api_payant: {max_usd_jour: 0.2}}}}});
  const ledger = new Ledger(tmp('duel-finops-'));
  const fake = {recherche: {cout_reel_usd: 0.5}};
  const r = await go('complexe', 'Question ?', {config: cfg, fake, reel: true, ledger});
  assert.equal(r.res.statut, 'pause');
  assert.equal(r.res.code, 'budget_jour');
  const paye = ledger.forDuel(r.run.id).filter((m) => m.agent === 'recherche');
  assert.equal(paye.length, 1, 'un seul appel payant a eu lieu');
  assert.equal(paye[0].cout.marginal_reel_usd, 0.5);
  assert.equal(paye[0].cout.source_marginal, 'fournisseur');
});

test('quotas locaux : plafond d\'appels par jour pour un abonnement', () => {
  const ledger = new Ledger(tmp('duel-finops-'));
  const cfg = baseConfig({v4: {finops: {budgets: {quotas: {gpt: {max_appels_jour: 1}}}}}});
  const args = {ledger, agentName: 'gpt', agentCfg: cfg.agents.gpt, config: cfg};
  assert.ok(verifierAvantAppel(args).ok);
  ledger.record(buildMesure({duelId: 'x', appelId: 'a', mode: 'simple', agent: 'gpt', agentCfg: cfg.agents.gpt, modele: 'm', debut: new Date().toISOString(), usage: null, ok: true}));
  assert.throws(() => verifierAvantAppel(args), (e) => e.code === 'quota_local');
});

test('transport : FINOPS indisponible → mesures conservées en attente, puis réconciliées sans doublon', async () => {
  const ledger = new Ledger(tmp('duel-finops-'));
  ledger.record(buildMesure(base({usage: {entree: 1, entree_neuve: 1, sortie: 1}})));
  const hs = await synchroniser(ledger, transportCommande({cmd: [process.execPath, '-e', 'process.exit(1)'], timeoutMs: 5000}));
  assert.match(hs.statut, /indisponible \(1 en attente/);
  assert.equal(ledger.pending().length, 1);
  const ok = {envoyer: async (ms) => ({acceptes: ms.map((m) => m.mesure_id), doublons: [], rejetes: []})};
  const r = await synchroniser(ledger, ok);
  assert.equal(r.statut, 'synchronise');
  assert.equal(ledger.pending().length, 0);
  assert.equal((await synchroniser(ledger, ok)).envoyees, 0, 'rien à renvoyer');
  assert.equal((await synchroniser(ledger, null)).statut, 'local_seul');
});

test('transport : une mesure rejetée par FINOPS est conservée avec sa raison et jamais renvoyée en boucle', async () => {
  const ledger = new Ledger(tmp('duel-finops-'));
  const m = buildMesure(base({usage: null}));
  ledger.record(m);
  const r = await synchroniser(ledger, {envoyer: async () => ({acceptes: [], doublons: [], rejetes: [{mesure_id: m.mesure_id, raison: 'format'}]})});
  assert.match(r.statut, /1 rejet/);
  assert.equal(ledger.pending().length, 0);
  assert.equal(ledger.rejetees()[0].raison, 'format');
});

test('journal → mesures : reconstruction idempotente (pont pour les anciennes exécutions et reprise de collecte)', async () => {
  const r = await go('simple', 'Question ?');
  const run = new Run(r.run.id, r.runsDir);
  const refaites = mesuresDepuisJournal(run, r.config);
  assert.equal(refaites.length, 3);
  const ledger2 = new Ledger(tmp('duel-finops-'));
  for (const m of refaites) ledger2.record(m);
  for (const m of refaites) assert.equal(ledger2.record(m).doublon, true);
  assert.deepEqual(new Set(refaites.map((m) => m.mesure_id)), new Set(r.ledger.forDuel(r.run.id).map((m) => m.mesure_id)), 'mêmes identifiants que la collecte directe');
});

// ---- Perplexity (API Agent) : fetch simulé, JAMAIS d'appel réel ----

// ---- Ingestion FINOPS réelle (module Python, base SQLite temporaire) ----
const finops = (db, args, input) => spawnSync(PYTHON, ['-m', 'finops_duel', ...args, '--db', db], {cwd: FINOPS_DIR, input, encoding: 'utf8'});

test('[local] FINOPS reçoit, persiste et agrège les quatre modes ; ré-import et retries sans double comptage', {skip: skipFinops}, async () => {
  const db = join(tmp('duel-finops-db-'), 'duel.sqlite');
  const ledger = new Ledger(tmp('duel-finops-'));
  // Transport RÉEL du moteur (commande Python de FINOPS lancée depuis son dépôt), base SQLite temporaire.
  const relais = transportCommande({cmd: [PYTHON, '-m', 'finops_duel', 'ingest', '--db', db], cwd: FINOPS_DIR, timeoutMs: 30000});
  const attendu = {simple: 3, verif: 2, normal: 4, complexe: 7};
  const ids = {};
  for (const mode of Object.keys(attendu)) {
    const rr = await go(mode, 'Question de test ?', {ledger, transport: relais, fake: mode === 'simple' ? {gpt: {failOnce: {v4_reponse: 'erreur'}}} : {}});
    assert.match(rr.res.statut_finops, /^synchronise/, `${mode} : ${rr.res.statut_finops}`);
    ids[mode] = rr.run.id;
    assert.equal(rr.run.has('rapport.md'), true);
  }
  const etat = JSON.parse(finops(db, ['etat']).stdout);
  assert.equal(etat.mesures, 3 + 1 + 2 + 4 + 7, 'chaque tentative est persistée (le retry de Simple compte une fois)');
  // Nouvel envoi de tout le registre : FINOPS répond « doublon », le total ne bouge pas.
  const rep = JSON.parse(finops(db, ['ingest'], JSON.stringify({lot_id: 'rejeu', mesures: ledger.all()})).stdout);
  assert.equal(rep.acceptes.length, 0);
  assert.equal(rep.doublons.length, etat.mesures);
  assert.equal(JSON.parse(finops(db, ['etat']).stdout).mesures, etat.mesures);
  // Agrégation par mode (simulations incluses sur demande) et rapport consultable.
  const rap = finops(db, ['rapport', '--par', 'mode', '--simule']);
  for (const mode of Object.keys(attendu)) assert.match(rap.stdout, new RegExp(`- ${mode} :`));
  assert.match(rap.stdout, /inconnu/, 'les coûts inconnus restent inconnus');
  assert.doesNotMatch(finops(db, ['rapport', '--par', 'mode']).stdout, /- simple :/, 'les simulations n\'entrent pas dans les statistiques réelles');
  // Exploitable pour les budgets : sans budget → refus (code 4).
  assert.equal(finops(db, ['budget']).status, 4);
});

test('[local] FINOPS arrêté pendant le run → mesures gardées, puis réconciliation après redémarrage', {skip: skipFinops}, async () => {
  const db = join(tmp('duel-finops-db-'), 'duel.sqlite');
  const ledger = new Ledger(tmp('duel-finops-'));
  const panne = {envoyer: async () => { throw new Error('FINOPS arrêté'); }};
  const rr = await go('verif', 'Affirmation ?', {ledger, transport: panne});
  assert.match(rr.res.statut_finops, /indisponible \(2 en attente/);
  assert.match(rr.run.read('rapport.md'), /Statut FINOPS : indisponible/);
  const r = finops(db, ['ingest'], JSON.stringify({lot_id: 'rec', mesures: ledger.pending()}));
  assert.equal(JSON.parse(r.stdout).acceptes.length, 2);
});

test('config.exemple.json : JSON valide, aucun secret, transport instanciable', async () => {
  const brut = readFileSync(join(import.meta.dirname, '..', 'config.exemple.json'), 'utf8');
  const c = JSON.parse(brut);
  assert.doesNotMatch(brut, /(sk|pplx|rk)-[A-Za-z0-9]{8,}|Bearer /);
  const {creerTransport} = await import('../src/finops/transport.mjs');
  assert.equal(creerTransport(c).nom, 'commande');
  assert.equal(creerTransport({}), null);
});
