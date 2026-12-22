import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { verifyDatasetDir } from './verifier.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

const flagsSchema = z.object({
  dir: z.string().min(1).default('samples'),
});

function parseArgv(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const key = arg.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for flag --${key}`);
    }
    out[key] = val;
    i += 1;
  }
  return out;
}

async function main(): Promise<void> {
  const parsed = flagsSchema.parse(parseArgv(process.argv.slice(2)));
  const resolvedDir = path.resolve(REPO_ROOT, parsed.dir);
  const rel = path.relative(REPO_ROOT, resolvedDir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refusing to verify directory outside repository root: ${resolvedDir}`);
  }

  const result = await verifyDatasetDir(resolvedDir);
  if (!result.ok) {
    console.error(`Verification failed for ${rel || '.'} (${result.errors.length} errors):`);
    for (const err of result.errors.slice(0, 50)) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `Verified ${rel || '.'}: gateway=${result.checkedRows.gateway}, bank=${result.checkedRows.bank}, groundTruth=${result.checkedRows.groundTruth}`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

