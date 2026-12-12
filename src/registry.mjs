// Registre central des connaissances, reconstruit à partir du journal d'événements (event sourcing).
// Rien n'est modifié en place : une révision ajoute une version, un retrait change un statut, et le
// journal garde qui a fait quoi, à quelle étape.
import {FACTUAL} from './schemas.mjs';

const pad = (n) => String(n).padStart(3, '0');

export function emptyRegistry() {
  return {contributions: {}, sources: {}, preuves: {}, objections: {}, confirmations: {}, doublons: [], remarques: {}, rejets: []};
}

// Chiffres, unités et dates d'un texte (garde-fou des doublons : deux affirmations aux nuances chiffrées différentes
// ne sont jamais fusionnées).
const UNITS = '%|°|litres?|liters?|degr[ée]s?|degrees?|km\\/h|m\\/s|mph|tr\\/min|rpm|km|cm|mm|m|yards?|yds?|yd|ft|pieds?|kg|g|lbs?|s|min|h|ans?|années?|years?';
export function quantities(text) {
  const t = String(text ?? '').toLowerCase().replace(/[−–]/g, '-').replace(/(\d)[\s  ](?=\d{3}\b)/g, '$1');
  const re = new RegExp(`(^|[^\\w.])(-?)(\\d+(?:[.,]\\d+)?)\\s*(${UNITS})?(?![\\w])`, 'g');
  return [...t.matchAll(re)].map((m) => `${m[2]}${m[3].replace(',', '.')}${m[4] ? ` ${m[4].replace(/s$/, '')}` : ''}`).sort();
}

export function fold(events) {
  const r = emptyRegistry();
  for (const e of events) {
    switch (e.type) {
      case 'contribution.ajoutee':
        r.contributions[e.id] = {id: e.id, agent: e.agent, modele: e.modele, etape: e.etape, type: e.ctype,
          texte: e.texte, porteuse: e.porteuse, confiance: e.confiance, depend_de: e.depend_de ?? [],
          evaluation: e.evaluation ?? null, statut: 'active',
          versions: [{v: 1, texte: e.texte, agent: e.agent, etape: e.etape}],
          preuves: [], objections: [], confirmations: []};
        break;
      case 'source.ajoutee':
        r.sources[e.id] = {id: e.id, url: e.url, url_norm: e.url_norm, domaine: e.domaine, titre: e.titre,
          type_source: e.type_source, date: e.date, origine: e.origine, agent: e.agent, etape: e.etape, verification: null};
        break;
      case 'preuve.ajoutee': {
        // version : version EXACTE de l'affirmation que la preuve soutient ou contredit (DUEL-005). Une preuve d'une
        // version antérieure reste dans l'historique mais ne compte plus pour la version courante.
        r.preuves[e.id] = {id: e.id, contribution: e.contribution, source: e.source, extrait: e.extrait, role: e.role, version: e.version ?? 1,
          agent: e.agent, etape: e.etape, objection: e.objection ?? null, confirmation: e.confirmation ?? null, verification: null};
        const c = r.contributions[e.contribution];
        if (c && e.role === 'soutien') c.preuves.push(e.id);
        if (e.objection && r.objections[e.objection]) r.objections[e.objection].preuves.push(e.id);
        if (e.confirmation && r.confirmations[e.confirmation]) r.confirmations[e.confirmation].preuves.push(e.id);
        break;
      }
      case 'objection.ajoutee':
        r.objections[e.id] = {id: e.id, cible: e.cible, agent: e.agent, etape: e.etape, categorie: e.categorie, version: e.version ?? 1,
          force: e.force, force_declaree: e.force_declaree, argument: e.argument, dependances_proposees: e.dependances_proposees ?? [],
          preuves: [], statut: 'ouverte', reponse: null};
        r.contributions[e.cible]?.objections.push(e.id);
        break;
      case 'confirmation.ajoutee':
        r.confirmations[e.id] = {id: e.id, cible: e.cible, agent: e.agent, etape: e.etape, argument: e.argument, version: e.version ?? 1,
          autorite: e.autorite ?? [], preuves: []};
        r.contributions[e.cible]?.confirmations.push(e.id);
        break;
      case 'contribution.dependances_modifiees': {
        const c = r.contributions[e.id];
        if (c) {
          (c.dependances_historique ??= []).push({avant: c.depend_de, apres: e.depend_de, agent: e.agent, etape: e.etape, objection: e.objection});
          c.depend_de = e.depend_de;
        }
        break;
      }
      // Groupe de doublons PROPOSÉ par un agent (DUEL-022) : tracé, mais utilisé dans les scores seulement après
      // confirmation de l'équivalence par un AUTRE agent (même groupe déclaré à l'identique).
      case 'doublon.declare':
        r.doublons.push({id: e.id, ids: e.ids, agent: e.agent, etape: e.etape, justification: e.justification, confirmations: [], confirme: false});
        break;
      case 'doublon.confirme': {
        const g = r.doublons.find((x) => x.id === e.groupe);
        if (g) { g.confirmations.push({agent: e.agent, etape: e.etape, justification: e.justification}); g.confirme = true; }
        break;
      }
      // Contrôle contradictoire de la pertinence d'une preuve réutilisée après correction (DUEL-021).
      case 'preuve.controlee':
        if (r.preuves[e.preuve]) r.preuves[e.preuve].controle = {agent: e.agent, etape: e.etape, verdict: e.verdict, justification: e.justification};
        break;
      case 'remarque.ajoutee': // Red Team : erreur commune ou angle mort (R-xxx), tracé mais non noté
        r.remarques[e.id] = {id: e.id, nature: e.nature, texte: e.texte, agent: e.agent, etape: e.etape};
        break;
      case 'objection.repondue': {
        const o = r.objections[e.objection];
        if (o) {
          o.statut = {accepte: 'acceptee', partiel: 'partielle', rejete: 'rejetee'}[e.decision];
          o.reponse = {agent: e.agent, etape: e.etape, decision: e.decision, action: e.action, justification: e.justification};
        }
        break;
      }
      case 'contribution.revisee': {
        const c = r.contributions[e.id];
        if (c) {
          c.versions.push({v: c.versions.length + 1, texte: e.texte, agent: e.agent, etape: e.etape, objection: e.objection});
          c.texte = e.texte;
        }
        break;
      }
      case 'contribution.retiree': {
        const c = r.contributions[e.id];
        if (c) Object.assign(c, {statut: 'retiree', retrait: {agent: e.agent, etape: e.etape, objection: e.objection}});
        break;
      }
      case 'verification.source':
        if (r.sources[e.source]) r.sources[e.source].verification = {statut: e.statut, http: e.http, type_contenu: e.type_contenu, erreur: e.erreur,
          ...(e.obstacle ? {obstacle: e.obstacle} : {}),
          ...(e.redirections ? {redirections: e.redirections} : {}), ...(e.tronque ? {tronque: true} : {})};
        break;
      case 'verification.preuve':
        if (r.preuves[e.preuve]) r.preuves[e.preuve].verification = {extrait: e.extrait, couverture: e.couverture, ...(e.note ? {note: e.note} : {})};
        break;
      case 'rejet':
        r.rejets.push({etape: e.etape, agent: e.agent, raison: e.raison, element: e.element});
        break;
      default:
    }
  }
  return r;
}

// URL normalisée (déduplication) et domaine enregistrable approximatif (indépendance des origines).
// V3, étape 2 : une seule entité S par page. En plus de V2 (fragment, paramètres de suivi, www,
// barre finale) : http et https ramenés à https, pages AMP ramenées à la page canonique (sous-domaine
// amp., segment /amp, ?amp=1, caches AMP de Google), paramètres triés. Le port non standard reste
// distinctif (DUEL-016).
const TRACKING = /^(utm_|fbclid$|gclid$|dclid$|msclkid$|mc_cid$|mc_eid$|_ga$|_gl$|igshid$|ref$|ref_src$|amp$|outputtype$)/i;
function unwrapAmpCache(x) {
  // https://www.google.com/amp/s/exemple.org/page  ·  https://exemple-org.cdn.ampproject.org/c/s/exemple.org/page
  const m = (/^(www\.)?google\.[a-z.]+$/.test(x.hostname) && x.pathname.match(/^\/amp\/(s\/)?(.+)$/))
    || (x.hostname.endsWith('.cdn.ampproject.org') && x.pathname.match(/^\/[a-z]\/(s\/)?(.+)$/));
  return m ? new URL(`${m[1] ? 'https' : 'http'}://${m[2]}${x.search}`) : x;
}
export function normUrl(u) {
  try {
    const x = unwrapAmpCache(new URL(u.trim()));
    x.hash = '';
    for (const k of [...x.searchParams.keys()]) if (TRACKING.test(k)) x.searchParams.delete(k);
    x.searchParams.sort();
    if (x.protocol === 'http:') { x.protocol = 'https:'; if (x.port === '80') x.port = ''; }
    // host (et non hostname) : un port non standard distingue deux sites (DUEL-016).
    const host = x.host.toLowerCase().replace(/^(www|amp)\./, '');
    const path = x.pathname.replace(/\/amp(\.html)?\/?$/i, '').replace(/\/+$/, '');
    return `${x.protocol}//${host}${path}${x.search}`;
  } catch { return null; }
}
const SECOND_LEVEL = /^(co|com|org|gov|gouv|ac|edu|net)\.[a-z]{2}$/;
export function domainOf(u) {
  try {
    const parts = new URL(u).hostname.toLowerCase().replace(/^www\./, '').split('.');
    const two = parts.slice(-2).join('.');
    return SECOND_LEVEL.test(two) && parts.length > 2 ? parts.slice(-3).join('.') : two;
  } catch { return null; }
}

// Traduit la sortie d'un agent en événements. `ctx` = {etape, agent, modele, role}.
export class Ingest {
  constructor(reg, ctx) {
    this.reg = reg;
    this.ctx = ctx;
    this.events = [];
    const n = (o) => Object.keys(o).length;
    this.next = {C: n(reg.contributions), S: n(reg.sources), P: n(reg.preuves), O: n(reg.objections), K: n(reg.confirmations), G: reg.doublons.length,
      R: n(reg.remarques)};
    this.urls = new Map(Object.values(reg.sources).map((s) => [s.url_norm, s.id]));
    this.local = new Map();
    this.known = new Set(Object.keys(reg.contributions));
    // Version courante de chaque contribution, tenue à jour pendant le lot (une correction crée la version suivante).
    this.versions = new Map(Object.values(reg.contributions).map((c) => [c.id, c.versions.length]));
  }
  version(id) { return this.versions.get(id) ?? 1; }
  id(p) { return `${p}-${pad(++this.next[p])}`; }
  emit(e) { this.events.push({...e, etape: this.ctx.etape, agent: this.ctx.agent}); }
  reject(raison, element) { this.emit({type: 'rejet', raison, element: String(element).slice(0, 300)}); }

  // Ajoute (ou retrouve) une source et la relie par une preuve. Retourne l'id de preuve ou null.
  addSource(src, link) {
    const url_norm = normUrl(src.url ?? '');
    if (!url_norm || !/^https?:/.test(url_norm)) { this.reject('URL invalide', src.url); return null; }
    let sid = this.urls.get(url_norm);
    if (!sid) {
      sid = this.id('S');
      this.urls.set(url_norm, sid);
      this.emit({type: 'source.ajoutee', id: sid, url: src.url.trim(), url_norm, domaine: domainOf(url_norm), titre: src.titre,
        type_source: src.type_source, date: src.date, origine: src.origine});
    }
    const pid = this.id('P');
    this.emit({type: 'preuve.ajoutee', id: pid, source: sid, extrait: src.extrait, version: this.version(link.contribution), ...link});
    return pid;
  }

  // Contributions : les refs locales (a1…) sont traduites en C-xxx ; dépendances inconnues écartées.
  addContributions(list = []) {
    const created = [];
    for (const c of list) {
      const id = this.id('C');
      this.local.set(c.ref, id);
      created.push([id, c]);
    }
    for (const [id, c] of created) {
      const deps = [];
      for (const d of c.depend_de ?? []) {
        const target = this.local.get(d) ?? (this.known.has(d) ? d : null);
        if (target && target !== id) deps.push(target);
        else this.reject(`dépendance inconnue pour ${id}`, d);
      }
      this.emit({type: 'contribution.ajoutee', id, modele: this.ctx.modele, ctype: c.type, texte: c.texte, porteuse: c.porteuse,
        confiance: c.confiance, depend_de: [...new Set(deps)], evaluation: c.evaluation});
      this.versions.set(id, 1);
      for (const s of c.sources ?? []) this.addSource(s, {contribution: id, role: 'soutien'});
      this.known.add(id);
    }
    return created.map(([id]) => id);
  }

  // Objections : cible existante ; jamais sa propre contribution en confrontation. Une « réfutation »
  // factuelle sans aucune source est requalifiée en « affaiblissement » (règle anti-contradiction artificielle).
  addObjections(list = [], {allowOwn = false} = {}) {
    for (const o of list) {
      const target = this.reg.contributions[o.cible];
      if (!target) { this.reject('objection sur un identifiant inconnu', o.cible); continue; }
      if (!allowOwn && target.agent === this.ctx.agent) { this.reject('objection sur sa propre contribution', o.cible); continue; }
      if (target.statut === 'retiree') { this.reject('objection sur une contribution retirée', o.cible); continue; }
      const factualCat = ['factuel', 'chiffre', 'source', 'citation'].includes(o.categorie);
      const force = o.force === 'refutation' && factualCat && !(o.sources ?? []).length ? 'affaiblissement' : o.force;
      // Dépendances proposées (catégorie « dependance ») : identifiants existants seulement, jamais la cible elle-même.
      const deps = o.categorie === 'dependance' ? [...new Set(o.dependances_proposees ?? [])] : [];
      const badDeps = deps.filter((d) => !this.reg.contributions[d] || d === o.cible);
      for (const d of badDeps) this.reject(`dépendance proposée invalide pour ${o.cible}`, d);
      const id = this.id('O');
      this.emit({type: 'objection.ajoutee', id, cible: o.cible, categorie: o.categorie, force, force_declaree: o.force, argument: o.argument,
        version: this.version(o.cible), dependances_proposees: deps.filter((d) => !badDeps.includes(d))});
      for (const s of o.sources ?? []) this.addSource(s, {contribution: o.cible, role: 'contre', objection: id});
    }
  }

  // Confirmations : sources nouvelles (preuves « pour » de la version courante) et, à part, attestation de
  // l'autorité réelle d'une source déjà citée par un AUTRE agent (§5 : le domaine seul ne suffit pas).
  addConfirmations(list = []) {
    for (const k of list) {
      const target = this.reg.contributions[k.cible];
      if (!target) { this.reject('confirmation sur un identifiant inconnu', k.cible); continue; }
      if (target.agent === this.ctx.agent) { this.reject('confirmation de sa propre contribution', k.cible); continue; }
      const autorite = [];
      for (const a of k.autorite_sources ?? []) {
        const s = this.reg.sources[a.source];
        const cited = s && target.preuves.some((pid) => this.reg.preuves[pid]?.source === a.source && this.reg.preuves[pid].version === this.version(k.cible));
        if (!cited) { this.reject(`autorité attestée pour une source qui ne soutient pas ${k.cible}`, a.source); continue; }
        if (s.agent === this.ctx.agent) { this.reject('autorité attestée pour sa propre source', a.source); continue; }
        autorite.push({source: a.source, justification: a.justification});
      }
      const id = this.id('K');
      this.emit({type: 'confirmation.ajoutee', id, cible: k.cible, argument: k.argument, version: this.version(k.cible), autorite});
      for (const s of k.sources ?? []) this.addSource(s, {contribution: k.cible, role: 'soutien', confirmation: id});
    }
  }

  // Doublons (§7) : seulement des affirmations équivalentes (même type, mêmes chiffres, unités et dates). Les
  // contributions, auteurs et identifiants d'origine sont conservés : le groupe ne sert qu'à ne compter qu'une fois.
  addDoublons(list = []) {
    const grouped = new Set(this.reg.doublons.flatMap((g) => g.ids));
    const key = (ids) => [...ids].sort().join('|');
    for (const g of list) {
      const ids = [...new Set(g.ids ?? [])];
      // Même groupe déjà proposé : confirmation de l'équivalence s'il vient d'un AUTRE agent (DUEL-022).
      const same = this.reg.doublons.find((x) => key(x.ids) === key(ids));
      if (same) {
        if (same.agent === this.ctx.agent || same.confirmations.some((k) => k.agent === this.ctx.agent)) this.reject('doublon déjà proposé par cet agent', ids.join(', '));
        else this.emit({type: 'doublon.confirme', groupe: same.id, justification: g.justification});
        continue;
      }
      const cs = ids.map((i) => this.reg.contributions[i]);
      let why = null;
      if (ids.length < 2) why = 'groupe de doublons de moins de deux affirmations';
      else if (cs.some((c) => !c)) why = 'doublon : identifiant inconnu';
      else if (cs.some((c) => c.statut === 'retiree')) why = 'doublon : affirmation retirée';
      else if (new Set(cs.map((c) => c.type)).size > 1) why = 'doublon refusé : types différents';
      else if (new Set(cs.map((c) => quantities(c.texte).join('|'))).size > 1) why = 'doublon refusé : chiffres, unités ou dates différents (nuances à préserver)';
      else if (ids.some((i) => grouped.has(i))) why = 'doublon : affirmation déjà groupée';
      if (why) { this.reject(why, ids.join(', ')); continue; }
      ids.forEach((i) => grouped.add(i));
      this.emit({type: 'doublon.declare', id: this.id('G'), ids, justification: g.justification});
    }
  }

  // Contrôle contradictoire des preuves réutilisées (DUEL-021) : seulement par un agent qui n'a ni cité la preuve ni
  // écrit l'affirmation, et seulement pour une preuve provisoire de la version courante.
  addControles(list = []) {
    for (const k of list) {
      const p = this.reg.preuves[k.preuve];
      const c = p && this.reg.contributions[p.contribution];
      let why = null;
      if (!p || p.role !== 'soutien' || !c) why = "contrôle d'une preuve inconnue";
      else if (p.agent === this.ctx.agent || c.agent === this.ctx.agent) why = 'contrôle de sa propre preuve ou de sa propre affirmation';
      else if (proofStatus(this.reg, c, p).etat !== 'provisoire') why = "contrôle d'une preuve qui n'est pas provisoire";
      if (why) { this.reject(why, k.preuve); continue; }
      this.emit({type: 'preuve.controlee', preuve: p.id, verdict: k.verdict, justification: k.justification});
    }
  }

  // Red Team (DUEL-010) : conclusions alternatives → hypothèses non porteuses (identifiées, non notées) ;
  // erreurs communes et angles morts → remarques R-xxx. Tout est tracé dans le registre.
  addRedteamFindings(out) {
    const ids = this.addContributions((out.conclusions_alternatives ?? []).map((texte, i) => ({ref: `rt${i + 1}`, type: 'hypothese', texte, porteuse: false,
      confiance: 0, depend_de: [], sources: [], evaluation: {faisabilite: null, interet: null, pertinence: null, probabilite: null, horizon: null,
        conditions_validation: 'conclusion alternative proposée par la Red Team : à examiner par la synthèse'}})));
    const rem = [];
    for (const [nature, list] of [['erreur_commune', out.erreurs_communes], ['angle_mort', out.angles_morts]]) {
      for (const texte of list ?? []) {
        const id = this.id('R');
        this.emit({type: 'remarque.ajoutee', id, nature, texte});
        rem.push(id);
      }
    }
    return {alternatives: ids, remarques: rem};
  }

  // Réponses de l'auteur aux objections qui visent ses contributions.
  addResponses(list = []) {
    const seen = new Set();
    for (const r of list) {
      const o = this.reg.objections[r.objection];
      if (!o) { this.reject('réponse à une objection inconnue', r.objection); continue; }
      const target = this.reg.contributions[o.cible];
      if (target?.agent !== this.ctx.agent) { this.reject('réponse à une objection qui ne vise pas ses contributions', r.objection); continue; }
      if (o.statut !== 'ouverte' || seen.has(o.id)) { this.reject('objection déjà traitée', r.objection); continue; }
      seen.add(o.id);
      this.emit({type: 'objection.repondue', objection: o.id, decision: r.decision, action: r.action, justification: r.justification});
      if (r.action === 'retirer') this.emit({type: 'contribution.retiree', id: o.cible, objection: o.id});
      else if (r.action === 'corriger' && r.nouveau_texte?.trim()) {
        this.emit({type: 'contribution.revisee', id: o.cible, texte: r.nouveau_texte.trim(), objection: o.id});
        this.versions.set(o.cible, this.version(o.cible) + 1); // les sources jointes soutiennent la NOUVELLE version
      }
      // Dépendances erronées : corrigées seulement si l'auteur accepte l'objection « dependance ».
      if (o.categorie === 'dependance' && ['accepte', 'partiel'].includes(r.decision) && o.dependances_proposees?.length && r.action !== 'retirer') {
        this.emit({type: 'contribution.dependances_modifiees', id: o.cible, depend_de: o.dependances_proposees, objection: o.id});
      }
      for (const s of r.sources ?? []) this.addSource(s, {contribution: o.cible, role: 'soutien'});
    }
  }
}

export const isFactual = (c) => FACTUAL.includes(c.type);

const normExcerpt = (t) => String(t ?? '').toLowerCase().replace(/s+/g, ' ').trim();

// État d'une preuve « pour » vis-à-vis de la version COURANTE de l'affirmation (DUEL-005, DUEL-021) :
// - inactive : preuve d'une version antérieure (historique) ;
// - incompatible : contrôle mécanique : la citation contient des chiffres de l'ancienne version et aucun du nouveau texte ;
// - non_pertinente : jugée non pertinente pour le nouveau texte par un contrôle contradictoire ;
// - provisoire : même citation de la même source qu'une version antérieure, re-citée après correction, sans contrôle de
//   pertinence par un autre agent (une citation retrouvée ne suffit pas à la réactiver) ;
// - active : compte normalement (après la vérification mécanique de la citation).
export function proofStatus(reg, c, p) {
  const cur = c.versions.length;
  if (p.version !== cur) return {etat: 'inactive', motif: `preuve de la version ${p.version}`};
  if (cur > 1) {
    const qp = quantities(p.extrait);
    const qt = quantities(c.texte);
    const old = c.versions.slice(0, -1).flatMap((v) => quantities(v.texte));
    const removed = old.filter((q) => !qt.includes(q)); // valeurs retirées par la correction (ex. 6 litres)
    const added = qt.filter((q) => !old.includes(q)); // valeurs introduites par la correction (ex. 8 litres)
    if (removed.some((q) => qp.includes(q)) && !added.some((q) => qp.includes(q))) {
      return {etat: 'incompatible', motif: `la citation porte les valeurs de l'ancienne version (${[...new Set(removed.filter((q) => qp.includes(q)))].join(', ')}), pas celles du texte actuel`};
    }
    if (p.controle?.verdict === 'non_pertinente') return {etat: 'non_pertinente', motif: `jugée non pertinente pour la version ${cur} par ${p.controle.agent}`};
    const reused = c.preuves.some((q) => reg.preuves[q].version < cur && reg.preuves[q].source === p.source && normExcerpt(reg.preuves[q].extrait) === normExcerpt(p.extrait));
    if (reused && p.controle?.verdict !== 'pertinente') return {etat: 'provisoire', motif: "citation d'une version antérieure re-citée après correction : pertinence pour le nouveau texte non contrôlée"};
  }
  return {etat: 'active', motif: null};
}

// Vue compacte d'une contribution pour les prompts (version courante, preuves, vérifications).
// compact (V3, étape 4) : une preuve n'est qu'un renvoi vers le dossier de preuves (S-xxx), sans URL ni citation.
// agentLabel : (agent) => étiquette neutre (anonymisation, V3) ; par défaut le nom réel de l'agent.
export function viewContribution(reg, c, {scores, withObjections = true, ostates, compact = false, agentLabel = (a) => a} = {}) {
  const lines = [`[${c.id}] (${c.type}${c.porteuse ? ', PORTEUSE' : ''}, par ${agentLabel(c.agent)}${c.statut === 'retiree' ? ', RETIRÉE' : ''}`
    + `${c.versions.length > 1 ? `, version ${c.versions.length}` : ''}${scores?.[c.id]?.score != null ? `, solidité ${scores[c.id].score}/100` : ''}) ${c.texte}`];
  if (c.depend_de.length) lines.push(`   dépend de : ${c.depend_de.join(', ')}`);
  const cur = c.versions.length;
  for (const pid of c.preuves) {
    const p = reg.preuves[pid];
    const s = reg.sources[p.source];
    const old = p.version !== cur;
    const ps = old ? null : proofStatus(reg, c, p);
    if (compact) {
      lines.push(`   preuve ${p.id}${old ? ` (version ${p.version}, INACTIVE pour la version ${cur})` : ps.etat !== 'active' ? ` (${ps.etat.toUpperCase()} : ${ps.motif})` : ''} ← ${s.id} (voir le dossier de preuves)`);
      continue;
    }
    lines.push(`   preuve ${p.id}${old ? ` (version ${p.version}, INACTIVE pour la version ${cur} : à re-citer si elle reste pertinente)` : ps.etat !== 'active' ? ` (${ps.etat.toUpperCase()} : ${ps.motif})` : ''} ← ${s.id} ${s.url} [${s.type_source}] — extrait : « ${p.extrait} » — vérification du code : `
      + `${s.verification?.statut ?? 'non faite'}${s.verification?.obstacle ? ` (obstacle technique : ${s.verification.obstacle})` : ''} / extrait ${p.verification?.extrait ?? 'non vérifié'}`);
  }
  if (withObjections) {
    for (const oid of c.objections) {
      const o = reg.objections[oid];
      const st = ostates?.[o.id];
      lines.push(`   objection ${o.id} (${o.force}, ${o.categorie}, par ${agentLabel(o.agent)}, ${o.statut}${(o.version ?? 1) !== cur ? `, visait la version ${o.version ?? 1}` : ''}`
        + `${st ? `, état calculé : ${st.etat}` : ''}) : ${o.argument}${o.reponse ? ` — réponse (${o.reponse.decision}) : ${o.reponse.justification}` : ''}`);
      // Contre-preuves de l'objection (DUEL-009) : URL, citation et résultat de la vérification du code.
      for (const pid of o.preuves) {
        const p = reg.preuves[pid];
        const s = reg.sources[p.source];
        if (compact) { lines.push(`      contre-preuve ${p.id} ← ${s.id} (voir le dossier de preuves)`); continue; }
        lines.push(`      contre-preuve ${p.id} ← ${s.id} ${s.url} [${s.type_source}] — extrait : « ${p.extrait} » — vérification du code : `
          + `${s.verification?.statut ?? 'non faite'}${s.verification?.obstacle ? ` (obstacle technique : ${s.verification.obstacle})` : ''} / extrait ${p.verification?.extrait ?? 'non vérifié'}`);
      }
    }
  }
  return lines.join('\n');
}

// order : (liste de contributions) => liste réordonnée (ordre de présentation aléatoire, V3) ; par défaut l'ordre du registre.
export function viewRegistry(reg, {filter = () => true, scores, withObjections = true, ostates, compact = false, agentLabel, order = (l) => l} = {}) {
  return order(Object.values(reg.contributions).filter(filter)).map((c) => viewContribution(reg, c, {scores, withObjections, ostates, compact, agentLabel})).join('\n\n');
}

// Remarques de la Red Team (R-xxx) pour les prompts de synthèse et d'audit.
export function viewRemarques(reg) {
  const list = Object.values(reg.remarques ?? {});
  return list.length ? list.map((r) => `[${r.id}] (${r.nature === 'erreur_commune' ? 'erreur commune possible' : 'angle mort'}, par ${r.agent}) ${r.texte}`).join('\n') : '(aucune)';
}
