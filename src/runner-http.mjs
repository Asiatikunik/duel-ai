// Interface HTTP du Runner : contrat d'intégration pour un client externe. Aucune dépendance.
// Authentification : jeton porteur (comparaison à temps constant) ET liste blanche de chat_id (en-tête X-Chat-Id).
// Écoute sur 127.0.0.1 par défaut ; aucune exposition réseau n'est faite par le Runner lui-même.
import {timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {RunnerError} from './runner.mjs';

const MAX_BODY = 16 * 1024;

const egal = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

function lireCorps(req) {
  return new Promise((resolve, reject) => {
    let n = 0, tropGros = false;
    const parts = [];
    req.on('data', (d) => {
      n += d.length;
      if (n > MAX_BODY) { if (!tropGros) { tropGros = true; reject(new RunnerError('corps_trop_gros', `corps limité à ${MAX_BODY} octets`, 413)); } return; }
      parts.push(d);
    });
    req.on('end', () => {
      if (!parts.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch { reject(new RunnerError('json_invalide', 'corps JSON invalide', 400)); }
    });
    req.on('error', reject);
  });
}

export function createRunnerServer(runner, {token, chatIds}) {
  if (typeof token !== 'string' || token.length < 24) throw new Error('jeton Runner requis (24 caractères minimum)');
  const allowed = new Set((chatIds ?? []).map(String).filter(Boolean));
  if (!allowed.size) throw new Error('liste blanche de chat_id requise (au moins un)');

  const send = (res, code, body) => {
    const s = JSON.stringify(body);
    res.writeHead(code, {'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(s), 'cache-control': 'no-store', connection: 'close'});
    res.end(s);
  };

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const parts = url.pathname.split('/').filter(Boolean);
      if (req.method === 'GET' && url.pathname === '/sante') return send(res, 200, {ok: true});
      const auth = String(req.headers.authorization ?? '');
      if (!auth.startsWith('Bearer ') || !egal(auth.slice(7), token)) throw new RunnerError('non_autorise', 'jeton absent ou invalide', 401);
      const chat = String(req.headers['x-chat-id'] ?? '');
      if (!allowed.has(chat)) throw new RunnerError('chat_refuse', 'chat_id non autorisé', 403);

      if (parts[0] === 'duels' && req.method === 'GET' && parts.length === 1) return send(res, 200, {duels: runner.list(), actif: runner.actif()?.id ?? null});
      if (parts[0] !== 'duel') throw new RunnerError('route_inconnue', 'route inconnue', 404);
      if (req.method === 'POST' && parts.length === 1) {
        const b = await lireCorps(req);
        const r = runner.submit({question: b.question, mode: b.mode, cle: b.cle ?? req.headers['idempotency-key'] ?? null});
        return send(res, r.doublon ? 200 : 201, r);
      }
      const id = parts[1];
      if (req.method === 'GET' && parts.length === 2) return send(res, 200, runner.get(id));
      if (req.method === 'GET' && parts[2] === 'rapport') return send(res, 200, runner.report(id));
      if (req.method === 'POST' && parts[2] === 'approve') { const b = await lireCorps(req); return send(res, 200, runner.approve(id, {par: b.par ?? `chat:${chat}`})); }
      if (req.method === 'POST' && parts[2] === 'cancel') return send(res, 200, await runner.cancel(id));
      if (req.method === 'POST' && parts[2] === 'resume') return send(res, 200, runner.resume(id, {maintenant: (await lireCorps(req)).maintenant === true}));
      throw new RunnerError('route_inconnue', 'route inconnue', 404);
    } catch (e) {
      if (e instanceof RunnerError) return send(res, e.http, {erreur: e.code, detail: e.message});
      send(res, 500, {erreur: 'interne', detail: 'erreur interne du Runner'}); // aucun détail interne (chemins, trace) vers le client
    }
  });
}
