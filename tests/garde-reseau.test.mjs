// Contrôle du garde réseau lui-même : il doit faire échouer un processus qui sort de la machine, même si l'erreur est rattrapée.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {test} from 'node:test';

const GARDE = new URL('./garde-reseau.mjs', import.meta.url).href;
const lancer = (code) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['--import', GARDE, '--input-type=module', '-e', code], {stdio: ['ignore', 'ignore', 'pipe']});
  let err = '';
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', (status) => resolve({status, err}));
});

for (const [nom, code, cible] of [
  ['fetch vers un nom', "await fetch('http://exemple.invalid/').catch(() => {})", 'exemple.invalid'],
  ['connexion vers une adresse', "const net = await import('node:net'); net.connect(80, '192.0.2.1').on('error', () => {})", '192.0.2.1'],
  ['résolution de nom', "const {lookup} = await import('node:dns/promises'); await lookup('exemple.invalid').catch(() => {})", 'exemple.invalid'],
  ['résolveur injecté vers l\'extérieur', "const http = await import('node:http'); http.get({host: 'interne.invalid', port: 80, lookup: (n, o, cb) => cb(null, [{address: '192.0.2.1', family: 4}])}).on('error', () => {})", '192.0.2.1'],
]) {
  test(`garde réseau : ${nom} → refusé et processus en échec`, async () => {
    const r = await lancer(code);
    assert.equal(r.status, 1, r.err);
    assert.ok(r.err.includes('GARDE RÉSEAU') && r.err.includes(cible), r.err);
  });
}

test('garde réseau : un serveur local reste joignable', async () => {
  const r = await lancer("const http = await import('node:http'); const s = http.createServer((q, a) => a.end('ok'));"
    + " s.listen(0, '127.0.0.1', async () => { await (await fetch(`http://127.0.0.1:${s.address().port}/`)).text(); s.close(); });");
  assert.equal(r.status, 0, r.err);
});
