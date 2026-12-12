// Outils communs : processus bornés, environnement minimal, JSON, empreintes, garde-fou.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Seules ces variables passent aux CLIs : aucune variable de session, aucun secret, aucune clé API
// (sans ANTHROPIC_API_KEY ni OPENAI_API_KEY, les CLIs utilisent les abonnements).
const ENV_KEEP = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'ComSpec', 'OS',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
  'USERNAME', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'LANG'];

export function minimalEnv() {
  const env = {};
  for (const k of ENV_KEEP) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}

// Lance une commande sans shell, avec délai maximal (arbre de processus tué au-delà).
// `onLine(line)` reçoit chaque ligne de stdout, `onErrLine(line)` chaque ligne de stderr : s'ils renvoient un motif,
// l'appel est arrêté. Au-delà de `maxOutputBytes` (stdout + stderr), l'appel est arrêté (`overflow`, DUEL-019).
export function runBounded(cmd, args, {cwd, input, timeoutMs, onLine, onErrLine, maxOutputBytes = 20_000_000}) {
  return new Promise((done) => {
    const t0 = Date.now();
    let stdout = '', stderr = '', buf = '', ebuf = '', timedOut = false, settled = false, killedReason = null, overflow = false;
    const lines = (chunk, prev, fn) => {
      const parts = (prev + chunk).split(/\r?\n/);
      const rest = parts.pop();
      for (const l of parts) {
        const reason = !killedReason && fn(l);
        if (reason) { killedReason = reason; kill(); }
      }
      return rest;
    };
    const tooBig = () => {
      if (!overflow && stdout.length + stderr.length > maxOutputBytes) { overflow = true; kill(); }
      return overflow;
    };
    const child = spawn(cmd, args, {cwd, env: minimalEnv(), windowsHide: true});
    const kill = () => {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {windowsHide: true});
      else child.kill('SIGKILL');
    };
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({code, stdout, stderr, timedOut, killedReason, overflow, durationSec: (Date.now() - t0) / 1000});
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    child.stdout.on('data', (d) => {
      if (overflow) return;
      stdout += d;
      if (tooBig()) return;
      if (onLine) buf = lines(String(d), buf, onLine);
    });
    child.stderr.on('data', (d) => {
      if (overflow) return;
      stderr += d;
      if (tooBig()) return;
      if (onErrLine) ebuf = lines(String(d), ebuf, onErrLine);
    });
    child.on('error', (e) => { stderr += String(e); finish(-1); });
    // La dernière ligne peut ne pas se terminer par un saut de ligne : les observateurs la reçoivent aussi, sinon un
    // événement interdit en fin de flux passerait inaperçu.
    const flush = (rest, fn) => { if (rest && fn && !killedReason) killedReason = fn(rest) || null; };
    child.on('close', (code) => { flush(buf, onLine); flush(ebuf, onErrLine); finish(code); });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const tryJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
export const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
export const exists = existsSync;

// Écriture atomique : fichier temporaire puis renommage (pas de fichier à moitié écrit après un arrêt).
export function writeFileAtomic(f, content) {
  mkdirSync(dirname(f), {recursive: true});
  const tmp = `${f}.tmp-${process.pid}`;
  writeFileSync(tmp, content);
  // Windows : le renommage échoue (EPERM/EBUSY/EACCES) si un lecteur (autre processus, suivi du Runner) a le fichier ouvert à cet instant : nouvel essai bref.
  for (let i = 0; ; i++) {
    try { renameSync(tmp, f); return; } catch (e) {
      if (i >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}
export const writeJson = (f, o) => writeFileAtomic(f, JSON.stringify(o, null, 2) + '\n');

export const round5 = (n) => Math.round(n / 5) * 5;
export const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// Quota épuisé, limite d'usage, surcharge : l'exécution se met en pause, sans nouvel appel.
export const QUOTA_RE = /usage limit|hit your limit|limit reached|quota|RESOURCE_EXHAUSTED|rate.?limit|\b429\b|overloaded/i;

// Heure de retour annoncée (« try again at 11:40 AM »), sinon null.
export function retryAtOf(text, now = new Date()) {
  const m = /try again at (\d{1,2}):(\d{2}) ?([AP]M)?/i.exec(text ?? '');
  if (!m) return null;
  const d = new Date(now);
  let h = Number(m[1]);
  if (m[3]) h = (h % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  d.setHours(h, Number(m[2]), 0, 0);
  if (d < now) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

// Garde-fou avant tout envoi : données manifestement personnelles ou secrètes.
// Filet secondaire : la protection principale reste le cadrage relu et validé.
const BLOCKED = [
  [/\b[A-Za-z]:\\(Users|Documents)/i, 'chemin de fichier local'],
  [/\/(Users|home)\/[^\s/]+\//, 'chemin de fichier local'],
  [/[\w.+-]+@[\w-]+\.[a-z]{2,}/i, 'adresse e-mail'],
  [/\b(sk|rk|pk)-[A-Za-z0-9_-]{16,}/, 'clé API'],
  [/AIza[0-9A-Za-z_-]{20,}/, 'clé Google'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/, 'jeton GitHub'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'clé privée'],
  [/\b(password|passwd|mot de passe|secret|token)\s*[:=]/i, 'identifiant'],
  [/\b(?:\d[ -]?){13,19}\b/, 'numéro de carte possible'],
  [/\bFR\d{2}(?: ?\d{4}){5}/, 'IBAN'],
];
export function guard(text, extra = []) {
  const rules = [...BLOCKED, ...extra.map((r) => [new RegExp(r.pattern, r.flags ?? 'i'), r.label])];
  return [...new Set(rules.filter(([re]) => re.test(text)).map(([, label]) => label))];
}

// Masquage des secrets avant toute persistance ou restitution (journaux, raisons d'erreur, rapports servis en HTTP).
// `exacts` : valeurs littérales à masquer en plus des motifs (ex. jeton du Runner). Motifs volontairement étroits.
const MASQUE = '[SECRET-MASQUÉ]';
const REDACT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
];
const AFFECTATION = /\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|credential)[A-Za-z0-9_.-]*)(["']?\s*[:=]\s*["']?)([^\s"',;]{4,})/gi;
export function redact(text, exacts = []) {
  if (text == null) return text;
  let t = String(text);
  for (const e of exacts) if (typeof e === 'string' && e.length >= 8) t = t.split(e).join(MASQUE);
  for (const re of REDACT) t = t.replace(re, MASQUE);
  return t.replace(AFFECTATION, (_, k, sep) => `${k}${sep}${MASQUE}`);
}

export const nowIso = () => new Date().toISOString();
export const truncate = (s, n) => (s && s.length > n ? `${s.slice(0, n)}\n[… tronqué à ${n} caractères ; original intégral dans les archives]` : s ?? '');
