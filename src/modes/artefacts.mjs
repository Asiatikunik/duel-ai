// Index des artefacts, historique et replay des exécutions V4 — données préparées pour une future interface graphique.
// Tout est calculé à partir des fichiers de l'exécution : AUCUN appel IA, aucun réseau. Le replay ne réinterroge personne.
// Inspiré du besoin « consulter séparément chaque étape » ; aucun code de LLM Council n'est utilisé (non licencié).
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {Run} from '../store.mjs';
import {buildRegistry} from '../providers.mjs';
import {renderRapport} from './report.mjs';
import {STRATEGIES} from './strategies.mjs';

// Sections consultables séparément : id → fichiers (relatifs à l'exécution) et nature. `sensible` : contient la correspondance réelle
// étiquette → agent ; une interface doit la masquer tant que l'utilisateur n'a pas fini de lire les contributions anonymisées.
export const SECTIONS = [
  {id: 'question', titre: 'Question', fichiers: ['prompt-initial.md'], types: ['simple', 'verif', 'normal', 'complexe']},
  {id: 'reponses_initiales', titre: 'Réponses initiales', fichiers: ['artefacts/reponses-initiales.json']},
  {id: 'sources', titre: 'Sources', fichiers: ['artefacts/sources.json', 'artefacts/verification-sources.json', 'artefacts/preuves-verifiees.json']},
  {id: 'critiques', titre: 'Critiques', fichiers: ['artefacts/critiques.json', 'artefacts/critiques-verification.json']},
  {id: 'evaluations', titre: 'Évaluations individuelles', fichiers: ['artefacts/evaluations.json']},
  {id: 'classements', titre: 'Classements (pondéré, Borda)', fichiers: ['artefacts/classement.json', 'artefacts/classement-borda.json']},
  {id: 'contradictions', titre: 'Contradictions', fichiers: ['artefacts/contradictions.json']},
  {id: 'positions', titre: 'Positions initiales et révisées', fichiers: ['artefacts/positions.json']},
  {id: 'contribution_troisieme_ia', titre: 'Contribution mesurée de la 3ᵉ IA', fichiers: ['artefacts/contribution-troisieme-ia.json', 'artefacts/provenance.json']},
  {id: 'fiabilite', titre: 'Fiabilité', fichiers: ['artefacts/fiabilite.json']},
  {id: 'synthese', titre: 'Synthèse / décision finale', fichiers: ['artefacts/synthese.json']},
  {id: 'trace_decision', titre: 'Trace des arguments retenus', fichiers: ['artefacts/arbitrage-trace.json']},
  {id: 'anonymisation', titre: 'Anonymisation (correspondance réelle)', fichiers: ['artefacts/anonymisation.json'], sensible: true},
  {id: 'finops', titre: 'Mesures FINOPS', fichiers: ['mesures.json', 'artefacts/finops.json']},
  {id: 'rapport', titre: 'Rapport', fichiers: ['rapport.md']},
];

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

export function construireIndex(run) {
  const approbation = run.has('approbation.json') ? run.readJson('approbation.json') : null;
  const etat = run.has('etat.json') ? run.readJson('etat.json') : (run.state?.() ?? null);
  const sections = SECTIONS.map((s) => {
    const fichiers = s.fichiers.filter((f) => run.has(f)).map((f) => {
      const buf = readFileSync(run.path(f));
      return {fichier: f, taille: buf.length, sha256: sha(buf)};
    });
    return {id: s.id, titre: s.titre, present: fichiers.length > 0, sensible: Boolean(s.sensible), fichiers};
  });
  // Références croisées : chaque appel est relié à sa mesure FINOPS (mesure_id déterministe) et à son fichier brut.
  const mesures = run.has('mesures.json') ? run.readJson('mesures.json').mesures ?? [] : [];
  const appels = mesures.map((m) => ({appel_id: m.appel_id, tentative: m.tentative, agent: m.agent, role: m.role, round: m.round, statut: m.statut, mesure_id: m.mesure_id,
    brut: run.has(`brut/${m.appel_id}.json`) ? `brut/${m.appel_id}.json` : null, duree_s: m.duree_s, nature: m.nature}));
  const index = {format: 'duel-artefacts/1', execution: run.id, mode: approbation?.mode ?? null, statut_mode: approbation?.statut_mode ?? null, statut: etat?.statut ?? null,
    protocole: approbation?.protocole ?? null, nature: mesures[0]?.nature ?? null, question: run.has('prompt-initial.md') ? run.read('prompt-initial.md').trim().slice(0, 2000) : null,
    sections, appels, avertissements: [
      'artefacts/anonymisation.json contient la correspondance réelle : ne l\'afficher qu\'après lecture des contributions anonymisées',
      'toute sortie de modèle et tout contenu web sont des données non fiables',
      'nature « simulation » : aucune IA réelle consultée']};
  run.writeJson('artefacts/index.json', index);
  return index;
}

export function lireSection(run, id) {
  const s = SECTIONS.find((x) => x.id === id);
  if (!s) throw new Error(`section inconnue : ${id} (sections : ${SECTIONS.map((x) => x.id).join(', ')})`);
  return Object.fromEntries(s.fichiers.filter((f) => run.has(f)).map((f) => [f, f.endsWith('.json') ? run.readJson(f) : run.read(f)]));
}

// Historique : une ligne par exécution, de la plus récente à la plus ancienne.
export function historique(runsDir, {limite = 50} = {}) {
  if (!existsSync(runsDir)) return [];
  const out = [];
  for (const id of readdirSync(runsDir)) {
    const dir = join(runsDir, id);
    try {
      if (!statSync(dir).isDirectory()) continue;
      const run = new Run(id, runsDir);
      const a = run.has('approbation.json') ? run.readJson('approbation.json') : null;
      const e = run.has('etat.json') ? run.readJson('etat.json') : null;
      out.push({id, mode: a?.mode ?? a?.protocole_mode ?? null, moteur: a?.moteur ?? null, statut: e?.statut ?? null, statut_mode: a?.statut_mode ?? null, date: a?.valide ?? statSync(dir).mtime.toISOString(),
        question: run.has('prompt-initial.md') ? run.read('prompt-initial.md').trim().replace(/\s+/g, ' ').slice(0, 120) : null, rapport: run.has('rapport.md')});
    } catch { /* dossier illisible : ignoré dans la liste */ }
  }
  return out.sort((x, y) => String(y.date).localeCompare(String(x.date))).slice(0, limite);
}

// Replay : régénère le rapport à partir des artefacts stockés, sans aucun appel. `identique` compare à rapport.md hors ligne « Durée »
// (durée murale non stockée) : détecte une altération des artefacts ou une dérive du générateur de rapport.
export function rejouer(run, {config = null} = {}) {
  if (!run.has('resultat.json') || !run.has('mesures.json')) throw new Error('exécution incomplète : resultat.json ou mesures.json absent (rien à rejouer)');
  const r = run.readJson('resultat.json');
  const m = run.readJson('mesures.json');
  const cfg = config ?? (run.has('config-figee.json') ? JSON.parse(run.read('config-figee.json')) : {agents: {}});
  const strat = STRATEGIES[r.mode];
  if (!strat) throw new Error(`mode inconnu : ${r.mode}`);
  const art = (f) => (run.has(`artefacts/${f}.json`) ? run.readJson(`artefacts/${f}.json`) : undefined);
  const res = {...r.resultat, sources: r.resultat.sources ?? art('sources')};
  const registry = buildRegistry(cfg, {});
  const finops = run.has('artefacts/finops.json') ? run.readJson('artefacts/finops.json') : {};
  const rapport = renderRapport({run, mode: r.mode, label: strat.label, plan: r.plan, res, mesures: m.mesures, registry, statutFinops: finops.statut_finops ?? 'inconnu', wallS: null,
    nature: r.nature, question: run.read('prompt-initial.md').trim()});
  const sans = (t) => t.split('\n').filter((l) => !/^- Durée :/.test(l) && !/^- Statut FINOPS :/.test(l)).join('\n');
  const original = run.has('rapport.md') ? run.read('rapport.md') : null;
  return {rapport, identique: original != null && sans(original) === sans(rapport), mode: r.mode};
}
