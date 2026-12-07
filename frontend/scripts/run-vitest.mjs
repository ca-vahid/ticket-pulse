#!/usr/bin/env node
/* eslint-env node */
/**
 * Runs Vitest on BC time with the repo's bundled ICU time-zone data
 * (backend/tzdata/2026e).
 *
 * BC is permanent UTC-7 from 1 Nov 2026. Current browsers (and Node 22's
 * built-in ICU) already know that; Node 20's built-in data does not. The
 * tests expect the new rule, so the launcher points ICU_TIMEZONE_FILES_DIR at
 * the same files production loads (see backend/tzdata/README.md). Node reads
 * that variable only at process start, so it has to be set before Vitest
 * launches — hence this launcher instead of a plain `vitest` script. TZ
 * defaults to America/Vancouver. Values already in the environment win (CI
 * sets both explicitly). Works on Windows and Linux without extra dependencies.
 *
 * Usage: node scripts/run-vitest.mjs [vitest args...]
 *   (no args = watch mode, as plain `vitest`; `run` = single run)
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const tzDir = fileURLToPath(new URL('../../backend/tzdata/2026e', import.meta.url));
const vitestBin = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));

const env = { ...process.env };
if (!env.TZ) env.TZ = 'America/Vancouver';
if (!env.ICU_TIMEZONE_FILES_DIR) {
  if (existsSync(tzDir)) env.ICU_TIMEZONE_FILES_DIR = tzDir;
  else process.stderr.write(`run-vitest: ${tzDir} is missing; running with this Node's built-in time-zone data\n`);
}

const child = spawn(process.execPath, [vitestBin, ...process.argv.slice(2)], {
  env,
  stdio: 'inherit',
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}

child.on('exit', (code, signal) => {
  if (signal) {
    // Never report success for a killed run: drop our own forwarding listener,
    // then exit with the conventional 128 + signal number.
    process.removeAllListeners(signal);
    process.exit(128 + (os.constants.signals[signal] || 1));
  }
  process.exit(code ?? 1);
});
