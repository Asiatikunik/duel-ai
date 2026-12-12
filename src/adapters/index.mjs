// Public release: no live AI integration is distributed. Simulation and the manual copy/paste relay only.
// Every other adapter declared in config.json reports itself unavailable and fails closed, without spawning
// a process or opening a connection. See docs/public/DECISIONS.md (ADR-10, ADR-11).
import {fakeAdapter} from './fake.mjs';
import {relaisAdapter} from './relais.mjs';

export const NOT_DISTRIBUTED = 'live integration not distributed in this release: use --simulate';

const unavailable = () => ({
  name: 'not-distributed',
  raison: NOT_DISTRIBUTED,
  available: () => false,
  version: async () => null,
  run: async () => ({ok: false, errorKind: 'erreur', output: null, text: '', error: NOT_DISTRIBUTED, retryAt: null, modele: null,
    usage: null, anomalies: [NOT_DISTRIBUTED], durationSec: 0, raw: {stdout: '', stderr: '', code: -1}}),
});

export function buildAdapters(config, {simulate = false, fake = {}} = {}) {
  const out = {};
  for (const [name, a] of Object.entries(config.agents)) {
    if (!a.enabled) continue;
    if (simulate) out[name] = fakeAdapter(fake[name] ?? {}, name);
    else out[name] = a.adapter === 'relais-manuel' ? relaisAdapter(a, name) : unavailable();
  }
  return out;
}
