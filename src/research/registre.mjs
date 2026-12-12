// Deep Research V1 — registre des preuves : vue calculée, pure et déterministe, du journal (voir contrats.mjs).
// Tout ce qui vient des agents est une donnée non fiable : tronquée, jamais interprétée, URL http(s) seulement.
// Les statuts sont attribués ici par le code, jamais par l'accord entre IA.
import {SOURCE_TYPES} from '../schemas.mjs';
import {normText} from '../sources.mjs';
import {domainOf} from '../registry.mjs';
import {RELATIONS, STATUTS, TYPES_AFFIRMATION, TYPES_ENTITE, VERDICTS_REVUE} from './contrats.mjs';

const pad = (n) => String(n).padStart(3, '0');
const txt = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n) : '');
const txtN = (v, n) => txt(v, n) || null;
const liste = (v, n = 100) => (Array.isArray(v) ? v.slice(0, n) : []);
const ajoute = (a, v) => { if (v != null && v !== '' && !a.includes(v)) a.push(v); };

// ---------------------------------------------------------------------------------------------------
// URL canonique : une seule source par page.
const TRACKING = /^(utm_.*|fbclid|gclid|dclid|msclkid|yclid|twclid|mc_cid|mc_eid|_ga|_gl|igshid|ref|ref_src|amp|outputtype)$/i;
export function urlCanonique(u) {
  if (typeof u !== 'string' || u.length > 2000) return null;
  let x;
  try { x = new URL(u.trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(x.protocol) || x.username || x.password) return null;
  let host = x.hostname.toLowerCase().replace(/\.+$/, '');
  for (let m; (m = /^(?:www|m|amp)\.(.+\..+)$/.exec(host));) host = m[1];
  if (!host) return null;
  const port = ['', '80', '443'].includes(x.port) ? '' : `:${x.port}`;
  const path = x.pathname.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '');
  for (const k of [...x.searchParams.keys()]) if (TRACKING.test(k)) x.searchParams.delete(k);
  x.searchParams.sort();
  const q = x.searchParams.toString();
  return `https://${host}${port}${path}${q ? `?${q}` : ''}`;
}

// ---------------------------------------------------------------------------------------------------
// Rapprochements de textes.
const NEGATIONS = new Set(['ne', 'n', 'pas', 'non', 'not', 'no', 'aucun', 'aucune', 'jamais', 'never', 'sans']);
function profil(texte) {
  const mots = normText(texte).split(' ').filter(Boolean);
  const tri = (a) => [...new Set(a)].sort();
  return {
    suite: mots.join(' '), nombres: tri(mots.filter((m) => /\d/.test(m))),
    negations: tri(mots.filter((m) => NEGATIONS.has(m))), noyau: tri(mots.filter((m) => !/\d/.test(m) && !NEGATIONS.has(m))).join(' '),
  };
}
const memes = (a, b) => a.join('|') === b.join('|');
// Fusion automatique seulement à texte normalisé IDENTIQUE : un mot changé (« augmenté » / « diminué »), ou le même ensemble de mots
// dans un autre ordre (qui rachète qui), change le sens. Les reformulations sont au plus signalées comme équivalentes par le relecteur.
const doublon = (p, q) => p.suite === q.suite;
// Contradiction repérée par le code, volontairement étroite : mêmes mots, et soit une négation d'écart,
// soit un seul chiffre différent (une année différente ne compte que pour deux affirmations de type « date »).
function contradictionCode(p, q, tp, tq) {
  if (!p.noyau || p.noyau !== q.noyau || p.noyau.split(' ').length < 3) return null;
  if (!memes(p.negations, q.negations)) return memes(p.nombres, q.nombres) ? 'affirmations identiques à une négation près' : null;
  const a = p.nombres.filter((n) => !q.nombres.includes(n));
  const b = q.nombres.filter((n) => !p.nombres.includes(n));
  if (a.length !== 1 || b.length !== 1) return null;
  const annee = (n) => /^(1[5-9]|20)\d\d$/.test(n);
  if ((annee(a[0]) || annee(b[0])) && !(tp === 'date' && tq === 'date')) return null;
  return `valeurs différentes pour le même énoncé : ${a[0]} / ${b[0]}`;
}

// Ressemblance de deux esquisses (les k plus petites empreintes de fragments).
function ressemblance(a, b) {
  const sa = new Set(a);
  const sb = new Set(b);
  const union = [...new Set([...a, ...b])].sort().slice(0, 64);
  return union.length ? union.filter((h) => sa.has(h) && sb.has(h)).length / union.length : 0;
}

const MOTS_VIDES = new Set(['dans', 'avec', 'pour', 'chez', 'entre', 'the', 'from', 'with', 'and', 'dont', 'cette', 'leur', 'depuis', 'sous', 'vers', 'des', 'les', 'une']);
const significatifs = (q) => new Set(normText(q).split(' ').filter((m) => m.length >= 3 && !MOTS_VIDES.has(m)));
const partage = (a, b) => [...significatifs(a)].some((m) => significatifs(b).has(m));

const ORIGINE_VIDE = new Set(['inconnu', 'inconnue', 'aucune', 'aucun', 'non precise', 'non precisee', 'unknown', 'none', 'null', 'n a']);
const LABELS_VAGUES = new Set(['news', 'info', 'blog', 'wiki', 'site', 'media', 'press', 'presse', 'data', 'docs', 'online']);
const contient = (phrase, bout) => ` ${phrase} `.includes(` ${bout} `);
const normOrigine = (o) => { const n = normText(o); return n.length >= 3 && !ORIGINE_VIDE.has(n) ? n : null; };

// ---------------------------------------------------------------------------------------------------
const FORTES = ['scientifique', 'institutionnel', 'primaire'];
const OK = (p) => p.extrait_statut === 'trouve' || p.extrait_statut === 'approx';
const ILLISIBLE = ['inaccessible', 'obstacle', 'non_verifiable'];
const HORS_ACCES = ['inaccessible', 'refusee', 'bloquee', 'non_textuelle'];

export function construireRegistre(events) {
  const reg = {
    sources: {}, preuves: {}, affirmations: {}, entites: {}, relations: [], contradictions: [], signalements: [],
    pistes: [], limites: [], inaccessibles: [], groupes: [], stats: {},
  };
  const missions = new Map();
  const parUrl = new Map();
  const profils = new Map(); // id d'affirmation -> profil du texte
  const parent = new Map(); // union-find des sources
  const motifs = new Map();
  const preuvesVues = new Map();
  const extraits = new Map(); // extrait long identique -> source
  const nEnt = new Map(); // nom normalisé -> [ids]
  let mentions = 0;

  const racine = (id) => { while (parent.get(id) !== id) id = parent.get(id); return id; };
  const unir = (a, b, motif) => {
    let x = racine(a);
    let y = racine(b);
    if (x === y) return;
    if (Number(x.slice(2)) > Number(y.slice(2))) [x, y] = [y, x];
    parent.set(y, x);
    const m = motifs.get(x);
    for (const v of motifs.get(y)) m.add(v);
    m.add(motif);
  };
  const canon = (id) => { let a = reg.affirmations[id]; while (a?.fusionnee_dans) a = reg.affirmations[a.fusionnee_dans]; return a; };
  const affirmationDe = (id) => (typeof id === 'string' && Object.hasOwn(reg.affirmations, id) ? canon(id) : null);

  // « origine » de a qui désigne la source b (URL, domaine ou titre).
  function designe(a, b) {
    const o = normOrigine(a.origine_declaree);
    if (!o) return false;
    if (urlCanonique(a.origine_declaree) === b.url) return true;
    const domaine = domainOf(b.url);
    if (domaine) {
      const label = domaine.split('.')[0];
      if (contient(o, normText(domaine))) return true;
      if (label.length >= 4 && !LABELS_VAGUES.has(label) && contient(o, label)) return true;
    }
    const titre = normText(b.titre);
    return titre.length >= 15 && (contient(o, titre) || (o.length >= 15 && contient(titre, o)));
  }
  function grouper(s) {
    const o = normOrigine(s.origine_declaree);
    for (const t of Object.values(reg.sources)) {
      if (t === s) continue;
      if (domainOf(s.url) === domainOf(t.url)) unir(s.id, t.id, 'même domaine');
      if (o && o === normOrigine(t.origine_declaree)) unir(s.id, t.id, 'même origine déclarée');
      if (designe(s, t) || designe(t, s)) unir(s.id, t.id, 'origine déclarée désignant une autre source');
      if (s.empreinte && s.empreinte === t.empreinte) unir(s.id, t.id, 'contenu identique');
      else if (s.esquisse && t.esquisse && ressemblance(s.esquisse, t.esquisse) >= 0.8) unir(s.id, t.id, 'contenu quasi identique (miroir)');
    }
  }

  function source(d, ctx) {
    const url = urlCanonique(d?.url);
    if (!url) return null;
    mentions++;
    let s = parUrl.get(url);
    const neuve = !s;
    if (neuve) {
      const id = `S-${pad(parUrl.size + 1)}`;
      s = reg.sources[id] = {id, url, urls: [], titre: '', auteur: null, date_publication: null, type_source: 'inconnu', origine_declaree: null,
        statut_acces: 'non_verifiee', http: null, consulte_le: null, empreinte: null, esquisse: null, groupe: null, agents: [], fournisseurs: [], missions: []};
      parUrl.set(url, s);
      parent.set(id, id);
      motifs.set(id, new Set());
    }
    ajoute(s.urls, d.url.trim());
    s.titre ||= txt(d.titre, 300);
    s.auteur ??= txtN(d.auteur, 150);
    s.date_publication ??= txtN(d.date_publication, 40);
    const origine = txtN(d.origine, 300);
    const nouvelleOrigine = !s.origine_declaree && origine;
    s.origine_declaree ??= origine;
    // Déclarations divergentes : le type le moins autoritaire l'emporte.
    if (SOURCE_TYPES.includes(d.type_source) && d.type_source !== 'inconnu'
      && (s.type_source === 'inconnu' || SOURCE_TYPES.indexOf(d.type_source) > SOURCE_TYPES.indexOf(s.type_source))) s.type_source = d.type_source;
    ajoute(s.agents, ctx.agent);
    ajoute(s.fournisseurs, ctx.fournisseur);
    ajoute(s.missions, ctx.mission);
    if (neuve || nouvelleOrigine) grouper(s);
    return s;
  }

  function preuve(aff, d, sens, ctx) {
    const s = source(d, ctx);
    if (!s) return;
    const extrait = txt(d.extrait, 1000);
    const n = normText(extrait);
    const cle = `${aff.id} ${s.id} ${sens} ${n}`;
    if (preuvesVues.has(cle)) { ajoute(reg.preuves[preuvesVues.get(cle)].fournisseurs, ctx.fournisseur); return; }
    const id = `P-${pad(preuvesVues.size + 1)}`;
    preuvesVues.set(cle, id);
    reg.preuves[id] = {id, source: s.id, affirmation: aff.id, sens, extrait, extrait_statut: null, couverture: null, note: null,
      mission: ctx.mission, agent: ctx.agent, fournisseur: ctx.fournisseur, fournisseurs: ctx.fournisseur ? [ctx.fournisseur] : []};
    aff.preuves.push(id);
    if (sens === 'appui' && n.length >= 25) { // même phrase sur deux sites (dépêche, communiqué recopié) : une seule origine
      const autre = extraits.get(n);
      if (autre) unir(autre, s.id, 'extrait identique'); else extraits.set(n, s.id);
    }
  }

  function entite(nom, type, qualificatif) {
    const cle = normText(nom);
    if (!cle) return null;
    const homonymes = (nEnt.get(cle) ?? []).map((id) => reg.entites[id]);
    const trouvee = homonymes.find((e) => e.type === type && (type === 'personne'
      ? partage(e.qualificatif, qualificatif)
      : !e.qualificatif || !qualificatif || partage(e.qualificatif, qualificatif)));
    if (trouvee) { trouvee.qualificatif ??= qualificatif; return trouvee; }
    const id = `E-${pad(Object.keys(reg.entites).length + 1)}`;
    const e = reg.entites[id] = {id, nom, type, qualificatif, homonymes: homonymes.map((h) => h.id), affirmations: []};
    for (const h of homonymes) h.homonymes.push(id);
    nEnt.set(cle, [...(nEnt.get(cle) ?? []), id]);
    return e;
  }

  const contradictionOuverte = (a, b) => reg.contradictions.find((x) => !x.resolue && ((canon(x.a).id === a && canon(x.b).id === b) || (canon(x.a).id === b && canon(x.b).id === a)));
  function contredire(a, b, description, origine) {
    if (a === b || contradictionOuverte(a, b)) return;
    reg.contradictions.push({id: `X-${pad(reg.contradictions.length + 1)}`, a, b, description, source: origine, resolue: false});
  }

  // La fusion garde l'identifiant fusionné (marqué fusionnee_dans) ; preuves, auteurs et avis passent à la cible.
  function fusionner(de, vers) {
    de.fusionnee_dans = vers.id;
    for (const p of de.preuves) { reg.preuves[p].affirmation = vers.id; ajoute(vers.preuves, p); }
    de.preuves = [];
    vers.auteurs.push(...de.auteurs);
    vers.revues.push(...de.revues);
    for (const q of de.sous_questions) ajoute(vers.sous_questions, q);
    for (const e of de.entites) ajoute(vers.entites, e);
    for (const l of de.limites) ajoute(vers.limites, l);
    vers.date ??= de.date;
  }

  function mission(e) {
    const r = e.resultat ?? {};
    const ctx = {mission: txtN(e.mission, 40), agent: txtN(e.agent, 60), fournisseur: txtN(e.fournisseur, 60)};
    const locales = new Map();
    for (const x of liste(r.entites, 200)) {
      const nom = txt(x?.nom, 150);
      const ent = entite(nom, TYPES_ENTITE.includes(x?.type) ? x.type : 'autre', txtN(x?.qualificatif, 200));
      if (ent && !locales.has(normText(nom))) locales.set(normText(nom), ent);
    }
    // Nom cité sans déclaration : jamais rattaché à une personne existante sur la seule ressemblance du nom.
    const resoudre = (nom) => {
      const n = txt(nom, 150);
      const cle = normText(n);
      if (!cle) return null;
      let ent = locales.get(cle);
      if (!ent) {
        const connues = (nEnt.get(cle) ?? []).map((id) => reg.entites[id]);
        ent = connues.length === 1 && connues[0].type !== 'personne' ? connues[0] : entite(n, 'autre', null);
        locales.set(cle, ent);
      }
      return ent;
    };
    const idx = [];
    for (const c of liste(r.affirmations)) {
      const texte = txt(c?.texte, 600);
      if (!texte) { idx.push(null); continue; }
      const p = profil(texte);
      const cible = Object.values(reg.affirmations).find((a) => !a.fusionnee_dans && doublon(p, profils.get(a.id)));
      const id = `A-${pad(profils.size + 1)}`;
      const type = TYPES_AFFIRMATION.includes(c.type) ? c.type : 'hypothese';
      const auteur = {agent: ctx.agent, fournisseur: ctx.fournisseur, mission: ctx.mission, vague: missions.get(ctx.mission)?.vague ?? null};
      const a = reg.affirmations[id] = {id, texte, type, date: txtN(c.date, 40), sous_questions: [], entites: [], preuves: [], auteurs: [auteur],
        statut: 'hypothese', origines_independantes: 0, revues: [], contradictions: [], limites: [], historique: [], equivalents: [], fusionnee_dans: null};
      profils.set(id, p);
      ajoute(a.sous_questions, txtN(c.sous_question, 40));
      for (const nom of liste(c.entites, 30)) ajoute(a.entites, resoudre(nom)?.id);
      const but = cible ?? a;
      if (cible) fusionner(a, cible);
      else {
        for (const autre of Object.values(reg.affirmations)) {
          if (autre === a || autre.fusionnee_dans) continue;
          const d = contradictionCode(profils.get(autre.id), p, autre.type, type);
          if (d) contredire(autre.id, id, d, 'code');
        }
      }
      for (const s of liste(c.sources, 20)) preuve(but, s, 'appui', ctx);
      idx.push(but.id);
    }
    for (const x of liste(r.relations, 200)) {
      if (!RELATIONS.includes(x?.relation)) continue;
      const de = resoudre(x.de);
      const vers = resoudre(x.vers);
      if (!de || !vers) continue;
      const affirmation = Number.isInteger(x.affirmation) ? idx[x.affirmation] ?? null : null;
      if (reg.relations.some((y) => y.de === de.id && y.vers === vers.id && y.relation === x.relation && y.affirmation === affirmation)) continue;
      reg.relations.push({id: `R-${pad(reg.relations.length + 1)}`, de: de.id, relation: x.relation, vers: vers.id, affirmation, statut: 'hypothese',
        provenance: {mission: ctx.mission, agent: ctx.agent}});
    }
    for (const t of liste(r.contradictions)) if (txt(t, 600)) reg.signalements.push({texte: txt(t, 600), mission: ctx.mission, agent: ctx.agent});
    for (const t of liste(r.limites)) if (txt(t, 500)) reg.limites.push({texte: txt(t, 500), mission: ctx.mission});
    for (const x of liste(r.pistes)) if (txt(x?.question, 500)) reg.pistes.push({question: txt(x.question, 500), justification: txt(x.justification, 500), mission: ctx.mission});
    for (const x of liste(r.sources_inaccessibles)) {
      if (urlCanonique(x?.url)) reg.inaccessibles.push({url: x.url.trim(), raison: txt(x.raison, 300), mission: ctx.mission});
    }
  }

  function revue(e) {
    const ctx = {mission: null, agent: txtN(e.agent, 60), fournisseur: txtN(e.fournisseur, 60)};
    for (const x of liste(e.examens, 500)) {
      const a = affirmationDe(x?.affirmation);
      if (!a || !VERDICTS_REVUE.includes(x.verdict)) continue;
      // Un avis ne vaut que pour les preuves qu'il désigne et que cette affirmation portait alors.
      a.revues.push({agent: ctx.agent, fournisseur: ctx.fournisseur, verdict: x.verdict, commentaire: txt(x.commentaire, 600),
        preuves: liste(x.preuves, 20).filter((id) => a.preuves.includes(id))});
      for (const s of liste(x.contre_sources, 20)) preuve(a, s, 'contre', ctx);
    }
    for (const x of liste(e.contradictions, 200)) {
      const a = affirmationDe(x?.a);
      const b = affirmationDe(x?.b);
      if (a && b) contredire(a.id, b.id, txt(x.description, 600), 'revue');
    }
    // Doublons proposés : un simple lien. Ni preuve ni avis ne change d'affirmation sur la parole d'une IA.
    for (const x of liste(e.doublons, 200)) {
      const groupe = [...new Set(liste(x?.ids, 30).map(affirmationDe).filter(Boolean))].sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2)));
      for (const a of groupe) for (const b of groupe) if (a !== b) ajoute(a.equivalents, b.id);
    }
  }

  const originesDe = (a) => new Set(a.preuves.map((p) => reg.preuves[p]).filter((p) => p.sens === 'appui' && OK(p)).map((p) => racine(p.source))).size;
  const etayee = (a) => a.preuves.some((p) => reg.preuves[p].sens === 'appui' && OK(reg.preuves[p]));

  function statut(a, enConflit) {
    const preuves = a.preuves.map((p) => reg.preuves[p]);
    const appui = preuves.filter((p) => p.sens === 'appui');
    const verifiees = appui.filter(OK);
    // Preuves retrouvées ET désignées par un relecteur d'un fournisseur qui ne les a pas apportées.
    const appuyees = verifiees.filter((p) => a.revues.some((r) => r.verdict === 'soutient' && r.preuves.includes(p.id) && !p.fournisseurs.includes(r.fournisseur)));
    const negatif = a.revues.some((r) => r.verdict === 'ne_soutient_pas');
    if (a.revues.some((r) => r.verdict === 'refute')) {
      return preuves.some((p) => p.sens === 'contre' && OK(p)) && !a.revues.some((r) => r.verdict === 'soutient') ? 'refute' : 'contradictoire';
    }
    if (enConflit.has(a.id)) return 'contradictoire';
    if (appui.length && appui.every((p) => ILLISIBLE.includes(p.extrait_statut) || HORS_ACCES.includes(reg.sources[p.source].statut_acces))) return 'source_inaccessible';
    if (a.type === 'hypothese' || !verifiees.length) return 'hypothese';
    if (appuyees.length && !negatif) {
      const primaire = appuyees.some((p) => p.extrait_statut === 'trouve' && reg.sources[p.source].statut_acces === 'accessible' && FORTES.includes(reg.sources[p.source].type_source));
      if (primaire && a.type !== 'temoignage') return 'verifie';
      if (new Set(appuyees.map((p) => racine(p.source))).size >= 2) return 'corrobore';
    }
    return a.type === 'temoignage' ? 'temoignage' : 'partiel';
  }

  function evaluer(type) {
    const enConflit = new Set();
    for (const x of reg.contradictions) {
      const a = canon(x.a);
      const b = canon(x.b);
      if (!x.resolue && a !== b && etayee(a) && etayee(b)) { enConflit.add(a.id); enConflit.add(b.id); }
    }
    for (const a of Object.values(reg.affirmations)) {
      if (a.fusionnee_dans) continue;
      const s = statut(a, enConflit);
      if (a.historique.at(-1)?.statut !== s) a.historique.push({evenement: type, statut: s});
      a.statut = s;
    }
  }

  for (const e of events ?? []) {
    switch (e?.type) {
      case 'recherche.mission':
        if (e.mission?.id) missions.set(txt(e.mission.id, 40), e.mission);
        continue;
      case 'recherche.mission.resultat': mission(e); break;
      case 'recherche.revue': revue(e); break;
      case 'recherche.source.verification': {
        const s = parUrl.get(e.url);
        if (!s) continue;
        Object.assign(s, {statut_acces: e.statut, http: e.http ?? null, consulte_le: e.consulte_le ?? null, empreinte: e.empreinte ?? null,
          esquisse: Array.isArray(e.esquisse) && e.esquisse.length ? e.esquisse.slice(0, 64) : null});
        grouper(s);
        break;
      }
      case 'recherche.preuve.verification': {
        if (!Object.hasOwn(reg.preuves, e.preuve)) continue;
        Object.assign(reg.preuves[e.preuve], {extrait_statut: e.extrait, couverture: e.couverture ?? null, note: txtN(e.note, 300)});
        break;
      }
      default: continue;
    }
    evaluer(e.type);
  }

  // Vues finales : renvois vers les affirmations conservées, groupes, limites, statistiques.
  const actives = Object.values(reg.affirmations).filter((a) => !a.fusionnee_dans);
  for (const x of reg.contradictions) {
    x.a = canon(x.a).id;
    x.b = canon(x.b).id;
    if (x.a === x.b) x.resolue = true;
    else for (const id of [x.a, x.b]) ajoute(reg.affirmations[id].contradictions, x.id);
  }
  for (const r of reg.relations) {
    if (!r.affirmation) continue;
    r.affirmation = canon(r.affirmation).id;
    r.statut = reg.affirmations[r.affirmation].statut;
  }
  for (const a of actives) {
    a.origines_independantes = originesDe(a);
    for (const e of a.entites) ajoute(reg.entites[e].affirmations, a.id);
    for (const p of a.preuves.map((id) => reg.preuves[id])) {
      if (p.extrait_statut === 'absent') ajoute(a.limites, `Citation introuvable sur la page (${p.source}, ${p.id}).`);
    }
  }
  const groupes = new Map();
  for (const s of Object.values(reg.sources)) {
    const r = racine(s.id);
    s.groupe = `G-${r.slice(2)}`;
    if (!groupes.has(r)) groupes.set(r, {id: s.groupe, sources: [], motif: [...motifs.get(r)].join(', ') || 'source seule'});
    groupes.get(r).sources.push(s.id);
  }
  reg.groupes = [...groupes.values()].sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2)));
  const sources = Object.values(reg.sources);
  const preuves = Object.values(reg.preuves);
  reg.stats = {
    sources: sources.length,
    sources_accessibles: sources.filter((s) => s.statut_acces === 'accessible').length,
    extraits_trouves: preuves.filter(OK).length,
    affirmations: actives.length,
    par_statut: Object.fromEntries(STATUTS.map((s) => [s, actives.filter((a) => a.statut === s).length])),
    affirmations_fusionnees: profils.size - actives.length,
    urls_en_double: mentions - sources.length, // citations d'une page déjà connue
    origines_independantes: new Set(actives.flatMap((a) => a.preuves.map((p) => reg.preuves[p])).filter((p) => p.sens === 'appui' && OK(p)).map((p) => racine(p.source))).size,
  };
  return reg;
}

export function couverture(reg, plan) {
  const actives = Object.values(reg.affirmations).filter((a) => !a.fusionnee_dans);
  return (plan?.sous_questions ?? []).map((q) => {
    const liees = actives.filter((a) => a.sous_questions.includes(q.id));
    const niveau = liees.some((a) => ['verifie', 'corrobore'].includes(a.statut)) ? 'couverte'
      : liees.some((a) => !['hypothese', 'source_inaccessible'].includes(a.statut)) ? 'partielle' : 'absente';
    return {sous_question: q.id, texte: q.texte, niveau, affirmations: liees.map((a) => a.id)};
  });
}

// À revoir en premier : contradictions ouvertes, origine unique, chiffres et dates, extraits approximatifs, sources faibles.
export function aRevoir(reg, max) {
  const score = (a) => {
    const ok = a.preuves.map((p) => reg.preuves[p]).filter((p) => p.sens === 'appui' && OK(p));
    return (a.contradictions.length ? 4 : 0) + (a.origines_independantes < 2 ? 3 : 0) + (['chiffre', 'date'].includes(a.type) ? 2 : 0)
      + (ok.every((p) => p.extrait_statut === 'approx') ? 2 : 0) + (ok.some((p) => FORTES.includes(reg.sources[p.source].type_source)) ? 0 : 1)
      + (a.sous_questions.length ? 1 : 0) + Math.min(2, a.auteurs.length - 1);
  };
  return Object.values(reg.affirmations)
    .filter((a) => !a.fusionnee_dans && !a.revues.length && a.preuves.some((p) => reg.preuves[p].sens === 'appui' && OK(reg.preuves[p])))
    .map((a) => [score(a), a])
    .sort((x, y) => y[0] - x[0] || Number(x[1].id.slice(2)) - Number(y[1].id.slice(2)))
    .slice(0, Math.max(0, max))
    .map(([, a]) => a);
}
