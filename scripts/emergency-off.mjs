import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const clientConfig = path.join(repoRoot, 'apps', 'api', 'wrangler.client.jsonc');
const configArg = fs.existsSync(clientConfig) ? 'apps/api/wrangler.client.jsonc' : 'apps/api/wrangler.jsonc';

const isWin = process.platform === 'win32';
const npxBin = isWin ? 'npx.cmd' : 'npx';

console.log('Setting automation_mode = "off" on remote D1 database...');
const res = spawnSync(
  npxBin,
  [
    'wrangler',
    'd1',
    'execute',
    'omniflow-db',
    '--remote',
    '--config',
    configArg,
    '--command',
    "UPDATE tenant_settings SET automation_mode = 'off', dry_run = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
  ],
  { cwd: repoRoot, stdio: 'inherit', shell: isWin }
);

if (res.status !== 0) {
  console.error('Failed to pause automatic replies.');
  process.exit(res.status || 1);
}

console.log('Done. All automatic replies are now paused.');
