// Pont Telegram → Runner (PROTOTYPE ISOLÉ, simulation). Aucune dépendance, aucun jeton Telegram, aucun appel réseau propre :
// `send` (envoi d'un message) et `fetch` (appel du Runner) sont injectés. Toute la logique métier reste dans le Runner ;
// ce module ne fait que traduire des commandes de chat en appels HTTP et des réponses en messages.
// Intégration réelle prévue : un module externe qui appelle `handle()`.
import {existsSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {ID_RE} from './store.mjs';
import {readJson, redact, writeJson} from './util.mjs';

export const MAX_TG = 3900; // limite Telegram : 4096 caractères par message
const NOTIFIABLES = new Set(['termine', 'termine-avec-reserves', 'erreur', 'annule', 'timeout', 'interrompu', 'pause']);
const LIBELLE = {
  'en-attente-approbation': 'en attente de votre approbation', 'en-file': 'approuvé, en file d\'attente', 'en-cours': 'en cours',
  pause: 'en pause (quota)', termine: 'terminé', 'termine-avec-reserves': 'terminé avec réserves', erreur: 'en erreur',
  annule: 'annulé', timeout: 'arrêté (délai dépassé)', interrompu: 'interrompu (redémarrage)',
};
export const BANDEAU_REPLAY = '⚠ REPLAY — rapport archivé rejoué pour démonstration. Aucun appel IA, aucun nouveau DUEL, rien n\'a été exécuté.';
export const AIDE = [
  'Commandes DUEL :',
  '/duel [simple|verif|normal|complexe] <question> — prépare un DUEL (rien ne part sans /ok ; sans mode : quick)',
  '/ok <id> — approuve et lance',
  '/suivi [id] — progression',
  '/annuler <id> — annule',
  '/rapport <id> — rapport final',
  '/duels — liste',
  '/replay [id] — rejoue un rapport archivé (démonstration, aucun appel IA)',
].join('\n');

const decoupe = (t, n = MAX_TG, max = 3) => {
  const out = [];
  for (let i = 0; i < t.length && out.length < max; i += n) out.push(t.slice(i, i + n));
  if (t.length > n * max) out[max - 1] += '\n[… suite tronquée : rapport intégral dans les archives du Runner]';
  return out;
};

export class RunnerClient {
  constructor({base, token, fetch: f = globalThis.fetch, timeoutMs = 10000}) { Object.assign(this, {base, token, f, timeoutMs}); }
  async call(method, path, chat, body) {
    let r;
    try {
      r = await this.f(this.base + path, {
        method, signal: AbortSignal.timeout(this.timeoutMs), body: body === undefined ? undefined : JSON.stringify(body),
        headers: {authorization: `Bearer ${this.token}`, 'x-chat-id': String(chat), 'content-type': 'application/json', ...(body?.cle ? {'idempotency-key': body.cle} : {})},
      });
    } catch { return {code: 0, body: {erreur: 'injoignable', detail: 'Runner injoignable'}}; }
    let b = null;
    try { b = await r.json(); } catch { b = {erreur: 'reponse_invalide', detail: 'réponse illisible'}; }
    return {code: r.status, body: b};
  }
}

export class Bridge {
  // client: RunnerClient ; send(chat, texte) ; stateFile: suivi des tâches et notifications (JSON) ; replayDir: dossier d'exécutions archivées.
  constructor({client, send, chatIds, stateFile = null, replayDir = null, maxEnAttente = 2}) {
    this.client = client; this.send = send; this.replayDir = replayDir; this.maxEnAttente = maxEnAttente; this.stateFile = stateFile;
    this.allowed = new Set((chatIds ?? []).map(String));
    if (!this.allowed.size) throw new Error('liste blanche de chat_id requise');
    this.etat = stateFile && existsSync(stateFile) ? readJson(stateFile) : {vus: [], jobs: {}};
    this.files = new Map(); // sérialisation par chat : deux messages d'un même chat ne s'exécutent jamais en parallèle
  }
  sauve() { if (this.stateFile) writeJson(this.stateFile, this.etat); }
  async dit(chat, texte) { for (const p of decoupe(redact(texte))) await this.send(chat, p); }

  // Point d'entrée : événement au format Telegram (update). Retourne true si traité, false si ignoré.
  handle(update) {
    const m = update?.message;
    const chat = m?.chat?.id, texte = m?.text;
    if (chat == null || typeof texte !== 'string') return Promise.resolve(false);
    if (!this.allowed.has(String(chat)) || (m.chat.type && m.chat.type !== 'private')) return Promise.resolve(false); // inconnus et groupes : silence
    const suite = (this.files.get(String(chat)) ?? Promise.resolve()).then(() => this.traite(String(chat), update.update_id, texte.trim()));
    this.files.set(String(chat), suite.catch(() => {}));
    return suite;
  }

  async traite(chat, uid, texte) {
    if (uid != null) { // Telegram rejoue parfois une mise à jour : un update_id déjà vu n'a aucun effet
      if (this.etat.vus.includes(uid)) return false;
      this.etat.vus = [...this.etat.vus, uid].slice(-500); this.sauve();
    }
    const [cmd0, ...reste] = texte.split(/\s+/);
    const cmd = cmd0.toLowerCase().replace(/@\w+$/, ''), arg = reste.join(' ').trim();
    try {
      switch (cmd) {
        case '/duel': await this.creer(chat, uid, texte.slice(cmd0.length).trim()); break;
        case '/ok': await this.agir(chat, 'approve', arg, 'en-attente-approbation'); break;
        case '/annuler': await this.agir(chat, 'cancel', arg); break;
        case '/suivi': await this.suivi(chat, arg); break;
        case '/rapport': await this.rapport(chat, arg); break;
        case '/duels': await this.liste(chat); break;
        case '/replay': await this.replay(chat, arg); break;
        case '/start': case '/aide': case '/help': await this.dit(chat, AIDE); break;
        default: await this.dit(chat, `Commande inconnue. ${AIDE}`);
      }
    } catch { await this.dit(chat, 'Erreur interne du pont ; aucune action n\'a été confirmée. Réessayez ou consultez /duels.'); }
    return true;
  }

  erreur(r) {
    const d = r.body?.detail ?? 'erreur';
    const t = {0: 'Le Runner est injoignable : rien n\'a été lancé.', 401: 'Accès au Runner refusé (configuration).', 403: 'Ce chat n\'est pas autorisé.', 404: 'Identifiant introuvable.',
      409: `Action impossible dans l'état actuel : ${d}`, 413: 'Message trop long.', 422: `Refusé : ${d}`, 429: `Plafond atteint : ${d}`}[r.code];
    return t ?? `Erreur du Runner (${r.code}) : ${d}`;
  }
  // Résout un identifiant : celui donné, sinon l'unique tâche du chat (éventuellement filtrée par statut).
  async resout(chat, arg, statut) {
    if (arg) return ID_RE.test(arg) ? arg : null;
    const mes = Object.entries(this.etat.jobs).filter(([, j]) => j.chat === chat).map(([id]) => id);
    if (!statut) return mes.at(-1) ?? null;
    const l = await this.client.call('GET', '/duels', chat);
    const ok = (l.body?.duels ?? []).filter((d) => mes.includes(d.id) && d.statut === statut);
    return ok.length === 1 ? ok[0].id : null;
  }

  async creer(chat, uid, question) {
    // Mode V4 optionnel en premier mot : /duel simple … ; sinon comportement historique (le Runner choisit son mode par défaut).
    const m = /^(simple|verif|normal|complexe)(?:\s+|$)/i.exec(question ?? '');
    const mode = m ? m[1].toLowerCase() : undefined;
    if (m) question = question.slice(m[0].length).trim();
    if (!question) return this.dit(chat, 'Usage : /duel [simple|verif|normal|complexe] <votre question>');
    const l = await this.client.call('GET', '/duels', chat);
    if (l.code !== 200) return this.dit(chat, this.erreur(l));
    const mes = (l.body.duels ?? []).filter((d) => this.etat.jobs[d.id]?.chat === chat && d.statut === 'en-attente-approbation');
    if (mes.length >= this.maxEnAttente) return this.dit(chat, `Déjà ${mes.length} DUEL en attente d'approbation (${mes.map((d) => d.id).join(', ')}). Approuvez (/ok) ou annulez (/annuler) avant d'en créer un autre.`);
    const r = await this.client.call('POST', '/duel', chat, {question, ...(mode ? {mode} : {}), cle: uid != null ? `tg-${chat}-${uid}` : undefined});
    if (r.code !== 201 && r.code !== 200) return this.dit(chat, this.erreur(r));
    this.etat.jobs[r.body.id] = {chat, notifie: null}; this.sauve();
    const occupe = l.body.actif ? ` Un DUEL est déjà en cours (${l.body.actif}) : le vôtre attendra son tour après approbation.` : '';
    await this.dit(chat, `${r.code === 200 ? 'Demande déjà enregistrée' : 'DUEL préparé'} : ${r.body.id}\nMode : ${r.body.mode}\nQuestion : ${question.slice(0, 300)}\nRien n'est lancé. Pour approuver : /ok ${r.body.id}${occupe}`);
  }

  async agir(chat, action, arg, statutAttendu) {
    const id = await this.resout(chat, arg, statutAttendu);
    if (!id) return this.dit(chat, action === 'approve' ? 'Précisez l\'identifiant : /ok <id> (zéro ou plusieurs DUEL en attente).' : 'Précisez l\'identifiant : /annuler <id>');
    const r = await this.client.call('POST', `/duel/${id}/${action}`, chat, {par: `telegram:${chat}`});
    if (r.code !== 200) return this.dit(chat, this.erreur(r));
    if (!this.etat.jobs[id]) this.etat.jobs[id] = {chat, notifie: null};
    this.etat.jobs[id].notifie = r.body.statut === 'annule' ? 'annule' : this.etat.jobs[id].notifie; this.sauve();
    await this.dit(chat, action === 'approve' ? `Approuvé : ${id} (${LIBELLE[r.body.statut] ?? r.body.statut}). Notification à la fin.` : `Annulé : ${id}.`);
  }

  async suivi(chat, arg) {
    const id = await this.resout(chat, arg);
    if (!id) return this.dit(chat, 'Aucun DUEL à suivre. /duels pour la liste.');
    const r = await this.client.call('GET', `/duel/${id}`, chat);
    if (r.code !== 200) return this.dit(chat, this.erreur(r));
    const p = r.body.progression;
    const prog = p && !p.erreur ? `\nÉtapes : ${p.etapes_terminees.length}/${p.etapes_total ?? '?'}${p.etape_courante ? ` (en cours : ${p.etape_courante})` : ''}\nAppels : ${p.appels}/${p.plafond_appels ?? '?'}` : '';
    await this.dit(chat, `${id} : ${LIBELLE[r.body.statut] ?? r.body.statut}${prog}${r.body.raison ? `\nRaison : ${r.body.raison}` : ''}${r.body.retryAt ? `\nReprise possible à ${r.body.retryAt}` : ''}`);
  }

  async rapport(chat, arg) {
    const id = await this.resout(chat, arg);
    if (!id) return this.dit(chat, 'Précisez l\'identifiant : /rapport <id>');
    const r = await this.client.call('GET', `/duel/${id}/rapport`, chat);
    if (r.code !== 200) return this.dit(chat, this.erreur(r));
    const res = r.body.statut === 'termine-avec-reserves' ? '(terminé avec réserves)\n' : '';
    await this.dit(chat, `${res}${r.body.rapport_md}`);
  }

  async liste(chat) {
    const r = await this.client.call('GET', '/duels', chat);
    if (r.code !== 200) return this.dit(chat, this.erreur(r));
    const mes = (r.body.duels ?? []).filter((d) => this.etat.jobs[d.id]?.chat === chat).slice(-10);
    await this.dit(chat, mes.length ? mes.map((d) => `${d.id} — ${LIBELLE[d.statut] ?? d.statut}`).join('\n') + (r.body.actif ? `\nActif : ${r.body.actif}` : '') : 'Aucun DUEL pour ce chat.');
  }

  // REPLAY : rejoue un rapport archivé. N'appelle ni le Runner ni le moteur ; bandeau obligatoire ; secrets masqués.
  async replay(chat, arg) {
    if (!this.replayDir) return this.dit(chat, 'REPLAY non configuré.');
    if (!arg) return this.dit(chat, 'Usage : /replay <id d\'exécution archivée>');
    const f = join(this.replayDir, arg, 'rapport.md');
    if (!ID_RE.test(arg) || !existsSync(f) || statSync(f).size > 200_000) return this.dit(chat, 'Rapport archivé introuvable.');
    const t = readFileSync(f, 'utf8');
    if (!t.startsWith('# DUEL')) return this.dit(chat, 'Archive non reconnue comme rapport DUEL.');
    await this.dit(chat, `${BANDEAU_REPLAY}\n\n${t}\n\n${BANDEAU_REPLAY}`);
  }

  // Notification de fin : à appeler périodiquement (ou depuis un événement). Un statut n'est notifié qu'une fois.
  async notifier() {
    const r = await this.client.call('GET', '/duels', [...this.allowed][0]);
    if (r.code !== 200) return 0;
    let n = 0;
    for (const d of r.body.duels ?? []) {
      const j = this.etat.jobs[d.id];
      if (!j || !NOTIFIABLES.has(d.statut) || j.notifie === d.statut) continue;
      j.notifie = d.statut; this.sauve(); n++;
      await this.dit(j.chat, `DUEL ${d.id} : ${LIBELLE[d.statut]}.${d.statut === 'termine' || d.statut === 'termine-avec-reserves' ? `\nRécupérez le rapport : /rapport ${d.id}` : d.statut === 'pause' ? `\nReprise : relancez après le retour du quota.` : `\nDétails : /suivi ${d.id}`}`);
    }
    return n;
  }
}
