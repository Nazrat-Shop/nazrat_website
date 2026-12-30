#!/usr/bin/env node
/**
 * Decrypts and restores a daily `.sql.gz.enc` backup into an empty target DB.
 * Usage:
 *   BACKUP_ENCRYPTION_PASSPHRASE="..." RESTORE_DB_URL="postgres://..." \
 *   node scripts/restore-backup.mjs ./nazrat-db-2026-12-28_031700.sql.gz.enc
 */
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const file = process.argv[2];
const passphrase = process.env.BACKUP_ENCRYPTION_PASSPHRASE;
const targetUrl = process.env.RESTORE_DB_URL;

if (!file || !existsSync(file)) {
  console.error('Usage: node scripts/restore-backup.mjs <path-to-backup.sql.gz.enc>');
  process.exit(1);
}
if (!passphrase || !targetUrl) {
  console.error('Set BACKUP_ENCRYPTION_PASSPHRASE and RESTORE_DB_URL env vars first.');
  process.exit(1);
}

const cmd = `openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_ENCRYPTION_PASSPHRASE -in "${file}" | gunzip | psql "${targetUrl}" -v ON_ERROR_STOP=1`;
const res = spawnSync(cmd, { shell: true, stdio: 'inherit', env: process.env });
if (res.status !== 0) {
  console.error('Backup restore failed.');
  process.exit(res.status || 1);
}
console.log('Encrypted backup decrypted and restored successfully.');
