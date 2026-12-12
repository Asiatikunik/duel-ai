// Dossier d'une exécution : journal d'événements en ajout seul, archives brutes, état.
//
// runs/<id>/
//   prompt-initial.md      demande brute, jamais modifiée
//   cadrage.json           cadrage (Claude), puis cadrage validé
//   approbation.json       empreinte du brief validé
//   brief.md               texte exact envoyé à tous les agents
//   evenements.jsonl       journal en ajout seul : source de vérité du registre et des mesures
//   brut/                  réponses originales intégrales (prompt envoyé, sortie, flux de la CLI)
//   registre.json          vue calculée du registre (régénérée, jamais éditée)
//   rapport.md, dossier.md synthèse lisible
import {appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, truncateSync, unlinkSync, writeSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT, exists, nowIso, readJson, tryJson, writeFileAtomic, writeJson} from './util.mjs';

export const RUNS = process.env.DUEL_RUNS || join(ROOT, 'runs');
export const ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;

export class Run {
  constructor(id, runsDir = RUNS) {
    if (!ID_RE.test(id)) throw new Error(`identifiant invalide : « ${id} » (minuscules, chiffres, tirets)`);
    this.id = id;
    this.dir = join(runsDir, id);
  }
  path(...p) { return join(this.dir, ...p); }
  has(f) { return exists(this.path(f)); }
  read(f) { return readFileSync(this.path(f), 'utf8'); }
  readJson(f) { return readJson(this.path(f)); }
  write(f, content) { writeFileAtomic(this.path(f), content); }
  writeJson(f, o) { writeJson(this.path(f), o); }
  exists() { return exists(this.dir); }
  create() {
    if (this.exists()) throw new Error(`l'exécution ${this.id} existe déjà`);
    mkdirSync(this.path('brut'), {recursive: true});
  }

  // Journal : chaque ligne est un événement {seq, at, type, lot, ...}. Un lot est écrit en un seul appel, et sa
  // dernière ligne porte `lot_fin` : un lot incomplet (arrêt brutal pendant l'écriture) est détecté (DUEL-013).
  // Toute ligne illisible, tout trou de numérotation ou tout lot incomplet ARRÊTE la lecture : rien n'est ignoré
  // en silence. Une fin de journal incomplète se répare explicitement (`reparer`), sans rien effacer.
  journalState() {
    if (!this.has('evenements.jsonl')) return {events: [], probleme: null};
    const raw = this.read('evenements.jsonl');
    const lines = raw.split('\n');
    const lastComplete = raw.endsWith('\n');
    if (lastComplete) lines.pop();
    const events = [];
    let offset = 0;
    let lot = null; // lot en cours {debut, offset}
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isLast = i === lines.length - 1;
      const e = line.trim() ? tryJson(line) : null;
      if (!e || typeof e.seq !== 'number') {
        if (isLast && !lastComplete) return {events, probleme: {type: 'fin-tronquee', offset: lot?.offset ?? offset, ligne: i + 1}};
        throw new Error(`journal corrompu : ligne ${i + 1} illisible (evenements.jsonl) — rien n'est ignoré ; examiner le fichier`);
      }
      const expected = (events.at(-1)?.seq ?? 0) + 1;
      if (e.seq !== expected) throw new Error(`journal incohérent : ligne ${i + 1}, seq ${e.seq} au lieu de ${expected}`);
      if (e.lot != null && lot?.debut !== e.lot) lot = {debut: e.lot, offset};
      events.push(e);
      offset += Buffer.byteLength(line, 'utf8') + 1;
      if (e.lot == null || e.lot_fin) lot = null;
    }
    if (!lastComplete && lines.length) return {events, probleme: {type: 'fin-tronquee', offset: lot?.offset ?? offset - Buffer.byteLength(lines.at(-1), 'utf8') - 1, ligne: lines.length}};
    if (lot) return {events: events.filter((e) => e.lot !== lot.debut), probleme: {type: 'lot-incomplet', offset: lot.offset, lot: lot.debut}};
    return {events, probleme: null};
  }
  events() {
    const {events, probleme} = this.journalState();
    if (probleme) {
      throw new Error(`journal incomplet (${probleme.type === 'lot-incomplet' ? `lot ${probleme.lot} interrompu` : `ligne ${probleme.ligne} tronquée`}) : `
        + `arrêt sans rien réintégrer. Réparer explicitement : node duel.mjs reparer ${this.id}`);
    }
    return events;
  }
  // Met de côté (fichier séparé, horodaté) la fin incomplète du journal, puis tronque à la dernière ligne sûre.
  repairJournal() {
    const {probleme} = this.journalState();
    if (!probleme) return null;
    const buf = readFileSync(this.path('evenements.jsonl'));
    const aside = `evenements.incomplet-${nowIso().replace(/[:.]/g, '-')}.jsonl`;
    writeFileAtomic(this.path(aside), buf.subarray(probleme.offset));
    truncateSync(this.path('evenements.jsonl'), probleme.offset);
    return {...probleme, mis_de_cote: aside, octets: buf.length - probleme.offset};
  }
  append(batch) {
    const list = [batch].flat();
    if (!list.length) return [];
    let seq = this.events().at(-1)?.seq ?? 0;
    const at = nowIso();
    const lot = seq + 1;
    const rows = list.map((e, i) => ({seq: ++seq, at, lot, ...(i === list.length - 1 ? {lot_fin: true} : {}), ...e}));
    appendFileSync(this.path('evenements.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    return rows;
  }

  // Verrou d'exécution (DUEL-004) : un seul processus run/resume à la fois. Un verrou dont le processus n'existe
  // plus est repris (et signalé) ; sinon refus.
  lock(info = {}) {
    const f = this.path('verrou');
    const mine = {pid: process.pid, depuis: nowIso(), ...info};
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(f, 'wx');
        writeSync(fd, JSON.stringify(mine));
        closeSync(fd);
        return {repris: attempt > 0 ? this._stale : null};
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        const held = tryJson(readFileSync(f, 'utf8')) ?? {};
        if (pidAlive(held.pid)) throw new Error(`exécution déjà en cours (processus ${held.pid} depuis ${held.depuis}) : attendre sa fin`);
        this._stale = held;
        renameSync(f, this.path(`verrou.perime-${Date.now()}`));
      }
    }
    throw new Error('verrou impossible à obtenir');
  }
  unlock() {
    const f = this.path('verrou');
    if (exists(f) && tryJson(readFileSync(f, 'utf8'))?.pid === process.pid) unlinkSync(f);
  }
  stepDone(step) { return this.events().some((e) => e.type === 'etape.fin' && e.etape === step); }
  calls() { return this.events().filter((e) => e.type === 'appel'); }
  state() { return this.has('etat.json') ? this.readJson('etat.json') : {statut: 'nouveau'}; }
  setState(patch) { this.writeJson('etat.json', {...this.state(), ...patch, maj: nowIso()}); }
}

// Le processus existe-t-il ? (EPERM : il existe mais appartient à un autre utilisateur.)
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export function listRuns(runsDir = RUNS) {
  if (!exists(runsDir)) return [];
  return readdirSync(runsDir, {withFileTypes: true}).filter((d) => d.isDirectory() && ID_RE.test(d.name)).map((d) => {
    const r = new Run(d.name, runsDir);
    return {id: d.name, ...r.state()};
  });
}
