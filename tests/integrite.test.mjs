// Lot A — sécurité, isolation, configuration figée, intégrité du journal, reprise, reproductibilité.
// Tous [simulé] : agents simulés (ou fausse CLI locale), aucun appel à un modèle, aucun accès réseau.
import assert from 'node:assert/strict';
import {appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fakeAdapter} from '../src/adapters/fake.mjs';
import {approveRun, boundOutput, execute} from '../src/pipeline.mjs';
import {Run} from '../src/store.mjs';
import {ROOT, runBounded} from '../src/util.mjs';

const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const cadrage = (mode) => ({reformulation: 'r', intention: 'i', problematique: 'Le draw est-il plus long que le fade ?', ambiguites: [], hypotheses_par_defaut: [],
  perimetre: {inclus: [], exclus: []}, angles: [], informations_manquantes: [], profil_utilisateur: null, criteres_reussite: [], mode, criteres_arret: [],
  confidentialite: 'aucune'});
const noNet = {...config, sources: {...config.sources, verifier: false}};
function setup(mode = 'quick', cfg = noNet) {
  const run = new Run(`essai-${mode}`, mkdtempSync(join(tmpdir(), 'duel-a-')));
  run.create();
  run.write('prompt-initial.md', 'Question ?\n');
  run.writeJson('cadrage.json', cadrage(mode));
  approveRun(run, {config: cfg, cadrage: cadrage(mode), agents: ['claude', 'gpt']});
  return run;
}
const adapters = (fake = {}) => ({claude: fakeAdapter(fake.claude ?? {}, 'claude'), gpt: fakeAdapter(fake.gpt ?? {}, 'gpt')});

// --- DUEL-003 : configuration figée -------------------------------------------------------------------
test('[simulé] DUEL-003 : instantané de config modifié, cadrage modifié ou approbation sans gel → exécution refusée', async () => {
  const a = setup();
  a.write('config-figee.json', a.read('config-figee.json').replace('"maxAppels": 6', '"maxAppels": 60'));
  await assert.rejects(execute(a, {adapters: adapters()}), /config-figee\.json absente ou modifiée/);
  const b = setup();
  b.write('cadrage.json', b.read('cadrage.json').replace('draw', 'slice'));
  await assert.rejects(execute(b, {adapters: adapters()}), /cadrage\.json a changé/);
  const c = setup();
  const ap = c.readJson('approbation.json');
  delete ap.sha256_config;
  c.writeJson('approbation.json', ap);
  await assert.rejects(execute(c, {adapters: adapters()}), /antérieure au gel/);
});

test('[simulé] DUEL-003 : la config passée à execute est ignorée, seule la config figée fait foi', async () => {
  const run = setup('quick', {...noNet, modes: {...noNet.modes, quick: {...noNet.modes.quick, maxAppels: 2}}});
  const r = await execute(run, {config: noNet, adapters: adapters()});
  assert.equal(r.statut, 'pause');
  assert.match(r.raison, /plafond de 2 appels/);
});

// --- DUEL-004 : verrou ------------------------------------------------------------------------------
test('[simulé] DUEL-004 : verrou actif refusé, verrou périmé repris et tracé, deux exécutions simultanées impossibles', async () => {
  const a = setup();
  writeFileSync(a.path('verrou'), JSON.stringify({pid: process.pid, depuis: 'maintenant'}));
  await assert.rejects(execute(a, {adapters: adapters()}), /déjà en cours/);
  writeFileSync(a.path('verrou'), JSON.stringify({pid: 2 ** 30, depuis: 'hier'}));
  assert.equal((await execute(a, {adapters: adapters()})).statut, 'termine');
  assert.ok(a.events().some((e) => e.type === 'verrou.repris' && e.ancien.pid === 2 ** 30));
  assert.ok(!readdirSync(a.dir).includes('verrou'), 'verrou libéré en fin d\'exécution');
  const b = setup();
  const res = await Promise.allSettled([execute(b, {adapters: adapters()}), execute(new Run(b.id, join(b.dir, '..')), {adapters: adapters()})]);
  assert.deepEqual(res.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.match(res.find((x) => x.status === 'rejected').reason.message, /déjà en cours/);
  assert.equal(b.calls().filter((e) => e.etape === 'analyse-1').length, 2, 'aucun appel en double');
});

// --- DUEL-011 / X4 : plafonds ------------------------------------------------------------------------
test('[simulé] DUEL-011 : plafond de tentatives (échecs compris) ; quotas et critique du cadrage hors plafonds', async () => {
  const cfg = {...noNet, limites: {...noNet.limites, maxEchecsParExecution: 50}, modes: {...noNet.modes, quick: {...noNet.modes.quick, maxTentatives: 4}}};
  const run = setup('quick', cfg);
  let r;
  for (let i = 0; i < 6; i++) r = await execute(run, {adapters: adapters({claude: {fail: {analyse: 'erreur'}}})});
  assert.match(r.raison, /plafond de 4 tentatives/);
  assert.ok(run.calls().length <= 4, `au plus 4 tentatives (${run.calls().length})`);
  // Quotas : ni échec ni tentative ; critique du cadrage : hors plafond.
  const q = setup('quick', {...noNet, modes: {...noNet.modes, quick: {...noNet.modes.quick, maxTentatives: 7}}});
  q.append([1, 2, 3, 4].map(() => ({type: 'appel', etape: 'cadrage', agent: 'gpt', ok: false, errorKind: 'erreur'})));
  for (let i = 0; i < 5; i++) await execute(q, {adapters: adapters({gpt: {fail: {analyse: 'quota'}}}), maintenant: true});
  assert.equal((await execute(q, {adapters: adapters(), maintenant: true})).statut, 'termine', '4 échecs de cadrage + 5 quotas ne bloquent pas');
});

// --- DUEL-012 : simulé / réel -----------------------------------------------------------------------
test('[simulé] DUEL-012 : une exécution simulée ne peut pas être reprise en réel, ni l\'inverse ; pas de mélange', async () => {
  const run = setup();
  assert.equal((await execute(run, {adapters: adapters({gpt: {fail: {analyse: 'erreur'}}})})).statut, 'pause');
  const realLooking = {claude: {...fakeAdapter({}, 'claude'), name: 'claude-cli'}, gpt: {...fakeAdapter({}, 'gpt'), name: 'codex-cli'}};
  await assert.rejects(execute(run, {adapters: realLooking}), /commencée en simulation : reprise en reel refusée/);
  await assert.rejects(execute(setup(), {adapters: {claude: realLooking.claude, gpt: fakeAdapter({}, 'gpt')}}), /mélangés/);
  assert.ok(run.readJson('brut/analyse-1.claude.json').nature === 'simulation');
});

// --- DUEL-013 : journal ------------------------------------------------------------------------------
test('[simulé] DUEL-013 : ligne illisible, trou de numérotation, ligne tronquée et lot incomplet détectés ; réparation explicite', async () => {
  const run = setup();
  await execute(run, {adapters: adapters()});
  const good = run.read('evenements.jsonl');
  const n = run.events().length;
  // Ligne illisible au milieu : erreur, rien n'est ignoré.
  const lines = good.split('\n');
  run.write('evenements.jsonl', [...lines.slice(0, 3), '{pas du json', ...lines.slice(3)].join('\n'));
  assert.throws(() => run.events(), /ligne 4 illisible/);
  // Trou de numérotation.
  run.write('evenements.jsonl', [...lines.slice(0, 3), ...lines.slice(4)].join('\n'));
  assert.throws(() => run.events(), /seq 5 au lieu de 4/);
  // Dernière ligne tronquée (arrêt pendant l'écriture) : erreur explicite, puis réparation.
  run.write('evenements.jsonl', good + '{"seq":' + (n + 1) + ',"type":"contribution.aj');
  assert.throws(() => run.events(), /tronquée.*reparer/);
  await assert.rejects(execute(run, {adapters: adapters()}), /reparer/);
  const rep = run.repairJournal();
  assert.equal(rep.type, 'fin-tronquee');
  assert.equal(run.events().length, n);
  assert.match(run.read(rep.mis_de_cote), /contribution\.aj/);
  // Lot incomplet : lignes complètes mais sans fin de lot → tout le lot est mis de côté (aucune réintégration partielle).
  appendFileSync(run.path('evenements.jsonl'), [{seq: n + 1, lot: n + 1, type: 'contribution.ajoutee', id: 'C-900'}, {seq: n + 2, lot: n + 1, type: 'source.ajoutee', id: 'S-900'}]
    .map((e) => JSON.stringify(e)).join('\n') + '\n');
  assert.throws(() => run.events(), /lot \d+ interrompu/);
  assert.equal(run.repairJournal().type, 'lot-incomplet');
  assert.equal(run.events().length, n);
  assert.equal(run.repairJournal(), null, 'journal complet : rien à réparer');
});

// --- DUEL-018 : reproductibilité ---------------------------------------------------------------------
test('[simulé] DUEL-018 : environnement enregistré au début et à chaque reprise (Node, moteur, Git, CLI, config)', async () => {
  const run = setup();
  await execute(run, {adapters: adapters({gpt: {fail: {analyse: 'erreur'}}})});
  await execute(run, {adapters: adapters()});
  const d = run.events().find((e) => e.type === 'execution.debut');
  assert.equal(d.environnement.node, process.version);
  assert.match(d.environnement.sha256_moteur, /^[0-9a-f]{64}$/);
  assert.equal(d.sha256_config, run.readJson('approbation.json').sha256_config);
  assert.deepEqual(Object.keys(d.environnement.cli).sort(), ['claude', 'gpt']);
  assert.ok(run.events().some((e) => e.type === 'execution.reprise' && e.environnement));
  assert.match(run.read('rapport.md'), /Environnement : Node/);
});

// --- DUEL-019 / X5 : tailles ------------------------------------------------------------------------
test('[simulé] DUEL-019 : sorties d\'agents bornées et signalées ; sortie de CLI bornée ; prompt trop long → pause sans envoi', async () => {
  const ecarts = [];
  const out = boundOutput({contributions: Array.from({length: 300}, () => ({texte: 'x'.repeat(9000), sources: Array(20).fill({url: 'u'})}))},
    config.limites.sortie, '$', ecarts);
  assert.equal(out.contributions.length, 40);
  assert.equal(out.contributions[0].sources.length, 8);
  assert.equal(out.contributions[0].texte.length, 6000);
  assert.ok(ecarts.some((e) => e.includes('260 élément(s)')));
  const big = await runBounded(process.execPath, ['-e', 'process.stdout.write("x".repeat(5e6))'], {timeoutMs: 20000, maxOutputBytes: 100_000});
  assert.equal(big.overflow, true);
  assert.ok(big.stdout.length < 1_000_000);
  const run = setup('quick', {...noNet, limites: {...noNet.limites, maxPromptChars: 50}});
  const r = await execute(run, {adapters: adapters()});
  assert.equal(r.statut, 'pause');
  assert.match(r.raison, /prompt trop long.*aucun envoi/);
  assert.ok(!run.has('brut/analyse-1.claude.prompt.md'), 'aucun prompt figé');
  assert.equal(run.calls().length, 0);
});

// --- DUEL-002 : isolation de Codex -------------------------------------------------------------------
test('[simulé] DUEL-002 : un fichier créé dans le dossier de travail → arrêt de sécurité, sortie écartée', async () => {
  const run = setup();
  const f = fakeAdapter({}, 'claude');
  const writer = {...f, run: async (a) => { writeFileSync(join(a.ws, 'intrus.txt'), 'x'); return f.run(a); }};
  const r = await execute(run, {adapters: {claude: writer, gpt: fakeAdapter({}, 'gpt')}});
  assert.equal(r.statut, 'arret-securite');
  assert.equal(run.readJson('brut/analyse-1.claude.json').output, null);
});
