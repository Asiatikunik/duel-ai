// DUEL V4 — registre local DURABLE des mesures (spool) : source de vérité côté DUEL, indépendante de tout collecteur externe.
// Fichiers (dossier DUEL_FINOPS_DIR, sinon <dépôt>/finops/, ignoré par Git) :
//   mesures.jsonl   une mesure par ligne, en ajout seul, fsync à chaque écriture, dédupliquée par mesure_id
//   envoyees.jsonl  identifiants acquittés par FINOPS (acceptés ou déjà connus)
//   rejets.jsonl    mesures refusées par FINOPS avec la raison (jamais perdues, jamais renvoyées en boucle)
import {appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT, tryJson} from '../util.mjs';
import {validerMesure} from './mesures.mjs';

export const defaultFinopsDir = () => process.env.DUEL_FINOPS_DIR || join(ROOT, 'finops');

// Une mesure illisible ou incohérente n'est jamais ignorée en silence : elle est comptée, et le budget refuse alors
// les appels qu'il ne peut plus contrôler (budget.mjs).
// Horodatage UTC complet et calendairement possible : une autre forme sortirait sans bruit des budgets et quotas du jour.
function horodatageValide(s) {
  const m = typeof s === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?Z$/.exec(s);
  const t = m ? Date.parse(s) : NaN;
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(m[1]); // 30 février → 2 mars : refusé
}
const mesureExploitable = (m) => validerMesure(m).length === 0 && typeof m.donnees_reelles === 'boolean'
  && (!m.donnees_reelles || horodatageValide(m.debut));

function lire(file, valide = () => true) {
  if (!existsSync(file)) return {lignes: [], corrompues: 0};
  const brut = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  const lignes = [];
  let corrompues = 0;
  for (const l of brut) { const j = tryJson(l); if (j && valide(j)) lignes.push(j); else corrompues += 1; } // ex. fin tronquée après crash
  return {lignes, corrompues};
}
function ajouter(file, obj) {
  // Après une écriture interrompue, repartir sur une nouvelle ligne pour ne pas corrompre aussi la mesure suivante.
  const tronque = existsSync(file) && !/(^|\n)$/.test(readFileSync(file, 'utf8'));
  const fd = openSync(file, 'a');
  try { appendFileSync(fd, (tronque ? '\n' : '') + JSON.stringify(obj) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
}

export class Ledger {
  constructor(dir = defaultFinopsDir()) {
    this.dir = dir;
    mkdirSync(dir, {recursive: true});
    this.file = join(dir, 'mesures.jsonl');
    this.ackFile = join(dir, 'envoyees.jsonl');
    this.rejFile = join(dir, 'rejets.jsonl');
  }
  all() { return lire(this.file, mesureExploitable).lignes; }
  corrompues() { return lire(this.file, mesureExploitable).corrompues; }
  forDuel(duelId) { return this.all().filter((m) => m.duel_id === duelId); }
  // Idempotent : une mesure déjà présente (même mesure_id) n'est ni réécrite ni recomptée.
  record(m) {
    const errs = validerMesure(m);
    if (errs.length) throw new Error(`mesure invalide : ${errs.join(' ; ')}`);
    // Dédoublonnage sur toutes les lignes, y compris celles écartées à la lecture.
    if (lire(this.file).lignes.some((x) => x.mesure_id === m.mesure_id)) return {doublon: true};
    ajouter(this.file, m);
    return {doublon: false};
  }
  acquittees() { return new Set(lire(this.ackFile).lignes.map((l) => l.mesure_id)); }
  rejetees() { return lire(this.rejFile).lignes; }
  pending() {
    const ack = this.acquittees();
    const rej = new Set(this.rejetees().map((r) => r.mesure_id));
    return this.all().filter((m) => !ack.has(m.mesure_id) && !rej.has(m.mesure_id));
  }
  acquitter(ids) { const ack = this.acquittees(); for (const id of ids) if (!ack.has(id)) ajouter(this.ackFile, {mesure_id: id, at: new Date().toISOString()}); }
  rejeter(list) { const deja = new Set(this.rejetees().map((r) => r.mesure_id)); for (const r of list) if (!deja.has(r.mesure_id)) ajouter(this.rejFile, {...r, at: new Date().toISOString()}); }
}
