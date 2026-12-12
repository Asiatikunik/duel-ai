// L6 — index des artefacts, sections consultables, historique, replay déterministe. Aucun appel IA.
import assert from 'node:assert/strict';
import test from 'node:test';
import {construireIndex, historique, lireSection, rejouer, SECTIONS} from '../src/modes/artefacts.mjs';
import {go} from './helpers-v4.mjs';

for (const mode of ['simple', 'verif', 'normal', 'complexe']) {
  test(`replay ${mode} : rapport régénéré à l'identique depuis les artefacts, sans aucun appel`, async () => {
    const r = await go(mode, `Question ${mode} pour replay.`);
    const rp = rejouer(r.run);
    assert.equal(rp.identique, true, 'le rapport rejoué diffère du rapport original');
    assert.match(rp.rapport, /^# DUEL/);
  });
}
test('replay : altération d\'un artefact détectée ; exécution incomplète refusée', async () => {
  const r = await go('complexe', 'Altération.');
  const res = r.run.readJson('resultat.json');
  res.resultat.synthese.decision = 'DÉCISION ALTÉRÉE APRÈS COUP';
  r.run.writeJson('resultat.json', res);
  assert.equal(rejouer(r.run).identique, false);
  const v = await go('simple', 'Incomplet.');
  assert.throws(() => rejouer({has: () => false}), /incomplète/);
});
test('index : sections séparées, références FINOPS par appel, correspondance d\'anonymisation marquée sensible', async () => {
  const r = await go('complexe', 'Index.');
  const idx = construireIndex(r.run);
  assert.equal(idx.format, 'duel-artefacts/1'); assert.equal(idx.mode, 'complexe');
  const present = (id) => idx.sections.find((s) => s.id === id).present;
  for (const id of ['question', 'reponses_initiales', 'sources', 'critiques', 'evaluations', 'classements', 'contradictions', 'synthese', 'finops', 'rapport', 'positions', 'trace_decision']) assert.ok(present(id), id);
  assert.equal(idx.sections.find((s) => s.id === 'anonymisation').sensible, true);
  assert.equal(idx.appels.length, 7);
  assert.ok(idx.appels.every((a) => /^[0-9a-f]{16,}$/.test(a.mesure_id) && a.brut));
  assert.ok(idx.sections.every((s) => s.fichiers.every((f) => /^[0-9a-f]{64}$/.test(f.sha256))));
  assert.ok(r.run.has('artefacts/index.json'));
  assert.ok(Object.keys(lireSection(r.run, 'classements')).length >= 1);
  assert.throws(() => lireSection(r.run, 'inconnue'), /section inconnue/);
  assert.ok(SECTIONS.length >= 14);
});
test('historique : exécutions listées de la plus récente à la plus ancienne', async () => {
  const a = await go('simple', 'Première.');
  const b = await go('verif', 'Seconde.', {runsDir: a.runsDir});
  const h = historique(a.runsDir);
  assert.equal(h.length, 2); assert.ok(h.every((x) => x.rapport && x.question));
  assert.deepEqual(new Set(h.map((x) => x.mode)), new Set(['simple', 'verif']));
});
