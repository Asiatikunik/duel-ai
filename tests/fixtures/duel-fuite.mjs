// Faux moteur qui laisse fuiter des secrets FICTIFS par stdout, stderr, l'état et le rapport (test du filtrage).
// Les secrets sont fabriqués par concaténation : aucun identifiant réel, aucun motif complet dans le dépôt.
import {Run} from '../../src/store.mjs';
import {FAUX} from './faux-secrets.mjs';
const [cmd, id] = process.argv.slice(2);
if (cmd === 'run' || cmd === 'resume') {
  const run = new Run(id);
  console.log(`démarrage ${FAUX.cle}`);
  console.error(`Authorization: ${FAUX.bearer} ; ${FAUX.affect} ; ${FAUX.gh}`);
  if (process.env.FUITE_MODE === 'rapport') {
    run.write('rapport.md', `# DUEL \`${id}\`\n\nRésumé de test, assez long pour être valide. ${'x'.repeat(100)}\nClé fuitée par le modèle : ${FAUX.cle}\n`);
    run.writeJson('mesures.json', {note: FAUX.gh});
    run.setState({statut: 'termine'});
  } else {
    run.setState({statut: 'erreur', raison: `échec avec ${FAUX.cle} et ${FAUX.affect}`});
    process.exit(1);
  }
} else await import('../../duel.mjs');
