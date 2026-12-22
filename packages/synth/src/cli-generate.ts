import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { parseIsoDate } from './dates.js';
import { generateDatasetToDir } from './generator.js';
import { SCENARIO_NAMES, type ScenarioName } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

const cliFlagsSchema = z.object({
  seed: z.coerce.number().int().min(0).max(2_147_483_647).default(42),
  volume: z.coerce.number().int().min(1).max(1_000_000).default(300),
  'gateway-format': z.enum(['a', 'b']).default('a'),
  'as-of': z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'as-of must be YYYY-MM-DD')
    .default('2026-03-31'),
  out: z.string().min(1).default('samples'),
  rates: z.string().min(1).optional(),
});

const ratesOverrideSchema = z.record(
  z.enum(SCENARIO_NAMES),
  z.number().int().min(0).max(10000),
);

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

function assertInsideRepoRoot(targetPath: string, label: string): string {
  const resolved = path.resolve(REPO_ROOT, targetPath);
  const rel = path.relative(REPO_ROOT, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refusing to access ${label} outside repository root: ${resolved}`);
  }
  return resolved;
}

async function main(): Promise<void> {
  const raw = parseArgv(process.argv.slice(2));
  const parsed = cliFlagsSchema.safeParse(raw);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) => `  --${i.path.join('.')}: ${i.message}`)
      .join('\n');
    console.error(`Invalid CLI flags:\n${msg}`);
    process.exit(1);
  }

  const flags = parsed.data;
  parseIsoDate(flags['as-of']);
  const outDir = assertInsideRepoRoot(flags.out, '--out');

  let ratesOverride: Partial<Record<ScenarioName, number>> | undefined;
  if (flags.rates) {
    const ratesPath = assertInsideRepoRoot(flags.rates, '--rates');
    const rawRates = JSON.parse(await readFile(ratesPath, 'utf8')) as unknown;
    ratesOverride = ratesOverrideSchema.parse(rawRates);
  }

  const manifest = await generateDatasetToDir({
    seed: flags.seed,
    volume: flags.volume,
    gatewayFormat: flags['gateway-format'],
    asOf: flags['as-of'],
    outDir,
    ratesOverride,
  });

  console.log(
    JSON.stringify(
      {
        outDir: path.relative(REPO_ROOT, outDir) || '.',
        seed: manifest.seed,
        volume: manifest.volume,
        gatewayFormat: manifest.gatewayFormat,
        asOf: manifest.asOf,
        rowCounts: manifest.rowCounts,
        sha256: manifest.sha256,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

