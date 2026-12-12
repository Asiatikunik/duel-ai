#!/usr/bin/env node
// DUEL — audit de l'historique git AVANT toute publication.
//
//   node outils/audit-historique.mjs [plage]     plage git, défaut : --all (toutes les références)
//   node outils/audit-historique.mjs origin/main..HEAD
//
// Lit CHAQUE version de chaque fichier de chaque commit de la plage (pas seulement l'état final),
// plus les métadonnées des commits. N'affiche JAMAIS une valeur trouvée : seulement la catégorie,
// le commit, le fichier et le nombre d'occurrences. Lecture seule ; aucun appel réseau.
// Code de sortie : nombre de catégories BLOQUANTES trouvées (0 = publiable selon ces règles).
import {execFileSync} from 'node:child_process';
import {basename} from 'node:path';

const plage = process.argv.slice(2);
const git = (args, input) => execFileSync('git', args, {maxBuffer: 1 << 30, ...(input === undefined ? {} : {input: Buffer.from(input)})});
const txt = (args) => git(args).toString('utf8');

// Nom d'utilisateur local, calculé à l'exécution (jamais écrit dans ce fichier).
const moi = [process.env.USERNAME, process.env.USER, basename(process.env.USERPROFILE ?? process.env.HOME ?? '')]
  .filter((x) => x && x.length >= 3);
const echap = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// [catégorie, expression, bloquante]
const REGLES = [
  ['secret : clé de type sk-', /sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g, true],
  ['secret : jeton GitHub', /gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/g, true],
  ['secret : en-tête Bearer avec valeur', /Bearer\s+[A-Za-z0-9._-]{24,}/g, true],
  ['secret : clé privée', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, true],
  ['secret : JWT', /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./g, true],
  ['secret : jeton de bot Telegram', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g, true],
  ['secret : affectation de clé', /\b[A-Z0-9_]*(?:API_KEY|SECRET|PASSWORD|ACCESS_TOKEN)\s*[=:]\s*["']?[A-Za-z0-9._-]{16,}/g, true],
  ['donnée personnelle : adresse e-mail', /[A-Za-z0-9._%+-]+@(?!exemple\.|example\.|[a-z-]+\.invalid|anthropic\.com|users\.noreply\.github\.com)[A-Za-z0-9-]+\.[A-Za-z.]{2,}/g, true],
  ['donnée personnelle : chemin de profil', /[A-Za-z]:[\\/]+Users[\\/]+(?!<|Public)[^\\/\s"'`]+|\/home\/[a-z][^/\s"'`]*|\/c\/Users\/[^/\s"'`]+/g, true],
  ...(moi.length ? [['donnée personnelle : nom d\'utilisateur local', new RegExp(moi.map(echap).join('|'), 'gi'), true]] : []),
  ['identifiant de session (Claude, Codex)', /"(?:session_id|thread_id|conversation_id)"\s*:\s*"[^"]+"/g, false],
  ['identifiant UUID', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, false],
  ['coût ou compte facturé', /"total_cost_usd"\s*:/g, false],
];
// Chemins qui ne devraient jamais être publiés, quelle que soit leur teneur.
const CHEMINS = [
  ['fichier .env', /(^|\/)\.env(\.|$)/, true],
  ['archive', /\.(zip|tar|tgz|gz|7z|age)$/, true],
  ['cache documentaire', /^cache\//, true],
  ['dossier archives/', /^archives\//, true],
  ['exécution réelle hors référence', /^runs\/(?!\.gitkeep$|2026-11-25-test-tour-eiffel\/)/, true],
  ['flux brut d\'un agent (à relire)', /\.flux\.txt$/, false],
];

const commits = txt(['rev-list', ...(plage.length ? plage : ['--all'])]).split('\n').filter(Boolean);
const trouve = new Map(); // catégorie -> {bloquante, lieux:Set}
const noter = (cat, bloquante, lieu, n = 1) => {
  const e = trouve.get(cat) ?? {bloquante, lieux: new Map()};
  e.lieux.set(lieu, (e.lieux.get(lieu) ?? 0) + n);
  trouve.set(cat, e);
};

// Métadonnées : auteurs et messages.
for (const c of commits) {
  const [nom, mail, msg] = txt(['show', '-s', '--format=%an%x00%ae%x00%B', c]).split('\0');
  const court = c.slice(0, 7);
  if (!/(@users\.noreply\.github\.com|\.invalid|@exemple\.)$/.test(mail.trim())) noter('métadonnée : adresse e-mail d\'auteur', false, court);
  for (const [cat, re, bloq] of REGLES) {
    const n = (`${nom}\n${msg}`.match(re) ?? []).length;
    if (n && !cat.startsWith('identifiant UUID')) noter(`message ou auteur : ${cat}`, bloq, court, n);
  }
}

// Contenus : chaque blob distinct n'est lu qu'une fois, mais rattaché à tous ses commits.
const blobs = new Map(); // sha -> [lieux]
for (const c of commits) {
  for (const l of txt(['ls-tree', '-r', '-z', c]).split('\0').filter(Boolean)) {
    const [meta, chemin] = l.split('\t');
    const sha = meta.split(' ')[2];
    for (const [cat, re, bloq] of CHEMINS) if (re.test(chemin)) noter(`chemin : ${cat}`, bloq, `${c.slice(0, 7)}:${chemin}`);
    if (!blobs.has(sha)) blobs.set(sha, []);
    blobs.get(sha).push(`${c.slice(0, 7)}:${chemin}`);
  }
}
const shas = [...blobs.keys()];
const sortie = git(['cat-file', '--batch'], shas.join('\n') + '\n');
let pos = 0;
for (const sha of shas) {
  const fin = sortie.indexOf(10, pos);
  const taille = Number(sortie.subarray(pos, fin).toString().split(' ')[2]);
  const contenu = sortie.subarray(fin + 1, fin + 1 + taille);
  pos = fin + 1 + taille + 1;
  if (contenu.includes(0)) continue; // binaire
  const t = contenu.toString('utf8');
  for (const [cat, re, bloq] of REGLES) {
    const n = (t.match(re) ?? []).length;
    if (n) for (const lieu of blobs.get(sha)) noter(cat, bloq, lieu, n);
  }
}

console.log(`DUEL — audit de ${commits.length} commit(s), ${shas.length} version(s) de fichier distinctes (${plage.join(' ') || '--all'})\n`);
let bloquantes = 0;
for (const [cat, {bloquante, lieux}] of [...trouve].sort((a, b) => b[1].bloquante - a[1].bloquante)) {
  bloquantes += bloquante;
  const fichiers = new Set([...lieux.keys()].map((l) => l.split(':').slice(1).join(':') || l));
  const cs = new Set([...lieux.keys()].map((l) => l.split(':')[0]));
  console.log(`${bloquante ? 'BLOQUANT ' : 'À DÉCIDER'} ${cat} — ${cs.size} commit(s), ${fichiers.size} fichier(s)`);
  for (const f of [...fichiers].slice(0, 6)) console.log(`           ${f}`);
  if (fichiers.size > 6) console.log(`           … et ${fichiers.size - 6} autre(s)`);
}
if (!trouve.size) console.log('rien à signaler');
console.log(`\n${bloquantes} catégorie(s) bloquante(s). Aucune valeur n'est affichée .`);
process.exit(bloquantes);
