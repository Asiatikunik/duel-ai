// Sections de rapport du mode Complexe v4.1 : Borda comparé, critiques étayées, positions, trace de l'arbitre. Rendu déterministe.
const liste = (a) => (a?.length ? a.map((x) => `- ${x}`).join('\n') : '- (aucun)');
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function sectionComplexeQualite(res) {
  const cl = res.classement;
  if (!cl?.borda) return '';
  const b = cl.borda, cmp = cl.comparaison, cv = cl.critiques_verification;
  const rangP = Object.fromEntries(cl.classement.map((l) => [l.contribution, l.rang]));
  const lignesBorda = b.lignes.map((l) => `| ${l.rang} | ${l.contribution} | ${l.points} | ${l.nb_evaluateurs} | ${rangP[l.contribution]} |`);
  const trace = res.synthese?.trace;
  const pos = res.positions;
  return `
### Classement de Borda comparé à la moyenne pondérée

${b.methode}

| Rang Borda | Contribution (agent) | Points | Évaluateurs | Rang pondéré |
|---|---|---|---|---|
${lignesBorda.join('\n')}

- Classements concordants : ${cmp.concordants ? 'oui' : '**non**'}${cmp.divergences.length ? `\n${cmp.divergences.map((d) => `  - ${d.contribution} : rang pondéré ${d.rang_pondere}, rang Borda ${d.rang_borda}`).join('\n')}` : ''}
- Évaluateurs par contribution : ${Object.entries(cmp.evaluateurs_par_contribution).map(([c, n]) => `${c} = ${n}`).join(' ; ')}
- ⚠ ${cmp.avertissement}

### Critiques : étayées par des extraits (vérifiés par le code)

- ${cv.total} critique(s) : ${cv.etayees} étayée(s), **${cv.non_etayees} non étayée(s)** ; extraits cités ${cv.extraits_cites}, retrouvés dans la contribution visée ${cv.extraits_retrouves}
${cv.anomalies.length ? `${liste(cv.anomalies)}\n` : ''}_${cv.note}_
${trace ? `
### Trace de l'arbitrage

${trace.retenus.length ? `| Argument retenu | Origine | Raison |\n|---|---|---|\n${trace.retenus.map((r) => `| ${cell(r.argument)} | ${r.origine_reelle ?? r.origine} | ${cell(r.raison)} |`).join('\n')}` : '(aucun argument retenu tracé)'}
${trace.ecartes.length ? `\n**Arguments écartés**\n\n${liste(trace.ecartes.map((e) => `${e.argument} _(origine : ${e.origine_reelle ?? e.origine} ; raison : ${e.raison})_`))}\n` : ''}${trace.anomalies.length ? `\n**Anomalies**\n\n${liste(trace.anomalies)}\n` : ''}
_${trace.note}_
` : ''}${pos ? `
### Positions initiales et révisées

${liste(Object.entries(pos.par_agent).map(([a, p]) => `${a} : ${p.position === 'revisee' ? `révisée — ${p.position_revisee}` : 'maintenue'}`))}
` : ''}${res.anonymisation?.fuites_residuelles?.length ? `
### ⚠ Fuites d'identité résiduelles détectées avant envoi

${liste(res.anonymisation.fuites_residuelles.map((f) => `${f.destinataire} : ${JSON.stringify(f.noms)}${f.signatures ? ' + signature auto-identifiante' : ''}`))}
` : ''}`;
}
