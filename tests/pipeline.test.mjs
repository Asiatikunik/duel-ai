// Tests d'intégration du pipeline complet avec agents simulés et réseau simulé (aucun appel réel).
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fakeAdapter} from '../src/adapters/fake.mjs';
import {approveRun, execute} from '../src/pipeline.mjs';
import {Run} from '../src/store.mjs';
import {ROOT} from '../src/util.mjs';

const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const cadrage = (mode) => ({reformulation: 'r', intention: 'i', problematique: 'Le draw est-il plus long que le fade ?', ambiguites: [], hypotheses_par_defaut: ['golfeur amateur'],
  perimetre: {inclus: ['physique'], exclus: []}, angles: ['physique', 'pratique'], informations_manquantes: [], profil_utilisateur: null,
  criteres_reussite: ['réponse sourcée'], mode, criteres_arret: [], confidentialite: 'aucune donnée personnelle'});

// Pages simulées : les citations des sources impaires sont présentes, celles des sources paires absentes.
const fakeFetch = async (url) => {
  const m = /exemple\.org\/(\w+)\/source-(\d+)/.exec(url);
  // Pages assez longues pour ne pas être prises pour un obstacle technique (page vide ou chargée par JavaScript).
  const filler = ' Texte de remplissage de la page simulée, sans rapport avec la citation.'.repeat(10);
  const body = m && Number(m[2]) % 2 ? `<html><p>Citation exacte numéro ${m[2]} fournie par ${m[1]} pour le test</p>${filler}</html>` : `<html><p>autre chose</p>${filler}</html>`;
  return new Response(body, {status: 200, headers: {'content-type': 'text/html'}});
};

// Validation réelle (approveRun) : brief, cadrage et configuration figés et empreintés.
function setup(mode, runsDir = mkdtempSync(join(tmpdir(), 'duel-test-')), cfg = config) {
  const run = new Run(`essai-${mode}`, runsDir);
  run.create();
  run.write('prompt-initial.md', 'Est-ce qu\'un draw est plus long qu\'un fade ?\n');
  run.writeJson('cadrage.json', cadrage(mode));
  approveRun(run, {config: cfg, cadrage: cadrage(mode), agents: ['claude', 'gpt']});
  return run;
}
const adapters = (fake = {}) => ({claude: fakeAdapter(fake.claude ?? {}, 'claude'), gpt: fakeAdapter(fake.gpt ?? {}, 'gpt')});
const callsOf = (run, etape) => run.calls().filter((e) => e.etape === etape);

test('mode standard complet : registre, objections, révision, Red Team, synthèse, audit, rapport', async () => {
  const run = setup('standard');
  const res = await execute(run, {config, adapters: adapters(), fetchImpl: fakeFetch});
  assert.equal(res.statut, 'termine');
  const {registre: reg, scores, global} = run.readJson('registre.json');
  // 6 contributions des analyses + 1 conclusion alternative de la Red Team, enregistrée comme hypothèse (lot C, DUEL-010).
  assert.equal(Object.keys(reg.contributions).length, 7);
  assert.equal(Object.values(reg.contributions).filter((c) => c.etape === 'redteam-1' && c.type === 'hypothese' && !c.porteuse).length, 1);
  assert.ok(Object.values(reg.objections).some((o) => o.force_declaree === 'refutation' && o.force === 'affaiblissement'), 'requalification');
  assert.ok(Object.values(reg.contributions).some((c) => c.versions.length === 2), 'une correction');
  assert.ok(Object.values(reg.objections).some((o) => o.statut === 'rejetee'), 'un désaccord persistant');
  assert.ok(Object.values(reg.objections).some((o) => o.etape === 'redteam-1'), 'attaque Red Team');
  assert.ok(Object.values(reg.preuves).some((p) => p.verification?.extrait === 'trouve'));
  assert.ok(Object.values(reg.preuves).some((p) => p.verification?.extrait === 'absent'));
  assert.ok(Number.isInteger(global.indice));
  assert.equal(scores['C-002'].score <= 35, true, 'fait sans source');
  const rapport = run.read('rapport.md');
  for (const h of ['## Réponse', '## Solidité', '## Affirmations importantes', '## Désaccords', '## Traçabilité par IA', '## Audit de fidélité', '## Mesures']) {
    assert.ok(rapport.includes(h), h);
  }
  assert.ok(run.read('dossier.md').includes('## Sources'));
  assert.ok(run.has('mesures.json'));
  assert.equal(run.calls().length, 9, '2 analyses + 2 confrontations + 2 reconstructions + Red Team + synthèse + audit (pas de révision)');
  assert.ok(run.events().some((e) => e.etape === 'revision-1' && e.saute));
});

// Le faux GPT cite encore C-999 après révision : depuis le lot C (DUEL-015), l'exécution se termine « avec réserves ».
test('audit majeur ou contrôle mécanique : révision par GPT ; signalement persistant → terminé avec réserves', async () => {
  const run = setup('standard');
  const res = await execute(run, {config, adapters: adapters({claude: {auditMajeur: true}, gpt: {badId: true}}), fetchImpl: fakeFetch});
  assert.equal(res.statut, 'termine-avec-reserves');
  assert.match(res.reserves.join(), /C-999/);
  assert.match(run.read('rapport.md'), /TERMINÉ AVEC RÉSERVES/);
  assert.equal(run.state().statut, 'termine-avec-reserves');
  assert.equal(callsOf(run, 'revision-1').length, 1);
  const mech = run.readJson('brut/audit-1.mecanique.json');
  assert.ok(mech.some((f) => f.description.includes('C-999')));
  assert.ok(run.read('rapport.md').includes('corrigée après l\'audit'));
});

test('reprise après quota : rien n\'est refait, le prompt figé est renvoyé à l\'identique', async () => {
  const runsDir = mkdtempSync(join(tmpdir(), 'duel-test-'));
  const run = setup('standard', runsDir);
  const r1 = await execute(run, {config, adapters: adapters({gpt: {fail: {confrontation: 'quota'}}}), fetchImpl: fakeFetch});
  assert.equal(r1.statut, 'pause');
  assert.equal(run.state().statut, 'pause');
  assert.ok(run.stepDone('analyse-1'));
  assert.ok(run.stepDone('confrontation-1:claude'), 'la partie réussie de l\'étape est conservée');
  const prompt1 = run.read('brut/confrontation-1.gpt.prompt.md');
  // Avant l'heure annoncée, la reprise est refusée.
  await assert.rejects(execute(new Run(run.id, runsDir), {config, adapters: adapters(), fetchImpl: fakeFetch}), /quota épuisé/);
  const r2 = await execute(new Run(run.id, runsDir), {config, adapters: adapters(), fetchImpl: fakeFetch, maintenant: true});
  assert.equal(r2.statut, 'termine');
  assert.equal(callsOf(run, 'analyse-1').length, 2, 'analyses non refaites');
  assert.equal(callsOf(run, 'confrontation-1').filter((c) => c.agent === 'claude').length, 1);
  assert.equal(run.read('brut/confrontation-1.gpt.prompt.md'), prompt1);
});

test('plafond d\'appels : pause, aucun appel au-delà', async () => {
  const cfg = {...config, modes: {...config.modes, standard: {...config.modes.standard, maxAppels: 3}}};
  const run = setup('standard', undefined, cfg);
  const r = await execute(run, {adapters: adapters(), fetchImpl: fakeFetch});
  assert.equal(r.statut, 'pause');
  assert.match(r.raison, /plafond de 3 appels/);
  assert.equal(run.calls().filter((c) => c.ok).length, 3);
});

test('arrêt de sécurité : exécution suspendue, reprise refusée sans --forcer-reprise', async () => {
  const run = setup('quick');
  const r = await execute(run, {config, adapters: adapters({gpt: {fail: {analyse: 'securite'}}}), fetchImpl: fakeFetch});
  assert.equal(r.statut, 'arret-securite');
  await assert.rejects(execute(run, {config, adapters: adapters(), fetchImpl: fakeFetch}), /sécurité/);
});

test('sortie non conforme au schéma : échec enregistré, puis reprise', async () => {
  const run = setup('quick');
  const r = await execute(run, {config, adapters: adapters({claude: {invalid: {analyse: true}}}), fetchImpl: fakeFetch});
  assert.equal(r.statut, 'pause');
  assert.equal(run.readJson('brut/analyse-1.claude.json').errorKind, 'invalide');
  const r2 = await execute(run, {config, adapters: adapters(), fetchImpl: fakeFetch});
  assert.equal(r2.statut, 'termine');
  assert.equal(callsOf(run, 'analyse-1').filter((c) => c.agent === 'gpt').length, 1);
});

test('mode quick : pas de reconstruction ni de Red Team ; mode deep : second cycle', async () => {
  const q = setup('quick');
  assert.equal((await execute(q, {config, adapters: adapters(), fetchImpl: fakeFetch})).statut, 'termine');
  assert.equal(q.calls().length, 5);
  const d = setup('deep');
  assert.equal((await execute(d, {config, adapters: adapters(), fetchImpl: fakeFetch})).statut, 'termine');
  assert.ok(d.stepDone('confrontation-2'));
  assert.ok(d.calls().length <= config.modes.deep.maxAppels);
});

test('brief modifié après validation : exécution refusée', async () => {
  const run = setup('quick');
  run.write('brief.md', run.read('brief.md') + '\najout');
  await assert.rejects(execute(run, {config, adapters: adapters(), fetchImpl: fakeFetch}), /a changé/);
});

test('indépendance : les deux analyses reçoivent exactement le même prompt, sans contenu de l\'autre', async () => {
  const run = setup('quick');
  await execute(run, {config, adapters: adapters(), fetchImpl: fakeFetch});
  const a = run.read('brut/analyse-1.claude.prompt.md');
  assert.equal(a, run.read('brut/analyse-1.gpt.prompt.md'));
  assert.ok(!/C-\d{3}/.test(a));
});

test('CLI : new → check → approve → run --simulate → status → report', () => {
  const runsDir = mkdtempSync(join(tmpdir(), 'duel-cli-'));
  // Config de test sans vérification réseau, figée à la validation ; modifiée ensuite pour prouver qu'elle est ignorée.
  const cfgPath = join(runsDir, 'config-test.json');
  writeFileSync(cfgPath, JSON.stringify({...config, sources: {...config.sources, verifier: false}}));
  const env = {...process.env, DUEL_RUNS: runsDir, DUEL_CONFIG: cfgPath};
  const cli = (...args) => spawnSync(process.execPath, [join(ROOT, 'duel.mjs'), ...args], {env, encoding: 'utf8'});
  let r = cli('new', 'essai-cli', '--question=Est-ce qu\'un draw est plus long qu\'un fade ?');
  assert.equal(r.status, 0, r.stderr);
  assert.notEqual(cli('approve', 'essai-cli').status, 0, 'pas de validation sans cadrage');
  writeFileSync(join(runsDir, 'essai-cli', 'cadrage.json'), JSON.stringify(cadrage('quick')));
  r = cli('check', 'essai-cli');
  assert.equal(r.status, 0, r.stderr);
  r = cli('approve', 'essai-cli');
  assert.equal(r.status, 0, r.stderr);
  // DUEL-003 : la config modifiée après validation (vérification réseau réactivée, plafond 1) n'a aucun effet.
  writeFileSync(cfgPath, JSON.stringify({...config, sources: {...config.sources, verifier: true}, modes: {...config.modes, quick: {...config.modes.quick, maxAppels: 1}}}));
  r = cli('run', 'essai-cli', '--simulate');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Terminé/);
  const ev = new Run('essai-cli', runsDir).events();
  assert.ok(ev.some((e) => e.type === 'etape.fin' && e.etape === 'verification-1' && e.saute), 'config figée utilisée (vérification désactivée)');
  assert.equal(ev.find((e) => e.type === 'execution.debut').nature, 'simulation');
  assert.match(new Run('essai-cli', runsDir).read('rapport.md'), /SIMULATION/);
  assert.match(execFileSync(process.execPath, [join(ROOT, 'duel.mjs'), 'status', 'essai-cli'], {env, encoding: 'utf8'}), /termine/);
  assert.equal(cli('report', 'essai-cli').status, 0);
  assert.notEqual(cli('approve', 'essai-cli').status, 0, 'cadrage figé après lancement');
  // Garde-fou : une adresse e-mail bloque la validation.
  cli('new', 'essai-garde', '--question=écris à jean.dupont@exemple.fr');
  writeFileSync(join(runsDir, 'essai-garde', 'cadrage.json'), JSON.stringify(cadrage('quick')));
  r = cli('approve', 'essai-garde');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /adresse e-mail/);
});
