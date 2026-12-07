#!/usr/bin/env node
/**
 * Runs Jest with the repo's bundled ICU time-zone data (backend/tzdata/2026e).
 *
 * BC is permanent UTC-7 from 1 Nov 2026 and production loads these files via
 * ICU_TIMEZONE_FILES_DIR (see tzdata/README.md). Node reads that variable only
 * at process start, so it has to be set before the Jest process launches —
 * hence this launcher instead of a plain `jest` script. Works on Windows and
 * Linux without extra dependencies. An ICU_TIMEZONE_FILES_DIR already in the
 * environment wins (CI sets it explicitly).
 *
 * Usage: node scripts/run-jest.mjs [jest args...]
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const tzDir = fileURLToPath(new URL('../tzdata/2026e', import.meta.url));
const jestBin = fileURLToPath(new URL('../node_modules/jest/bin/jest.js', import.meta.url));

const env = { ...process.env };
if (!env.ICU_TIMEZONE_FILES_DIR) {
  if (existsSync(tzDir)) env.ICU_TIMEZONE_FILES_DIR = tzDir;
  else process.stderr.write(`run-jest: ${tzDir} is missing; running with this Node's built-in time-zone data\n`);
}

const child = spawn(process.execPath, ['--experimental-vm-modules', jestBin, ...process.argv.slice(2)], {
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
