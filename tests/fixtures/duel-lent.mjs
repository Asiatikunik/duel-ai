// Faux moteur pour les tests du Runner : new/approve délégués au vrai moteur ; run/resume bloquent après avoir lancé un petit-enfant.
import {spawn} from 'node:child_process';
import {writeFileSync} from 'node:fs';
const cmd = process.argv[2];
if (cmd === 'run' || cmd === 'resume') {
  const gc = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio: 'ignore'});
  writeFileSync(process.env.GC_PID_FILE, String(gc.pid));
  setInterval(() => {}, 1000);
} else {
  await import('../../duel.mjs');
}
