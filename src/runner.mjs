// DUEL Runner V0 : file d'exécution minimale devant le moteur existant (duel.mjs, inchangé).
// Indépendant de tout client. Le Runner ne reconstruit rien : il pilote `duel.mjs new | approve | run | resume` comme processus
// enfants (donc le verrou, le journal, la reprise et le gel de configuration restent ceux du moteur).
//
// États d'une tâche : en-attente-approbation → en-file → en-cours → termine | termine-avec-reserves | pause | erreur | annule | timeout
// | interrompu (redémarrage du Runner pendant l'exécution). pause, timeout et interrompu se reprennent (`resume`).
// Règle AL-0016 : « termine » n'est écrit qu'après vérification du rapport sur disque ; sinon « erreur ».
import {spawn, spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdirSync, openSync, closeSync, readFileSync, readdirSync, writeFileSync, fstatSync, readSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {ID_RE, Run, RUNS, pidAlive} from './store.mjs';
import {identify, verify} from './procid.mjs';
import {ROOT, exists, guard, nowIso, readJson, redact, sha256, tryJson, writeJson} from './util.mjs';

const TERMINAUX = new Set(['termine', 'termine-avec-reserves', 'erreur', 'annule']);
const REPRENABLES = new Set(['pause', 'timeout', 'interrompu']);
const OUVERTS = new Set(['en-attente-approbation', 'en-file', 'en-cours', 'pause', 'timeout', 'interrompu']);
// Modes hérités (quick/standard/deep : protocole à registre) et modes V4 (simple/verif/normal/complexe : stratégies, src/modes/).
export const MODES = ['quick', 'standard', 'deep', 'simple', 'verif', 'normal', 'complexe'];

class RunnerError extends Error {
  constructor(code, detail, http = 400) { super(detail); this.code = code; this.http = http; }
}

// Tue le processus et tous ses descendants (Windows : taskkill /T ; POSIX : groupe de processus du enfant détaché).
export function killTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {windowsHide: true});
  else { try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* déjà terminé */ } } }
}

const tailOf = (f, n = 600) => {
  try {
    const fd = openSync(f, 'r');
    try {
      const size = fstatSync(fd).size, len = Math.min(size, n), buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf8');
    } finally { closeSync(fd); }
  } catch { return ''; }
};

export class Runner {
  // dir : état du Runner (jobs/). runsDir : exécutions DUEL. duelCmd : commande du moteur (substituable en test).
  constructor({dir, runsDir = RUNS, duelCmd = [process.execPath, join(ROOT, 'duel.mjs')], simulate = true, fake = {}, config = null,
    timeoutSec = {quick: 1800, standard: 3600, deep: 7200, simple: 900, verif: 1800, normal: 2400, complexe: 3600}, maxQuestionChars = 4000, maxParJour = 5, pollMs = 1000, secrets = []} = {}) {
    if (!dir) throw new Error('dir requis');
    Object.assign(this, {dir, runsDir, duelCmd, simulate, fake, timeoutSec, maxQuestionChars, maxParJour, pollMs, secrets});
    this.jobsDir = join(dir, 'jobs');
    mkdirSync(this.jobsDir, {recursive: true});
    mkdirSync(runsDir, {recursive: true});
    // En simulation : configuration sans vérification réseau des sources ; sinon config.json du moteur.
    const base = config ?? readJson(process.env.DUEL_CONFIG || join(ROOT, 'config.json'));
    this.config = base;
    this.configPath = null;
    if (simulate) {
      this.configPath = join(dir, 'config-simule.json');
      writeJson(this.configPath, {...base, sources: {...base.sources, verifier: false}});
    }
    this.children = new Map(); // id → {child, done: Promise, annule, timeout}
    this.timer = null;
  }

  // ---- persistance (un fichier par tâche, écriture atomique) ----
  jobFile(id) { return join(this.jobsDir, `${id}.json`); }
  load(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new RunnerError('id_invalide', 'identifiant invalide', 400);
    if (!exists(this.jobFile(id))) throw new RunnerError('introuvable', `tâche inconnue : ${id}`, 404);
    return readJson(this.jobFile(id));
  }
  save(job) { job.maj = nowIso(); if (job.raison) job.raison = this.masque(job.raison); writeJson(this.jobFile(job.id), job); return job; }
  // Masque les secrets : motifs connus + valeurs littérales (jeton du Runner, variables d'environnement de type secret).
  masque(t) {
    const env = Object.entries(process.env).filter(([k]) => /TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL/i.test(k)).map(([, v]) => v);
    return redact(t, [...this.secrets, ...env]);
  }
  // Journal du moteur : sortie brute dans un fichier temporaire (le moteur survit au Runner, donc pas de tube), puis copie
  // masquée et bornée dans <id>.log ; le brut est supprimé dès la fin de l'exécution. Jamais servi tel quel.
  finalizeLog(id) {
    const raw = join(this.jobsDir, `${id}.raw`), log = join(this.jobsDir, `${id}.log`);
    if (!exists(raw)) return;
    const MAX = 64 * 1024;
    const avant = exists(log) ? readFileSync(log, 'utf8') : '';
    writeFileSync(log, (avant + this.masque(tailOf(raw, MAX)) + '\n').slice(-MAX));
    try { unlinkSync(raw); } catch { /* repris au prochain passage */ }
  }
  all() {
    return readdirSync(this.jobsDir).filter((f) => f.endsWith('.json')).map((f) => tryJson(readFileSync(join(this.jobsDir, f), 'utf8'))).filter(Boolean)
      .sort((a, b) => a.cree.localeCompare(b.cree));
  }
  run(id) { return new Run(id, this.runsDir); }

  env() {
    const e = {...process.env, DUEL_RUNS: this.runsDir};
    for (const k of Object.keys(e)) if (k.startsWith('DUEL_RUNNER_')) delete e[k]; // le jeton du Runner ne descend jamais vers le moteur
    if (this.configPath) e.DUEL_CONFIG = this.configPath;
    if (this.simulate && Object.keys(this.fake).length) e.DUEL_FAKE = JSON.stringify(this.fake);
    return e;
  }
  duel(args, timeout = 60000) {
    const [cmd, ...pre] = this.duelCmd;
    return spawnSync(cmd, [...pre, ...args], {env: this.env(), encoding: 'utf8', timeout, windowsHide: true});
  }

  // ---- API ----
  submit({question, mode = 'quick', cle = null} = {}) {
    if (typeof question !== 'string' || !question.trim()) throw new RunnerError('question_vide', 'question vide');
    if (question.length > this.maxQuestionChars) throw new RunnerError('question_trop_longue', `question limitée à ${this.maxQuestionChars} caractères`);
    if (!MODES.includes(mode)) throw new RunnerError('mode_invalide', `mode attendu : ${MODES.join(', ')}`);
    if (cle != null && !/^[A-Za-z0-9._-]{1,80}$/.test(cle)) throw new RunnerError('cle_invalide', 'clé d\'idempotence invalide');
    const q = question.trim();
    const leaks = guard(q, this.config.garde?.motifsSupplementaires);
    if (leaks.length) throw new RunnerError('garde', `donnée sensible détectée (${leaks.join(', ')}) : question refusée`, 422);
    const sha = sha256(`${mode}\n${q}`);
    // Protection contre les doublons : même clé d'idempotence, ou même question+mode déjà ouverte.
    const dup = this.all().find((j) => (cle && j.cle === cle) || (j.sha256_question === sha && OUVERTS.has(j.statut)));
    if (dup) return {...this.view(dup), doublon: true};
    const id = `r-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const qf = join(this.jobsDir, `${id}.question.txt`);
    writeFileSync(qf, q + '\n');
    const r = this.duel(['new', id, `--question-file=${qf}`]);
    if (r.status !== 0) throw new RunnerError('creation_echouee', `création de l'exécution impossible : ${this.masque((r.stderr || r.stdout || '').slice(0, 300))}`, 500);
    // Cadrage déterministe minimal (aucun appel modèle) : la critique du cadrage par un modèle reste une étape distincte du moteur.
    try { unlinkSync(qf); } catch { /* copie déjà dans l'exécution */ }
    this.run(id).writeJson('cadrage.json', {reformulation: q, intention: 'Répondre à la question telle que posée.', problematique: q, ambiguites: [],
      hypotheses_par_defaut: [], perimetre: {inclus: [], exclus: []}, angles: [], informations_manquantes: [], profil_utilisateur: null,
      criteres_reussite: ['réponse sourcée, désaccords conservés'], mode, criteres_arret: [], confidentialite: 'question soumise via le Runner ; aucune donnée privée autorisée'});
    return this.view(this.save({id, statut: 'en-attente-approbation', cree: nowIso(), mode, sha256_question: sha, cle, simulate: this.simulate,
      pid: null, raison: null, retryAt: null, exit_code: null, approuve_le: null, approuve_par: null, debut: null, fin: null}));
  }

  approve(id, {par = null} = {}) {
    const job = this.load(id);
    if (job.statut !== 'en-attente-approbation') throw new RunnerError('etat_invalide', `approbation impossible dans l'état « ${job.statut} »`, 409);
    const aujourdhui = this.all().filter((j) => j.approuve_le?.slice(0, 10) === nowIso().slice(0, 10)).length;
    if (aujourdhui >= this.maxParJour) throw new RunnerError('plafond_jour', `plafond de ${this.maxParJour} duels par jour atteint`, 429);
    // --simulate : les capacités des modes V4 (IA de recherche disponible ?) sont évaluées avec les mêmes adaptateurs que l'exécution.
    const r = this.duel(['approve', id, ...(job.simulate ? ['--simulate'] : [])]);
    if (r.status !== 0) {
      this.save({...job, statut: 'erreur', raison: `approbation refusée par le moteur : ${this.masque((r.stderr || r.stdout || '').slice(0, 300))}`, fin: nowIso()});
      throw new RunnerError('approbation_refusee', this.masque((r.stderr || r.stdout || '').slice(0, 300)), 422);
    }
    this.save({...job, statut: 'en-file', approuve_le: nowIso(), approuve_par: par});
    this.pump();
    return this.view(this.load(id));
  }

  // Reprise (geste humain). Un quota non levé est respecté comme par le moteur, sauf demande explicite (maintenant).
  resume(id, {maintenant = false} = {}) {
    const job = this.load(id);
    if (!REPRENABLES.has(job.statut)) throw new RunnerError('etat_invalide', `reprise impossible dans l'état « ${job.statut} »`, 409);
    if (job.retryAt && Date.parse(job.retryAt) > Date.now() && !maintenant) throw new RunnerError('quota_non_leve', `reprise possible après ${job.retryAt} (ou maintenant: true)`, 409);
    this.save({...job, statut: 'en-file', raison: null, retryAt: null, fin: null, maintenant});
    this.pump();
    return this.view(this.load(id));
  }

  async cancel(id) {
    const job = this.load(id);
    if (TERMINAUX.has(job.statut)) return {...this.view(job), deja_termine: true};
    const h = this.children.get(id);
    if (job.statut === 'en-cours' && h) {
      h.annule = true;
      if (h.child.exitCode === null && h.child.signalCode === null) killTree(h.child.pid); // enfant dont nous tenons le descripteur
      await h.done;
    } else if (job.statut === 'en-cours' && (job.orphelin || pidAlive(job.pid))) { // processus adopté après redémarrage
      const v = verify(job.pid, job.identite, id);
      if (v === 'identique') {
        killTree(job.pid);
        this.finalizeLog(id);
        this.save({...this.load(id), statut: 'annule', orphelin: false, raison: 'annulée (processus adopté tué après vérification d\'identité)', fin: nowIso()});
      } else if (v === 'incertain') {
        throw new RunnerError('identite_incertaine', 'identité du processus non vérifiable : aucun processus tué ; vérification manuelle requise', 409);
      } else { // absent ou PID réutilisé par un autre processus : on ne touche à rien
        this.settleOrphan(job);
        this.save({...this.load(id), statut: 'annule', raison: v === 'different' ? 'annulée ; PID réutilisé par un autre processus, aucun processus tué' : 'annulée ; processus déjà absent', fin: nowIso()});
      }
    } else this.save({...job, statut: 'annule', raison: 'annulée avant exécution', fin: nowIso()});
    this.pump();
    return this.view(this.load(id));
  }

  // Une seule exécution à la fois ; la suivante part dans l'ordre d'approbation.
  actif() { return this.all().find((j) => j.statut === 'en-cours' && (this.children.has(j.id) || j.orphelin === true || pidAlive(j.pid))) ?? null; }
  pump() {
    if (this.actif()) return;
    const next = this.all().filter((j) => j.statut === 'en-file').sort((a, b) => (a.approuve_le ?? '').localeCompare(b.approuve_le ?? ''))[0];
    if (next) this.launch(next);
  }

  launch(job) {
    const {id} = job;
    const logFile = join(this.jobsDir, `${id}.raw`);
    const fd = openSync(logFile, 'a', 0o600);
    const [cmd, ...pre] = this.duelCmd;
    const args = [...pre, job.debut ? 'resume' : 'run', id, ...(job.simulate ? ['--simulate'] : []), ...(job.maintenant ? ['--maintenant'] : [])];
    let child;
    try {
      child = spawn(cmd, args, {env: this.env(), detached: process.platform !== 'win32', stdio: ['ignore', fd, fd], windowsHide: true});
    } finally { closeSync(fd); }
    const h = {child, annule: false, timeout: false};
    this.children.set(id, h);
    this.save({...job, statut: 'en-cours', debut: job.debut ?? nowIso(), pid: child.pid, identite: identify(child.pid), orphelin: false, raison: null, retryAt: null, fin: null});
    const limite = setTimeout(() => { h.timeout = true; if (child.exitCode === null && child.signalCode === null) killTree(child.pid); }, (this.timeoutSec[job.mode] ?? 3600) * 1000);
    limite.unref?.();
    h.done = new Promise((resolve) => {
      let fini = false;
      const end = (code, err) => {
        if (fini) return;
        fini = true;
        clearTimeout(limite);
        this.children.delete(id);
        try { this.settle(id, {code, err, annule: h.annule, timeout: h.timeout, logFile}); } finally { try { this.finalizeLog(id); } catch { /* journal non bloquant */ } resolve(); this.pump(); }
      };
      child.on('error', (e) => end(-1, String(e)));
      child.on('close', (code) => end(code, null));
    });
  }

  // Détermine l'état final d'après le code de sortie ET l'état écrit par le moteur (jamais le code seul).
  settle(id, {code, err = null, annule = false, timeout = false, logFile = null}) {
    const job = this.load(id);
    const fin = nowIso();
    const set = (statut, raison, extra = {}) => this.save({...job, statut, raison, fin, exit_code: code ?? null, ...extra});
    if (annule) return set('annule', 'annulée sur demande ; arbre de processus tué');
    if (timeout) return set('timeout', `délai de ${this.timeoutSec[job.mode]} s dépassé ; arbre de processus tué (reprise possible)`);
    let st = {};
    try { st = this.run(id).state(); } catch { /* état illisible : traité ci-dessous */ }
    if (code === 0 && (st.statut === 'termine' || st.statut === 'termine-avec-reserves')) {
      const rapport = this.checkReport(id);
      if (!rapport.ok) return set('erreur', `terminé sans rapport valide : ${rapport.erreur}`);
      return set(st.statut, st.statut === 'termine-avec-reserves' ? (st.raison ?? 'terminé avec réserves') : null);
    }
    if (code === 2 && st.statut === 'pause') return set('pause', st.raison ?? 'pause', {retryAt: st.retryAt ?? null});
    const queue = this.masque(err || (logFile ? tailOf(logFile) : '')).replace(/\s+/g, ' ').trim();
    return set('erreur', `sortie ${code}${st.statut ? `, état moteur « ${st.statut} »` : ''}${st.raison ? ` : ${st.raison}` : ''}${queue ? ` — ${queue.slice(-300)}` : ''}`);
  }

  // Redémarrage : une tâche « en-cours » sans enfant connu est soit encore vivante (processus orphelin, adopté : elle
  // continue de compter comme exécution active), soit morte (état dérivé du journal du moteur).
  recover() {
    for (const job of this.all()) {
      if (job.statut !== 'en-cours' || this.children.has(job.id)) continue;
      const v = verify(job.pid, job.identite, job.id);
      if (v === 'identique') { job.orphelin = true; this.save(job); continue; }
      if (v === 'incertain') { job.orphelin = true; job.identite_incertaine = true; this.save(job); continue; } // ni tué ni conclu
      this.settleOrphan(job); // absent, ou PID réutilisé par un autre processus (jamais tué)
    }
    if (!this.timer && this.all().some((j) => j.orphelin && j.statut === 'en-cours')) {
      this.timer = setInterval(() => this.watchOrphans(), this.pollMs);
      this.timer.unref?.();
    }
    this.pump();
  }
  watchOrphans() {
    const vivants = this.all().filter((j) => j.statut === 'en-cours' && j.orphelin);
    for (const j of vivants) { const v = verify(j.pid, j.identite, j.id); if (v === 'absent' || v === 'different') this.settleOrphan(j); }
    if (!vivants.length && this.timer) { clearInterval(this.timer); this.timer = null; }
    this.pump();
  }
  settleOrphan(job) {
    let st = {};
    try { st = this.run(job.id).state(); } catch { /* ignoré */ }
    const fin = nowIso();
    const maj = (statut, raison) => { this.finalizeLog(job.id); return this.save({...job, orphelin: false, identite_incertaine: false, statut, raison, fin}); };
    if (st.statut === 'termine' || st.statut === 'termine-avec-reserves') {
      const r = this.checkReport(job.id);
      return r.ok ? maj(st.statut, null) : maj('erreur', `terminé sans rapport valide : ${r.erreur}`);
    }
    if (st.statut === 'pause') return maj('pause', st.raison ?? 'pause');
    return maj('interrompu', 'Runner redémarré pendant l\'exécution ; progression conservée dans le journal, reprise possible');
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  // ---- lecture ----
  progression(id) {
    const run = this.run(id);
    try {
      const approval = run.has('approbation.json') ? run.readJson('approbation.json') : null;
      const faites = run.events().filter((e) => e.type === 'etape.fin' && !e.etape.includes(':')).map((e) => e.etape);
      return {etapes_terminees: faites, etapes_total: approval?.protocole?.length ?? null, appels: run.calls().length,
        plafond_appels: approval?.maxAppels ?? null, etape_courante: run.state().etape ?? null};
    } catch (e) { return {erreur: `journal illisible : ${String(e.message).slice(0, 160)}`}; }
  }
  view(job) {
    const {sha256_question, pid, identite, ...pub} = job; // pid et ligne de commande ne sortent pas du Runner
    return {...pub, progression: ['en-cours', 'pause', 'timeout', 'interrompu', 'termine', 'termine-avec-reserves', 'erreur', 'annule'].includes(job.statut) ? this.progression(job.id) : null};
  }
  get(id) { return this.view(this.load(id)); }
  list() { return this.all().map((j) => ({id: j.id, statut: j.statut, mode: j.mode, cree: j.cree, fin: j.fin})); }

  // Un rapport n'existe que s'il est sur disque, non vide et reconnaissable (titre DUEL + identifiant de l'exécution).
  checkReport(id) {
    const run = this.run(id);
    if (!run.has('rapport.md')) return {ok: false, erreur: 'rapport_absent'};
    const t = run.read('rapport.md');
    if (t.trim().length < 100 || !t.startsWith('# DUEL') || !t.includes(`\`${id}\``)) return {ok: false, erreur: 'rapport_invalide'};
    return {ok: true, texte: t};
  }
  report(id) {
    const job = this.load(id);
    if (job.statut !== 'termine' && job.statut !== 'termine-avec-reserves') throw new RunnerError('pas_termine', `rapport indisponible : tâche « ${job.statut} »`, 409);
    const r = this.checkReport(id);
    if (!r.ok) throw new RunnerError(r.erreur, `rapport non exploitable (${r.erreur})`, r.erreur === 'rapport_absent' ? 404 : 422);
    const run = this.run(id);
    let mesures = null, mesures_etat = 'absentes';
    if (run.has('mesures.json')) {
      mesures = tryJson(run.read('mesures.json'));
      mesures_etat = mesures ? 'ok' : 'invalides';
    }
    return {id, statut: job.statut, raison: job.raison, rapport_md: this.masque(r.texte), mesures: mesures ? tryJson(this.masque(JSON.stringify(mesures))) : null, mesures_etat};
  }
}

export {RunnerError};
