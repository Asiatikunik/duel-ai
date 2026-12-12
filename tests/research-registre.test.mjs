// Deep Research V1 — registre des preuves et vérification (aucun réseau : fetchImpl injecté).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {aRevoir, construireRegistre, couverture, urlCanonique} from '../src/research/registre.mjs';
import {verifier} from '../src/research/verification.mjs';

const PHRASE = 'Le pont de Valmer a été inauguré en 1932 par le maire de la commune après quatre années de travaux';
const remplissage = (g) => Array.from({length: 80}, (_, i) => `${g}${i}`).join(' ');
const page = (corps, graine = 'x') => `<html><body><p>${corps}</p><p>${remplissage(graine)}</p></body></html>`;
const faux = (pages) => async (url) => (pages[url] === undefined ? new Response('absent', {status: 404, headers: {'content-type': 'text/html'}})
  : new Response(pages[url], {status: 200, headers: {'content-type': 'text/html; charset=utf-8'}}));

const src = (url, extrait = PHRASE, plus = {}) => ({url, titre: '', auteur: null, date_publication: null, extrait, type_source: 'presse', origine: null, ...plus});
const aff = (texte, sources = [], plus = {}) => ({texte, type: 'fait', sous_question: 'q1', date: null, entites: [], sources, ...plus});
const resultat = (plus) => ({resume: '', affirmations: [], entites: [], relations: [], contradictions: [], limites: [], sources_inaccessibles: [], pistes: [], ...plus});
const mission = (affirmations, plus = {}, fournisseur = 'alpha', id = 'M1') => ({type: 'recherche.mission.resultat', mission: id, agent: `${fournisseur}-1`, fournisseur,
  appel_id: 'c', resultat: resultat({affirmations, ...plus}), sources_adaptateur: null});
const revue = (examens, plus = {}, fournisseur = 'beta') => ({type: 'recherche.revue', agent: `${fournisseur}-r`, fournisseur, appel_id: 'r', vague: 1, examens, contradictions: [], doublons: [], ...plus});
const avis = (affirmation, verdict = 'soutient', contre_sources = []) => ({affirmation, verdict, commentaire: '', contre_sources,
  preuves: Array.from({length: 20}, (_, i) => `P-${String(i + 1).padStart(3, '0')}`)});

async function verifie(events, pages) {
  const {events: v} = await verifier(construireRegistre(events), {fetchImpl: faux(pages)});
  return [...events, ...v];
}

test('URL équivalentes', () => {
  const c = 'https://exemple.org/a?b=2';
  for (const u of ['http://www.Exemple.org/a/?b=2&utm_source=x#h', 'https://m.exemple.org:443/a/index.html?fbclid=1&b=2', 'https://amp.exemple.org/a?b=2']) assert.equal(urlCanonique(u), c);
  assert.equal(urlCanonique('ftp://exemple.org'), null);
  assert.equal(urlCanonique('javascript:alert(1)'), null);
  assert.equal(urlCanonique('pas une url'), null);
});

test('miroirs et reprises de dépêche : une seule origine, jamais « corroboré »', async () => {
  const pages = {'https://a.org/x': page(PHRASE, 'm'), 'https://b.net/y': page(PHRASE, 'm'), 'https://c.com/z': page(PHRASE, 'n'), 'https://d.fr/w': page(PHRASE, 'o')};
  const ev = await verifie([mission([aff(PHRASE, [src('https://a.org/x', PHRASE.slice(0, 60)), src('https://b.net/y', PHRASE.slice(0, 50)),
    src('https://c.com/z', PHRASE.slice(0, 40), {origine: 'AFP'}), src('https://d.fr/w', PHRASE.slice(0, 30), {origine: 'AFP'})])])], pages);
  ev.push(revue([avis('A-001')]));
  const reg = construireRegistre(ev);
  assert.equal(reg.affirmations['A-001'].origines_independantes, 2); // {a,b} miroirs, {c,d} même dépêche
  assert.equal(reg.groupes.length, 2);
  const un = construireRegistre([...await verifie([mission([aff(PHRASE, [src('https://a.org/x'), src('http://www.a.org/x?utm_medium=1'), src('https://b.net/y')])])], pages), revue([avis('A-001')])]);
  assert.equal(un.stats.sources, 2);
  assert.equal(un.stats.urls_en_double, 1);
  assert.equal(un.affirmations['A-001'].origines_independantes, 1);
  assert.equal(un.affirmations['A-001'].statut, 'partiel');
});

test('fusion des affirmations : les chiffres différents restent séparés', () => {
  const reg = construireRegistre([mission([aff('Le pont de Valmer mesure 120 mètres de long'), aff('Le pont de Valmer mesure 120 mètres de long.'),
    aff('Le pont de Valmer mesure 140 mètres de long')]), revue([], {doublons: [{ids: ['A-001', 'A-003'], justification: ''}]})]);
  assert.equal(reg.affirmations['A-002'].fusionnee_dans, 'A-001');
  assert.equal(reg.affirmations['A-003'].fusionnee_dans, null);
  assert.equal(reg.stats.affirmations, 2);
  assert.equal(reg.stats.affirmations_fusionnees, 1);
  assert.equal(reg.contradictions[0].source, 'code');
});

test('homonymes : deux personnes ne fusionnent pas sur le seul nom', () => {
  const ent = (qualificatif, type = 'personne', nom = 'Jean Martin') => ({nom, type, qualificatif});
  const reg = construireRegistre([mission([], {entites: [ent('ingénieur des ponts')]}),
    mission([], {entites: [ent('chanteur lyrique')]}), mission([], {entites: [ent('ingénieur à Lyon')]}), mission([], {entites: [ent(null)]}),
    mission([], {entites: [ent(null, 'lieu', 'Valmer')]}), mission([], {entites: [ent('commune', 'lieu', 'Valmer')]})]);
  const e = Object.values(reg.entites);
  assert.equal(e.length, 4); // trois Jean Martin, un Valmer
  assert.deepEqual(reg.entites['E-001'].homonymes, ['E-002', 'E-003']);
});

test('contradiction entre deux affirmations vérifiées', async () => {
  const autre = 'Le pont de Valmer a été inauguré en 1935 par le préfet';
  const pages = {'https://a.org/x': page(PHRASE), 'https://b.net/y': page(autre, 'z')};
  const ev = await verifie([mission([aff(PHRASE, [src('https://a.org/x')]), aff(autre, [src('https://b.net/y', autre)])])], pages);
  ev.push(revue([avis('A-001')], {contradictions: [{a: 'A-001', b: 'A-002', description: 'années différentes'}]}));
  const reg = construireRegistre(ev);
  assert.equal(reg.contradictions.length, 1);
  assert.equal(reg.affirmations['A-001'].statut, 'contradictoire');
  assert.equal(reg.affirmations['A-002'].statut, 'contradictoire');
  assert.deepEqual(reg.affirmations['A-002'].contradictions, ['X-001']);
});

test('réfutation : seulement avec une contre-preuve retrouvée', async () => {
  const contre = 'Les archives municipales datent la mise en service du pont de Valmer de 1948 seulement';
  const pages = {'https://a.org/x': page(PHRASE), 'https://b.net/y': page(contre, 'z')};
  const base = await verifie([mission([aff(PHRASE, [src('https://a.org/x')])])], pages);
  const sans = construireRegistre([...base, revue([avis('A-001', 'refute')])]);
  assert.equal(sans.affirmations['A-001'].statut, 'contradictoire');
  const avec = construireRegistre(await verifie([...base, revue([avis('A-001', 'refute', [src('https://b.net/y', contre)])])], pages));
  assert.equal(avec.preuves['P-002'].sens, 'contre');
  assert.equal(avec.affirmations['A-001'].statut, 'refute');
});

test('citation inventée : hypothèse et limite signalée', async () => {
  const ev = await verifie([mission([aff(PHRASE, [src('https://a.org/x', 'Une phrase que cette page ne contient absolument nulle part', {type_source: 'institutionnel'})])])],
    {'https://a.org/x': page(PHRASE)});
  const reg = construireRegistre([...ev, revue([avis('A-001')])]);
  assert.equal(reg.preuves['P-001'].extrait_statut, 'absent');
  assert.equal(reg.affirmations['A-001'].statut, 'hypothese');
  assert.match(reg.affirmations['A-001'].limites[0], /introuvable/);
  assert.equal(aRevoir(reg, 10).length, 0);
});

test('source inaccessible, adresse refusée, page à obstacle', async () => {
  const ev = await verifie([mission([aff('Première affirmation sur le sujet', [src('https://a.org/404'), src('http://127.0.0.1/secret')]),
    aff('Une tout autre chose à propos du reste', [src('https://b.net/vide')])])], {'https://b.net/vide': '<html>just a moment captcha</html>'});
  const reg = construireRegistre(ev);
  assert.equal(reg.sources['S-001'].statut_acces, 'inaccessible');
  assert.equal(reg.sources['S-002'].statut_acces, 'refusee');
  assert.equal(reg.preuves['P-003'].extrait_statut, 'obstacle');
  assert.equal(reg.affirmations['A-001'].statut, 'source_inaccessible');
  assert.equal(reg.affirmations['A-002'].statut, 'source_inaccessible');
});

test('plafonds : sans avis ou avis du même fournisseur, au plus « partiel » ; sinon « vérifié »', async () => {
  const ev = await verifie([mission([aff(PHRASE, [src('https://a.org/x', PHRASE, {type_source: 'institutionnel'})])])], {'https://a.org/x': page(PHRASE)});
  assert.equal(construireRegistre(ev).affirmations['A-001'].statut, 'partiel');
  assert.equal(aRevoir(construireRegistre(ev), 5)[0].id, 'A-001');
  assert.equal(construireRegistre([...ev, revue([avis('A-001')], {}, 'alpha')]).affirmations['A-001'].statut, 'partiel');
  const reg = construireRegistre([...ev, revue([avis('A-001')])]);
  assert.equal(reg.affirmations['A-001'].statut, 'verifie');
  assert.deepEqual(reg.affirmations['A-001'].historique.map((h) => h.statut), ['hypothese', 'partiel', 'verifie']);
  assert.deepEqual(couverture(reg, {sous_questions: [{id: 'q1', texte: 'Quand ?'}, {id: 'q2', texte: 'Qui ?'}]}).map((c) => c.niveau), ['couverte', 'absente']);
  const temoin = ev.map((e) => (e.type === 'recherche.mission.resultat' ? mission([aff(PHRASE, [src('https://a.org/x')], {type: 'temoignage'})]) : e));
  assert.equal(construireRegistre(temoin).affirmations['A-001'].statut, 'temoignage');
});

test('deux origines indépendantes et avis favorable : « corroboré » ; relecture sans nouvel événement de source', async () => {
  const pages = {'https://a.org/x': page(PHRASE, 'a'), 'https://b.net/y': page(PHRASE, 'b')};
  const base = await verifie([mission([aff(PHRASE, [src('https://a.org/x'), src('https://b.net/y', PHRASE.slice(0, 60))])])], pages);
  assert.equal(construireRegistre([...base, revue([avis('A-001')])]).affirmations['A-001'].statut, 'corrobore');
  const suite = [...base, mission([aff('Autre point sur la commune et ses travaux', [src('https://a.org/x', remplissage('a').slice(0, 60))])])];
  const {events, restantes} = await verifier(construireRegistre(suite), {fetchImpl: faux(pages)});
  assert.deepEqual(events.map((e) => e.type), ['recherche.preuve.verification']);
  assert.equal(restantes, 0);
  const borne = await verifier(construireRegistre([base[0]]), {max: 1, fetchImpl: faux(pages)});
  assert.equal(borne.restantes, 1);
});

test('identifiants stables, calcul déterministe, relations et événements étrangers', async () => {
  const pages = {'https://a.org/x': page(PHRASE)};
  const ev = await verifie([mission([aff(PHRASE, [src('https://a.org/x')], {entites: ['Valmer']})], {
    entites: [{nom: 'Valmer', type: 'lieu', qualificatif: null}], relations: [{de: 'Pont', relation: 'est_lie_a', vers: 'Valmer', affirmation: 0}]})], pages);
  const avant = construireRegistre(ev);
  const apres = construireRegistre([...ev, {type: 'recherche.vague', vague: 2}, mission([aff('Affirmation nouvelle et sans rapport', [src('https://e.org/n'), src('ftp://x')])], {
    entites: [{nom: 'Ailleurs', type: 'lieu', qualificatif: null}]}, 'beta', 'M2')]);
  assert.deepEqual(construireRegistre(ev), avant);
  for (const k of ['sources', 'preuves', 'affirmations', 'entites']) for (const id of Object.keys(avant[k])) assert.ok(apres[k][id], id);
  assert.equal(apres.sources['S-001'].url, avant.sources['S-001'].url);
  assert.equal(apres.stats.sources, 2);
  assert.equal(avant.relations[0].statut, avant.affirmations['A-001'].statut);
  assert.deepEqual(avant.entites['E-001'].affirmations, ['A-001']);
});

// Cas reproduits par la revue adverse : aucun ne doit donner « vérifié » ou « corroboré ».
{
  const mission = (id, fournisseur, affirmations) => ({type: 'recherche.mission.resultat', mission: id, agent: fournisseur, fournisseur, resultat: {affirmations}});
  const af = (texte, url, extrait, type_source = 'primaire') => ({texte, type: 'fait', sources: [{url, titre: 't', extrait, type_source}]});
  const lus = (reg, statuts = {}) => Object.values(reg.preuves).flatMap((p) => [{type: 'recherche.source.verification', url: reg.sources[p.source].url, statut: 'accessible'},
    {type: 'recherche.preuve.verification', preuve: p.id, extrait: statuts[p.id] ?? 'trouve'}]);
  const revue = (fournisseur, examens, doublons = []) => ({type: 'recherche.revue', agent: fournisseur, fournisseur, examens, contradictions: [], doublons});
  const jouer = (base, fin, statuts) => construireRegistre([...base, ...lus(construireRegistre(base), statuts), ...fin]);

  test('revue adverse : énoncés opposés jamais fusionnés par le code', () => {
    for (const [x, y] of [['Le chiffre d affaires de la société a fortement augmenté pendant l année', 'Le chiffre d affaires de la société a fortement diminué pendant l année'],
      ['Microsoft a racheté GitHub', 'GitHub a racheté Microsoft']]) {
      const reg = construireRegistre([mission('m1', 'A', [af(x, 'https://a.example.org/1', 'premier extrait'), af(y, 'https://b.example.net/2', 'second extrait')])]);
      assert.equal(reg.stats.affirmations, 2);
    }
  });

  test('revue adverse : un doublon proposé ne transporte ni preuve ni avis', () => {
    const base = [mission('m1', 'A', [{texte: 'Acme prépare une fraude massive', type: 'fait', sources: []}, af('Acme vend des vélos', 'https://a.example.org/1', 'Acme vend des vélos depuis longtemps')])];
    const reg = jouer(base, [revue('B', [{affirmation: 'A-002', verdict: 'soutient', preuves: ['P-001']}], [{ids: ['A-001', 'A-002']}])]);
    assert.equal(reg.affirmations['A-001'].statut, 'hypothese');
    assert.equal(reg.affirmations['A-002'].statut, 'verifie');
    assert.deepEqual(reg.affirmations['A-001'].equivalents, ['A-002']);
  });

  test('revue adverse : seuls les extraits désignés comptent ; un extrait générique non désigné ne vérifie rien', () => {
    const base = [mission('m1', 'A', [{texte: 'Acme a été fondée à Lyon', type: 'fait', sources: [
      {url: 'https://a.example.org/1', titre: 't', extrait: 'Acme a été fondée à Lyon par ses salariés', type_source: 'primaire'},
      {url: 'https://b.example.net/2', titre: 't', extrait: 'Tous droits réservés pour ce site', type_source: 'primaire'}]}])];
    const reg = jouer(base, [revue('B', [{affirmation: 'A-001', verdict: 'soutient', preuves: ['P-001']}])], {'P-001': 'absent'});
    assert.equal(reg.affirmations['A-001'].statut, 'partiel');
  });

  test('revue adverse : le relecteur qui a apporté la preuve ne la valide pas, même sur une affirmation partagée', () => {
    const texte = 'Acme a ouvert un second atelier';
    const base = [mission('m1', 'A', [af(texte, 'https://a.example.org/1', 'Acme annonce un second atelier')]), mission('m2', 'B', [{texte, type: 'fait', sources: []}])];
    const reg = jouer(base, [revue('A', [{affirmation: 'A-001', verdict: 'soutient', preuves: ['P-001']}])]);
    assert.equal(reg.affirmations['A-001'].statut, 'partiel');
  });

  test('revue adverse : la même phrase courte recopiée sur deux domaines ne fait qu\'une origine', () => {
    const phrase = 'Acme annonce un second atelier à Nantes';
    const base = [mission('m1', 'A', [{texte: 'Acme ouvre à Nantes', type: 'fait', sources: [
      {url: 'https://a.example.org/1', titre: 't', extrait: phrase, type_source: 'presse'}, {url: 'https://b.example.net/2', titre: 't', extrait: phrase, type_source: 'presse'}]}])];
    const reg = jouer(base, [revue('B', [{affirmation: 'A-001', verdict: 'soutient', preuves: ['P-001', 'P-002']}])]);
    assert.equal(reg.affirmations['A-001'].statut, 'partiel');
    assert.equal(reg.affirmations['A-001'].origines_independantes, 1);
  });
}
