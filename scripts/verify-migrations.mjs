#!/usr/bin/env node
/**
 * Dry-run verifier: applies every SQL migration in database/migrations/ in order
 * against an empty staging PostgreSQL database specified by STAGING_DB_URL.
 * Usage: STAGING_DB_URL="postgres://..." node scripts/verify-migrations.mjs
 */
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const dbUrl = process.env.STAGING_DB_URL;
if (!dbUrl) {
  console.error('Set STAGING_DB_URL to an empty staging Postgres URI before running verify-migrations.');
  process.exit(1);
}

const migDir = resolve('database', 'migrations');
const files = readdirSync(migDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

console.log(`Applying ${files.length} migration file(s) against staging DB...`);
for (const file of files) {
  const fullPath = join(migDir, file);
  console.log(`  -> ${file}`);
  const res = spawnSync('psql', [dbUrl, '-v', 'ON_ERROR_STOP=1', '-f', fullPath], {
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    console.error(`Migration failed at ${file}`);
    process.exit(res.status || 1);
  }
}
console.log('All migrations applied cleanly!');
