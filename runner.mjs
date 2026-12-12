#!/usr/bin/env node
// DUEL Runner V0 : point d'entrée.
// Variables : DUEL_RUNNER_TOKEN (≥ 24 car.), DUEL_RUNNER_CHAT_IDS (liste séparée par des virgules), DUEL_RUNNER_DIR, DUEL_RUNNER_PORT.
// Simulation par défaut (aucun appel de modèle). Le mode réel exige --reel ET n'a pas été recetté.
import {join} from 'node:path';
import {Runner} from './src/runner.mjs';
import {createRunnerServer} from './src/runner-http.mjs';
import {ROOT} from './src/util.mjs';

const reel = process.argv.includes('--reel');
const port = Number(process.env.DUEL_RUNNER_PORT ?? 8787);
const host = process.env.DUEL_RUNNER_HOST ?? '127.0.0.1';
try {
  const runner = new Runner({dir: process.env.DUEL_RUNNER_DIR ?? join(ROOT, 'runner-data'), simulate: !reel, secrets: [process.env.DUEL_RUNNER_TOKEN].filter(Boolean)});
  const server = createRunnerServer(runner, {token: process.env.DUEL_RUNNER_TOKEN, chatIds: (process.env.DUEL_RUNNER_CHAT_IDS ?? '').split(',').map((s) => s.trim())});
  runner.recover();
  server.listen(port, host, () => console.log(`DUEL Runner V0 sur http://${host}:${port} — ${reel ? 'MODE RÉEL (appels de modèles après approbation)' : 'SIMULATION (aucun appel réel)'}`));
  const stop = () => { runner.stop(); server.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (e) { console.error(`Erreur : ${e.message}`); process.exit(1); }
