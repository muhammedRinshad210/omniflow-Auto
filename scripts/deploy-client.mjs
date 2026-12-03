import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const apiDir = path.join(repoRoot, 'apps', 'api');
const baseConfigPath = path.join(apiDir, 'wrangler.jsonc');
const clientConfigPath = path.join(apiDir, 'wrangler.client.jsonc');
const recoveryFilePath = path.join(repoRoot, '.omniflow-recovery.txt');
const DB_NAME = 'omniflow-db';

const isDryRun = process.argv.includes('--dry-run');
const isWin = process.platform === 'win32';
const npxBin = isWin ? 'npx.cmd' : 'npx';
const npmBin = isWin ? 'npm.cmd' : 'npm';

function run(bin, args, opts = {}) {
  return spawnSync(bin, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: isWin,
    ...opts
  });
}

function logStep(step, msg) {
  console.log(`\n[${step}] ${msg}`);
}

async function main() {
  console.log('=== OmniFlow Client Deploy Kit ===');
  if (isDryRun) {
    console.log('MODE: DRY-RUN (no remote changes, secrets, or deploy will be executed)\n');
  }

  // 1. Check Node 22+
  const major = Number(process.versions.node.split('.')[0]);
  logStep('1/8', `Checking Node.js version (found v${process.versions.node})...`);
  if (!Number.isFinite(major) || major < 22) {
    console.error('Error: Node.js 22 or newer is required.');
    process.exit(1);
  }
  console.log('  ✓ Node.js 22+ OK');

  // 2. Check Wrangler availability & authentication
  logStep('2/8', 'Checking Cloudflare Wrangler login status...');
  const whoami = run(npxBin, ['wrangler', 'whoami']);
  const loggedIn =
    whoami.status === 0 && !/not authenticated|please run `wrangler login`/i.test(whoami.stdout + whoami.stderr);
  if (!loggedIn) {
    if (isDryRun) {
      console.log('  • Not logged into Wrangler yet (live run will invoke `wrangler login`).');
    } else {
      console.log('  • Opening browser to log in with Cloudflare Wrangler...');
      const loginRes = run(npxBin, ['wrangler', 'login'], { stdio: 'inherit' });
      if (loginRes.status !== 0) {
        console.error('Error: Cloudflare login did not complete.');
        process.exit(1);
      }
    }
  } else {
    console.log('  ✓ Wrangler authenticated');
  }

  // 3. Check or create D1 database
  logStep('3/8', `Checking Cloudflare D1 database "${DB_NAME}"...`);
  let databaseId = '';
  if (isDryRun) {
    console.log(`  • Would run \`wrangler d1 list --json\` and create "${DB_NAME}" if missing.`);
    databaseId = '<dry-run-database-id>';
  } else {
    const listRes = run(npxBin, ['wrangler', 'd1', 'list', '--json']);
    if (listRes.status === 0) {
      try {
        const dbs = JSON.parse(listRes.stdout);
        const found = Array.isArray(dbs) ? dbs.find((d) => d.name === DB_NAME) : null;
        if (found?.uuid) {
          databaseId = found.uuid;
          console.log(`  ✓ Found existing D1 database (${databaseId})`);
        }
      } catch {
        /* fallback to create */
      }
    }
    if (!databaseId) {
      console.log(`  • Creating D1 database "${DB_NAME}"...`);
      const createRes = run(npxBin, ['wrangler', 'd1', 'create', DB_NAME]);
      const combined = (createRes.stdout || '') + '\n' + (createRes.stderr || '');
      const match = combined.match(/database_id["'\s:=]+([0-9a-f-]{36})/i);
      if (createRes.status !== 0 || !match) {
        console.error('Error: Could not create or parse D1 database_id.\n' + combined);
        process.exit(1);
      }
      databaseId = match[1];
      console.log(`  ✓ Created D1 database (${databaseId})`);
    }
  }

  // 4. Write gitignored apps/api/wrangler.client.jsonc
  logStep('4/8', 'Preparing client Wrangler configuration (apps/api/wrangler.client.jsonc)...');
  if (!fs.existsSync(baseConfigPath)) {
    console.error(`Error: Missing base config at ${baseConfigPath}`);
    process.exit(1);
  }
  const baseRaw = fs.readFileSync(baseConfigPath, 'utf8');
  if (isDryRun) {
    console.log('  • Would write apps/api/wrangler.client.jsonc (gitignored) with D1 database_id and ENVIRONMENT="production".');
  } else {
    const updatedConfig = baseRaw
      .replace(/"database_id":\s*"[^"]*"/, `"database_id": "${databaseId}"`)
      .replace(/"ENVIRONMENT":\s*"[^"]*"/, '"ENVIRONMENT": "production"');
    fs.writeFileSync(clientConfigPath, updatedConfig, 'utf8');
    console.log('  ✓ Wrote apps/api/wrangler.client.jsonc');
  }

  // 5. Apply remote migrations
  logStep('5/8', 'Applying D1 migrations to remote database...');
  if (isDryRun) {
    console.log(`  • Would run: npx wrangler d1 migrations apply ${DB_NAME} --remote --config apps/api/wrangler.client.jsonc`);
  } else {
    const migRes = run(
      npxBin,
      ['wrangler', 'd1', 'migrations', 'apply', DB_NAME, '--remote', '--config', 'apps/api/wrangler.client.jsonc'],
      { stdio: 'inherit' }
    );
    if (migRes.status !== 0) {
      console.error('Error: Remote D1 migration failed.');
      process.exit(1);
    }
    console.log('  ✓ Remote migrations applied');
  }

  // 6. Secret management with idempotent ENCRYPTION_KEY guard
  logStep('6/8', 'Checking Worker encryption secrets (ENCRYPTION_KEY, LOOKUP_HASH_SECRET)...');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    let existingSecretNames = [];
    if (!isDryRun) {
      const secList = run(npxBin, [
        'wrangler',
        'secret',
        'list',
        '--config',
        'apps/api/wrangler.client.jsonc',
        '--format',
        'json'
      ]);
      if (secList.status === 0) {
        try {
          const parsed = JSON.parse(secList.stdout);
          if (Array.isArray(parsed)) {
            existingSecretNames = parsed.map((s) => s.name);
          }
        } catch {
          existingSecretNames = [];
        }
      }
    }

    const hasEncryptionKey = existingSecretNames.includes('ENCRYPTION_KEY');
    const hasLookupSecret = existingSecretNames.includes('LOOKUP_HASH_SECRET');

    if (isDryRun) {
      console.log('  • Idempotency guard: if ENCRYPTION_KEY already exists on Worker, it will NOT be regenerated.');
      console.log('  • If missing, 32-byte Base64 ENCRYPTION_KEY and 32-byte Hex LOOKUP_HASH_SECRET are generated locally,');
      console.log('    piped to `wrangler secret put` (never printed), with optional recovery file prompt.');
    } else {
      const generatedSecrets = {};

      if (hasEncryptionKey) {
        console.log('  ✓ ENCRYPTION_KEY already set — keeping existing key (re-generating it would make saved Meta tokens unreadable!).');
      } else {
        const encKey = crypto.randomBytes(32).toString('base64');
        const putEnc = run(
          npxBin,
          ['wrangler', 'secret', 'put', 'ENCRYPTION_KEY', '--config', 'apps/api/wrangler.client.jsonc'],
          { input: `${encKey}\n` }
        );
        if (putEnc.status !== 0) {
          console.error('Error: Failed to set ENCRYPTION_KEY.');
          process.exit(1);
        }
        generatedSecrets.ENCRYPTION_KEY = encKey;
        console.log('  ✓ Generated and saved ENCRYPTION_KEY (hidden)');
      }

      if (hasLookupSecret) {
        console.log('  ✓ LOOKUP_HASH_SECRET already set — keeping existing secret.');
      } else {
        const lookupKey = crypto.randomBytes(32).toString('hex');
        const putLookup = run(
          npxBin,
          ['wrangler', 'secret', 'put', 'LOOKUP_HASH_SECRET', '--config', 'apps/api/wrangler.client.jsonc'],
          { input: `${lookupKey}\n` }
        );
        if (putLookup.status !== 0) {
          console.error('Error: Failed to set LOOKUP_HASH_SECRET.');
          process.exit(1);
        }
        generatedSecrets.LOOKUP_HASH_SECRET = lookupKey;
        console.log('  ✓ Generated and saved LOOKUP_HASH_SECRET (hidden)');
      }

      if (Object.keys(generatedSecrets).length > 0) {
        const saveCopy = await rl.question(
          '\nSave an offline recovery copy of the newly generated secrets to .omniflow-recovery.txt? (y/N): '
        );
        if (/^y(es)?$/i.test(saveCopy.trim())) {
          const lines = [
            '# OmniFlow Recovery Secrets — KEEP PRIVATE, NEVER COMMIT TO GIT',
            '# Move these into a password manager and delete this file afterward.',
            `# Created: ${new Date().toISOString()}`,
            ...Object.entries(generatedSecrets).map(([k, v]) => `${k}=${v}`)
          ];
          fs.writeFileSync(recoveryFilePath, lines.join('\n') + '\n', {
            encoding: 'utf8',
            mode: 0o600
          });
          console.log(`  ✓ Saved recovery file at ${recoveryFilePath}. Move it to a safe place and delete it!`);
        }
      }
    }

    // 7. Build web app
    logStep('7/8', 'Building production web dashboard (apps/web)...');
    if (isDryRun) {
      console.log('  • Would run: npm --workspace=apps/web run build');
    } else {
      const buildRes = run(npmBin, ['--workspace=apps/web', 'run', 'build'], { stdio: 'inherit' });
      if (buildRes.status !== 0) {
        console.error('Error: Web build failed.');
        process.exit(1);
      }
      console.log('  ✓ Web app built');
    }

    // 8. Confirm and deploy
    logStep('8/8', 'Ready to deploy OmniFlow to Cloudflare Workers');
    if (isDryRun) {
      console.log('  • Would ask for explicit confirmation before running:');
      console.log('    npx wrangler deploy --config apps/api/wrangler.client.jsonc');
      console.log('\nDry-run complete. All preflight checks passed.');
      return;
    }

    const answer = await rl.question(
      '\nProceed with real Cloudflare Workers deploy now? (y/N): '
    );
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log('Deploy cancelled by user. No Worker was deployed.');
      return;
    }

    const deployRes = run(
      npxBin,
      ['wrangler', 'deploy', '--config', 'apps/api/wrangler.client.jsonc'],
      { encoding: 'utf8' }
    );
    process.stdout.write(deployRes.stdout || '');
    process.stderr.write(deployRes.stderr || '');
    if (deployRes.status !== 0) {
      console.error('Error: Wrangler deploy failed.');
      process.exit(1);
    }

    const urlMatch = (deployRes.stdout || '').match(/https:\/\/[^\s]+workers\.dev[^\s]*/i);
    console.log('\n=== Deploy Complete ===');
    if (urlMatch) {
      console.log(`Live URL: ${urlMatch[0]}`);
    }
    console.log('Next step: Open this URL, create the owner account, and follow the Setup Checklist.');
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
