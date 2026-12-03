import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const isLocal = process.argv.includes('--local');
const isDryRun = process.argv.includes('--dry-run');
const isWin = process.platform === 'win32';
const npxBin = isWin ? 'npx.cmd' : 'npx';

const clientConfig = path.join(repoRoot, 'apps', 'api', 'wrangler.client.jsonc');
const configArg = fs.existsSync(clientConfig)
  ? 'apps/api/wrangler.client.jsonc'
  : 'apps/api/wrangler.jsonc';

const PBKDF2_ITERATIONS = 10_000;

function bytesToHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hashPassphrase(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derivedBits))}`;
}

async function main() {
  console.log('=== OmniFlow Owner Passphrase Recovery ===');
  console.log(`Target: ${isLocal ? 'local D1 (--local)' : 'remote D1 (--remote)'} (${configArg})`);

  if (isDryRun) {
    console.log('DRY-RUN: Would prompt for a new 10+ char passphrase, hash with PBKDF2-SHA256, update owner user row, and clear owner sessions.');
    return;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const p1 = await rl.question('Enter new owner passphrase (min 10 characters): ');
    if (!p1 || p1.length < 10 || p1.length > 256) {
      console.error('Error: Passphrase must be 10-256 characters.');
      process.exit(1);
    }
    const p2 = await rl.question('Confirm new owner passphrase: ');
    if (p1 !== p2) {
      console.error('Error: Passphrases do not match.');
      process.exit(1);
    }

    const hash = await hashPassphrase(p1);
    const escapedHash = hash.replace(/'/g, "''");
    const tmpSql = path.join(os.tmpdir(), `omniflow_reset_owner_${Date.now()}.sql`);
    const sql = [
      `UPDATE users SET password_hash = '${escapedHash}', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE role = 'owner';`,
      `DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'owner');`,
      `DELETE FROM login_attempts;`
    ].join('\n');

    fs.writeFileSync(tmpSql, sql, { encoding: 'utf8', mode: 0o600 });
    try {
      const targetFlag = isLocal ? '--local' : '--remote';
      const res = spawnSync(
        npxBin,
        ['wrangler', 'd1', 'execute', 'omniflow-db', targetFlag, '--config', configArg, '--file', tmpSql],
        { cwd: repoRoot, stdio: 'inherit', shell: isWin }
      );
      if (res.status !== 0) {
        console.error('Error: Failed to update owner passphrase in D1.');
        process.exit(res.status || 1);
      }
      console.log('Done. Owner passphrase updated and existing owner sessions revoked.');
    } finally {
      if (fs.existsSync(tmpSql)) fs.unlinkSync(tmpSql);
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
