// Sections de rapport du mode Normal : contribution mesurée de la troisième IA, provenance, contradictions, fiabilité. Rendu déterministe.
const liste = (a) => (a?.length ? a.map((x) => `- ${x}`).join('\n') : '- (aucun)');
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function sectionContributionTroisiemeIA(analyse) {
  if (!analyse) return '';
  const s = analyse.sources;
  const pts = analyse.points.length
    ? `\n| Point de la recherche documentaire | Classe | Similarité lexicale |\n|---|---|---|\n${analyse.points.map((p) => `| ${cell(p.point)} | ${p.classe === 'redondant' ? 'redondant' : 'complémentaire'} | ${p.similarite} |`).join('\n')}\n`
    : '\n(aucun point clé déclaré par la recherche documentaire)\n';
  return `### Contribution mesurée de la troisième IA (calculée par le code)

- Sources de la recherche documentaire : ${s.recherche} dont **${s.nouvelles} absente(s) des autres contributions** (taux de nouveauté : ${s.taux_nouveaute ?? 'inconnu'}), ${s.partagees} partagée(s)
- Domaines nouveaux : ${s.domaines_nouveaux.length ? s.domaines_nouveaux.join(', ') : '(aucun)'}
- Points complémentaires : ${analyse.complementaires} · redondants : ${analyse.redondants}
${pts}
_${analyse.avertissement} Méthode : ${analyse.methode}._
`;
}

export function sectionProvenance(prov) {
  if (!prov) return '';
  if (prov.provenance_absente) return '### Provenance des arguments\n\n⚠ La synthèse n\'a déclaré aucune provenance : l\'origine des arguments n\'est pas traçable pour ce rapport.\n';
  const lignes = prov.items.map((i) => `| ${cell(i.point)} | ${i.origine.join(', ') || '—'} | ${i.source_url ? cell(i.source_url) : '—'} | ${i.source_retrouvee == null ? '—' : i.source_retrouvee ? 'oui' : '**NON**'} |`);
  return `### Provenance des arguments (déclarée par la synthèse, vérifiée par le code)\n\n| Point | Origine | Source | Source retrouvée parmi les sources collectées |\n|---|---|---|---|\n${lignes.join('\n')}\n${prov.anomalies.length ? `\n**Anomalies**\n\n${liste(prov.anomalies)}\n` : ''}`;
}

export function sectionFiabiliteNormal(f, prov) {
  if (!f) return '';
  const t = f.totaux;
  const ctl = f.verification_sources === 'effectuee'
    ? `${t.preuves} source(s) avec extrait : ${t.sources_accessibles} accessible(s), ${t.extraits_retrouves} extrait(s) retrouvé(s), ${t.extraits_absents} introuvable(s), ${t.sources_inaccessibles} inaccessible(s) ou refusée(s)`
    : 'NON EFFECTUÉ (simulation ou désactivé)';
  const alertes = [
    ...(t.extraits_absents ? [`${t.extraits_absents} extrait(s) cité(s) introuvable(s) sur la page`] : []),
    ...(t.sources_inaccessibles ? [`${t.sources_inaccessibles} source(s) inaccessible(s) ou refusée(s)`] : []),
    ...(f.provenance.absente ? ['provenance non déclarée par la synthèse'] : []), ...f.provenance.anomalies];
  return `### Fiabilité (contrôles du code, sans appel IA)\n\n- Contrôle des sources : ${ctl}\n- Contradictions entre sources signalées par la synthèse : ${f.contradictions_sources.length}\n${f.contradictions_sources.length ? `${liste(f.contradictions_sources)}\n` : ''}${alertes.length ? `\n**Alertes**\n\n${liste(alertes)}\n` : '\nAucune alerte mécanique.\n'}\n_${f.avertissement}_\n`;
}
