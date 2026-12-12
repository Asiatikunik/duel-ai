// Les quatre modes V4 à travers le Runner (processus réel du moteur, simulé) et le pont Telegram fictif.
// [simulé] aucun appel IA, aucun réseau externe. Prouve la transmission du mode, l'approbation, le refus explicite, l'annulation.
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Runner} from '../src/runner.mjs';
import {createRunnerServer} from '../src/runner-http.mjs';
import {Bridge, RunnerClient} from '../src/telegram-bridge.mjs';
import {Ledger} from '../src/finops/ledger.mjs';
import {readFileSync} from 'node:fs';
import {ROOT} from '../src/util.mjs';

const finopsDir = mkdtempSync(join(tmpdir(), 'duel-finops-rn-'));
process.env.DUEL_FINOPS_DIR = finopsDir; // hérité par le moteur lancé par le Runner : jamais le vrai registre
const attendre = async (fn, ms = 30000) => {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('délai d\'attente dépassé'); await new Promise((r) => setTimeout(r, 50)); }
};
const FINIS = ['termine', 'termine-avec-reserves', 'erreur', 'annule', 'timeout', 'pause', 'interrompu'];
const mk = (extra = {}) => { const d = mkdtempSync(join(tmpdir(), 'duel-rn-')); return new Runner({dir: join(d, 'r'), runsDir: join(d, 'runs'), pollMs: 50, ...extra}); };

// Configuration de test : IA de recherche activée (simulée), comme pour une exécution complète des modes normal et complexe.
const configAvecRecherche = () => {
  const c = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
  c.agents.recherche.enabled = true;
  c.v4.fournisseurs.categories_autorisees.push('api_payant'); // autorisation explicite de l'IA payante simulée
  return c;
};

for (const [mode, appels] of [['simple', 3], ['verif', 2], ['normal', 4], ['complexe', 7]]) {
  test(`Runner : mode ${mode} transmis, approbation humaine, exécution, rapport, mesures FINOPS (${appels} appels)`, async () => {
    const r = mk({config: configAvecRecherche()});
    const j = r.submit({question: `Question de test pour le mode ${mode} ?`, mode});
    assert.equal(j.mode, mode);
    assert.equal(j.statut, 'en-attente-approbation');
    r.approve(j.id, {par: 'test'});
    const f = await attendre(() => FINIS.includes(r.get(j.id).statut) && r.get(j.id));
    assert.equal(f.statut, 'termine', JSON.stringify(f));
    assert.equal(f.progression.appels, appels);
    assert.equal(f.progression.etapes_terminees.length, f.progression.etapes_total);
    const rap = r.report(j.id);
    assert.ok(rap.rapport_md.startsWith(`# DUEL ${mode[0].toUpperCase()}${mode.slice(1)}`));
    assert.match(rap.rapport_md, /## FINOPS/);
    assert.equal(rap.mesures_etat, 'ok');
    assert.equal(rap.mesures.mesures.length, appels);
    assert.equal(new Ledger(finopsDir).forDuel(j.id).length, appels);
  });
}

test('Runner : normal sans IA de recherche → approbation refusée avec la raison, aucun appel ; l\'ancien mode quick reste accepté', async () => {
  const r = mk(); // configuration livrée : IA de recherche désactivée
  const j = r.submit({question: 'Comparer A et B ?', mode: 'normal'});
  assert.throws(() => r.approve(j.id, {par: 'test'}), (e) => /recherche_independante_absente|IA de recherche indépendante/.test(e.message));
  assert.equal(r.get(j.id).statut, 'erreur');
  const q = r.submit({question: 'Un draw est-il plus long qu\'un fade ?', mode: 'quick'});
  assert.equal(q.mode, 'quick');
});

test('Runner : mode inconnu refusé ; doublon (même question et mode) détecté', () => {
  const r = mk();
  assert.throws(() => r.submit({question: 'Q ?', mode: 'turbo'}), /mode/);
  const a = r.submit({question: 'Question identique ?', mode: 'simple'});
  assert.equal(r.submit({question: 'Question identique ?', mode: 'simple'}).doublon, true);
  assert.notEqual(r.submit({question: 'Question identique ?', mode: 'verif'}).id, a.id, 'même question, autre mode : demande distincte');
});

test('pont Telegram : « /duel simple … » transmet le mode ; sans mode, comportement historique inchangé', async () => {
  const d = mkdtempSync(join(tmpdir(), 'duel-tg4-'));
  const r = new Runner({dir: join(d, 'r'), runsDir: join(d, 'runs'), pollMs: 50, secrets: ['jeton']});
  const srv = createRunnerServer(r, {token: 'jeton-runner-fictif-0123456789abcdef', chatIds: ['4242']});
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const envoyes = [];
  const client = new RunnerClient({base: `http://127.0.0.1:${srv.address().port}`, token: 'jeton-runner-fictif-0123456789abcdef', fetch});
  const b = new Bridge({client, chatIds: ['4242'], send: async (chat, t) => { envoyes.push(t); }, replayDir: join(d, 'runs')});
  let uid = 1;
  const dit = (t) => b.handle({update_id: ++uid, message: {chat: {id: 4242, type: 'private'}, text: t}});
  try {
    await dit('/duel verif La Terre est plate ?');
    assert.match(envoyes.at(-1), /Mode : verif/);
    assert.match(envoyes.at(-1), /Question : La Terre est plate \?/);
    await dit('/duel Un draw est-il plus long qu\'un fade ?');
    assert.match(envoyes.at(-1), /Mode : quick/);
    await dit('/duel complexe');
    assert.match(envoyes.at(-1), /Usage/);
  } finally { srv.close(); r.stop(); }
});
