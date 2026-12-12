// Faux moteur : sort en 0 en prétendant avoir terminé, sans écrire de rapport (AL-0016).
import {Run} from '../../src/store.mjs';
const [cmd, id] = process.argv.slice(2);
if (cmd === 'run' || cmd === 'resume') new Run(id).setState({statut: 'termine'});
else await import('../../duel.mjs');
