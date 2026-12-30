import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pruneBackupFiles } from './lib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

function main(): void {
  const apply = process.argv.includes('--apply');
  const keepIdx = process.argv.indexOf('--keep');
  const keep = keepIdx !== -1 && process.argv[keepIdx + 1] ? Number(process.argv[keepIdx + 1]) : 7;
  const backupsDir = path.join(REPO_ROOT, 'backups');

  const res = pruneBackupFiles({ backupsDir, keep, apply });
  console.log(JSON.stringify(res, null, 2));
}

main();

