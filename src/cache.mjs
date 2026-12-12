// DUEL V3, étape 3 : cache documentaire par URL.
// cache/pages/<sha256(url)>.json = {url, final_url, fetched_at, statut, http, type_contenu, tronque,
// sha256_texte, texte}. Seules les pages lues avec succès (« accessible ») sont gardées : une page
// inaccessible ou bloquée est retentée au duel suivant. Une entrée expirée, illisible ou dont
// l'empreinte ne correspond plus au texte est ignorée (relue sur le réseau, puis réécrite).
// Le dossier du cache est hors du dépôt (exclu de git) : les pages lues sont des données non fiables.
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const hash = (s) => createHash('sha256').update(s).digest('hex');

export function pageCache({dir, ttlDays = 7, now = () => Date.now()} = {}) {
  if (!dir) throw new Error('pageCache : dossier requis');
  const pages = join(dir, 'pages');
  const file = (url) => join(pages, `${hash(url)}.json`);
  const stats = {hits: 0, misses: 0, expired: 0, corrupt: 0, writes: 0};
  return {
    stats,
    get(url) {
      let e;
      try { e = JSON.parse(readFileSync(file(url), 'utf8')); } catch (err) {
        if (err.code === 'ENOENT') stats.misses += 1; else stats.corrupt += 1;
        return null;
      }
      if (!e || e.url !== url || typeof e.texte !== 'string' || e.sha256_texte !== hash(e.texte)) { stats.corrupt += 1; return null; }
      const age = now() - Date.parse(e.fetched_at);
      if (!(age >= 0 && age <= ttlDays * 86400_000)) { stats.expired += 1; return null; }
      stats.hits += 1;
      return {statut: 'accessible', http: e.http, type_contenu: e.type_contenu, ...(e.tronque ? {tronque: true} : {}),
        ...(e.final_url && e.final_url !== url ? {redirections: [e.final_url]} : {}), texte: e.texte, depuis_cache: e.fetched_at};
    },
    set(url, page) {
      if (page?.statut !== 'accessible' || typeof page.texte !== 'string') return false;
      mkdirSync(pages, {recursive: true});
      const entry = {url, final_url: page.redirections?.at(-1) ?? url, fetched_at: new Date(now()).toISOString(), statut: page.statut,
        http: page.http ?? null, type_contenu: page.type_contenu ?? null, tronque: Boolean(page.tronque),
        sha256_texte: hash(page.texte), texte: page.texte};
      const tmp = `${file(url)}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(entry));
      renameSync(tmp, file(url)); // écriture atomique : jamais d'entrée à moitié écrite
      stats.writes += 1;
      return true;
    },
  };
}
