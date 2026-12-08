// 1-year log retention (logRetentionService) by hand.
//
//   node scripts/log-retention.mjs --dry   read-only: per table, how many rows the
//                                          retention rules would delete (no cap)
//   node scripts/log-retention.mjs --run   one prune pass now (same rules, batches,
//                                          nightly cap and pauses as the 01:00–05:00
//                                          job and the same stored cursor; ignores
//                                          the quiet-hours window and the
//                                          LOG_RETENTION_ENABLED kill switch)
//
// No flag means --dry. The database comes from DATABASE_URL (or backend/.env);
// it is never printed. connection_limit=1 is appended here, before Prisma loads.
// LOG_RETENTION_DAYS changes the window (whole days, 90–3650);
// LOG_RETENTION_NIGHTLY_CAP the rows per phase per pass (default 50,000).
/* eslint-disable no-console */

const argv = process.argv.slice(2);
const RUN = argv.includes('--run');
if (RUN && argv.includes('--dry')) {
  console.error('Pick one: --dry or --run.');
  process.exit(1);
}

const { default: dotenv } = await import('dotenv');
dotenv.config();
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set — refusing to guess a database.');
  process.exit(1);
}
if (!/[?&]connection_limit=/.test(process.env.DATABASE_URL)) {
  process.env.DATABASE_URL += `${process.env.DATABASE_URL.includes('?') ? '&' : '?'}connection_limit=1`;
}

const { default: prisma } = await import('../src/services/prisma.js');
const { prune, dryRun, TABLES, TRIM_TABLES, PHASE_KEYS } = await import('../src/services/logRetentionService.js');

const fmt = (n) => (n === null || n === undefined ? '-' : Number(n).toLocaleString('en-CA'));

try {
  if (RUN) {
    const started = Date.now();
    const summary = await prune(Date.now());
    console.log(`Prune pass: keep ${summary.days} days, cutoff ${summary.cutoff.toISOString()}`);
    for (const table of TABLES) {
      const r = summary.tables[table] || {};
      const notes = [
        r.capped ? 'cap reached' : null,
        r.skipped ? `skipped: ${r.skipped}` : null,
        r.error ? `error: ${r.error}` : null,
      ].filter(Boolean).join('; ');
      console.log(`  ${table.padEnd(34)} ${fmt(summary.totals[table]).padStart(10)} removed${notes ? `  (${notes})` : ''}`);
    }
    for (const table of TRIM_TABLES) {
      const r = summary.tables[`${table}:trim`] || {};
      const notes = [
        r.capped ? 'cap reached' : null,
        r.skipped ? `skipped: ${r.skipped}` : null,
        r.error ? `error: ${r.error}` : null,
      ].filter(Boolean).join('; ');
      console.log(`  ${`${table} (kept)`.padEnd(34)} ${fmt(summary.trimmed[table]).padStart(10)} log text cleared${notes ? `  (${notes})` : ''}`);
    }
    console.log(`Done in ${Math.round((Date.now() - started) / 1000)} s.`);
  } else {
    const report = await dryRun(Date.now());
    if (report.error) {
      console.error(`Dry run failed: ${report.error}`);
      process.exitCode = 1;
    }
    if (!report.error) console.log(`Dry run (read-only): keep ${report.days} days, cutoff ${report.cutoff.toISOString()}`);
    for (const key of report.error ? [] : PHASE_KEYS) {
      const r = report.tables[key] || {};
      const label = r.trim ? `${key.replace(/:trim$/, '')} (kept)` : key;
      const verb = r.trim ? 'would have log text cleared' : 'would go';
      const cap = r.deletable > r.cap ? `  (nightly cap ${fmt(r.cap)}: ${Math.ceil(r.deletable / r.cap)} nights)` : '';
      console.log(`  ${label.padEnd(34)} ${fmt(r.deletable).padStart(10)} ${verb}${cap}${r.error ? `  (error: ${r.error})` : ''}`);
    }
    console.log('Run-table counts are rows that could go once their steps are gone; children of those runs are counted in their own tables.');
    console.log('"(kept)" rows are runs that stay (still referenced, or ticket still open) and only lose their log text.');
  }
} finally {
  await prisma.$disconnect();
}
