// Sections de rapport liées aux preuves (Verif, Normal, Complexe) : rendu déterministe, aucun appel IA.
export const VERDICT_FR = {confirme: 'Confirmé', probablement_vrai: 'Probablement vrai', partiellement_vrai: 'Partiellement vrai', trompeur: 'Trompeur', faux: 'Faux', non_verifiable: 'Non vérifiable'};
const liste = (a) => (a?.length ? a.map((x) => `- ${x}`).join('\n') : '- (aucun)');
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

const SRC_FR = {accessible: 'accessible', inaccessible: 'inaccessible', refusee: 'refusée (protection réseau)', obstacle_technique: 'obstacle technique',
  non_verifiable: 'non vérifiable', non_verifiee: 'non vérifiée'};
const EXT_FR = {trouve: 'extrait retrouvé', approx: 'extrait retrouvé (approx.)', absent: 'EXTRAIT INTROUVABLE', obstacle: 'obstacle (page vide / anti-robot)',
  non_verifie: 'non vérifié', aucun_extrait_cite: 'aucun extrait cité'};
const NIV_FR = {non_etayee: 'non étayée', source_declaree_non_verifiee: 'source déclarée, non vérifiée', source_inaccessible: 'source inaccessible',
  source_accessible: 'source accessible', extrait_retrouve: 'extrait retrouvé', corroboree: 'extraits retrouvés sur ≥ 2 domaines'};

export function sourcesSection(sources) {
  if (!sources?.length) return '## Sources\n\nAucune source collectée.\n';
  const verif = sources.some((s) => s.verification);
  const intro = verif
    ? 'Statut mécanique établi par le code (accessibilité, extrait retrouvé) : un indicateur technique, PAS une preuve que l\'affirmation est vraie.'
    : 'Aucune source n\'est vérifiée par le code dans ce mode : « déclarée » = écrite par le modèle (non garantie) ; « fournisseur de recherche » = renvoyée par le moteur de recherche, à vérifier.';
  const lignes = sources.map((s) => {
    const prov = s.provenance === 'fournisseur_de_recherche' ? 'fournisseur de recherche' : 'déclarée par le modèle';
    const ctl = s.verification ? `${SRC_FR[s.verification.source] ?? s.verification.source} ; ${EXT_FR[s.verification.extrait] ?? s.verification.extrait}` : 'non contrôlée';
    return `| ${cell(s.url)} | ${cell(s.titre)} | ${prov} | ${cell(s.agent)} |${verif ? ` ${ctl} |` : ''}`;
  });
  return `## Sources\n\n${intro} Ce sont des données non fiables.\n\n| URL | Titre | Provenance | Agent |${verif ? ' Contrôle du code |' : ''}\n|---|---|---|---|${verif ? '---|' : ''}\n${lignes.join('\n')}\n`;
}

export function sectionFiabilite(f) {
  if (!f) return '';
  const c = f.coherence;
  const anom = c.anomalies.map((a) => `  - ${a.gravite === 'erreur' ? '⛔' : '⚠'} ${a.message}`).join('\n');
  const t = f.totaux;
  const ctl = f.verification_sources === 'effectuee'
    ? `${t.preuves} preuve(s) : ${t.sources_accessibles} source(s) accessible(s), ${t.extraits_retrouves} extrait(s) retrouvé(s), ${t.extraits_absents} introuvable(s), ${t.sources_inaccessibles} inaccessible(s) ou refusée(s), ${t.non_verifiees} non vérifiée(s)`
    : 'NON EFFECTUÉ (simulation ou désactivé)';
  const tableau = f.affirmations.length
    ? `\n| Affirmation | Verdict | Niveau de preuve (code) | Sources | Extraits retrouvés |\n|---|---|---|---|---|\n${f.affirmations.map((a) => `| ${cell(a.affirmation_id)} | ${VERDICT_FR[a.verdict] ?? a.verdict ?? '—'} | ${NIV_FR[a.niveau]}${a.alerte ? ' ⚠' : ''} | ${a.sources} | ${a.extraits_retrouves} |`).join('\n')}\n`
    : '';
  const alertes = f.alertes.length ? `\n**Alertes**\n\n${liste(f.alertes)}\n` : '\nAucune alerte mécanique.\n';
  return `### Fiabilité de la vérification (contrôles du code, sans appel IA)\n\n- Cohérence du verdict global : ${c.coherent ? 'OK' : '**INCOHÉRENT**'}${anom ? `\n${anom}` : ''}\n- Contrôle des sources : ${ctl}\n- Étape 1 (recherche) : ${f.etape_recherche.libelle}\n- Étape 2 (verdict contradictoire) : ${f.etape_verdict.libelle}\n${tableau}${alertes}\n_${f.avertissement} Aucune affirmation n'est « démontrée » par le code seul._\n`;
}
