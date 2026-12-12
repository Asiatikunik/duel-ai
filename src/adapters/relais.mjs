// DUEL V3 — relais MANUEL (intégration A), 0 €, sans automatisation d'une interface tierce.
//
// Premier passage : l'adaptateur écrit runs/<id>/relais/<étape>.<agent>.prompt.md (consigne, prompt, schéma JSON
// attendu) et répond « relais » : le pipeline se met en pause (statut attente_relais), sans compter ni tentative ni
// échec. Le propriétaire colle le prompt dans l'interface du service (Perplexity), enregistre la réponse brute dans
// <étape>.<agent>.reponse.json, vérifie avec « node duel.mjs relais <id> », puis relance « resume ».
// Second passage : la réponse est lue comme la sortie d'un agent ; le pipeline la valide contre le schéma et la
// borne comme les autres. Sa provenance n'est pas vérifiable : c'est tracé (modèle « déclaratif », anomalie).
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

export const extraireJson = (texte) => {
  const t = String(texte ?? '').trim();
  const bloc = t.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  const brut = bloc ? bloc[1] : t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1);
  return JSON.parse(brut);
};

export function relaisAdapter(cfg = {}, agentName = 'perplexity') {
  const service = cfg.service ?? 'Perplexity';
  return {
    name: 'relais',
    family: 'relais-manuel',
    async run({prompt, schema, role, relais}) {
      const base = {modele: `${cfg.modeleDeclare ?? 'perplexity-web'} (déclaratif)`, usage: null, durationSec: 0,
        anomalies: ['relais manuel : provenance de la réponse non vérifiable'], raw: {stdout: '', stderr: '', code: 0}};
      if (!relais?.dir || !relais?.cle) return {...base, ok: false, errorKind: 'erreur', output: null, error: 'relais : dossier non fourni par le pipeline'};
      mkdirSync(relais.dir, {recursive: true});
      const fPrompt = join(relais.dir, `${relais.cle}.prompt.md`);
      const fRep = join(relais.dir, `${relais.cle}.reponse.json`);
      if (!existsSync(fRep)) {
        if (!existsSync(fPrompt)) {
          writeFileSync(fPrompt, `<!-- DUEL, relais manuel : étape ${relais.cle}, rôle ${role}, service ${service}. -->
Colle TOUT ce qui suit la ligne « --- » dans ${service}, puis enregistre sa réponse complète dans :
  ${relais.cle}.reponse.json (même dossier). Elle doit être un objet JSON conforme au schéma en fin de prompt.

---
${prompt}

Réponds UNIQUEMENT par un objet JSON conforme à ce schéma (aucun texte autour) :
${JSON.stringify(schema)}
`);
          writeFileSync(join(relais.dir, `${relais.cle}.meta.json`), JSON.stringify({role, agent: agentName, service}, null, 2));
        }
        return {...base, ok: false, errorKind: 'relais', output: null,
          error: `relais manuel en attente : prompt dans relais/${relais.cle}.prompt.md, réponse attendue dans relais/${relais.cle}.reponse.json`};
      }
      const brut = readFileSync(fRep, 'utf8');
      let output;
      try { output = extraireJson(brut); } catch {
        return {...base, ok: false, errorKind: 'invalide', output: null, error: 'relais : réponse illisible (JSON attendu)', raw: {stdout: brut, stderr: '', code: 0}};
      }
      return {...base, ok: true, errorKind: null, output, error: null, retryAt: null, raw: {stdout: brut, stderr: '', code: 0}};
    },
  };
}
