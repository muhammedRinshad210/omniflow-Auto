import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const backupsDir = path.join(repoRoot, 'backups');
fs.mkdirSync(backupsDir, { recursive: true });

const clientConfig = path.join(repoRoot, 'apps', 'api', 'wrangler.client.jsonc');
const configArg = fs.existsSync(clientConfig) ? 'apps/api/wrangler.client.jsonc' : 'apps/api/wrangler.jsonc';

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outFile = path.join('backups', `omniflow-backup-${stamp}.sql`);

const isWin = process.platform === 'win32';
const npxBin = isWin ? 'npx.cmd' : 'npx';

console.log(`Exporting remote D1 database omniflow-db to ${outFile}...`);
const res = spawnSync(
  npxBin,
  ['wrangler', 'd1', 'export', 'omniflow-db', '--remote', '--config', configArg, '--output', outFile],
  { cwd: repoRoot, stdio: 'inherit', shell: isWin }
);

if (res.status !== 0) {
  console.error('Backup failed.');
  process.exit(res.status || 1);
}

console.log(`\nBackup saved: ${outFile}`);
console.log(
  `To restore later, run:\n  npx wrangler d1 execute omniflow-db --remote --config ${configArg} --file ${outFile}`
);
