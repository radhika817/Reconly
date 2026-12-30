import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface BackupSidecar {
  version: 1;
  database: string;
  createdAt: string;
  method: string;
  dumpFile: string;
  sizeBytes: number;
  sha256: string;
  migrations: string[];
  tableRowCounts: Record<string, number>;
  storageArchive?: {
    file: string;
    sizeBytes: number;
    sha256: string;
  };
}

export function validateRestoreTargetDbName(name: string): string {
  if (!/^reconly_restore_[a-z0-9_]+_test$/.test(name)) {
    throw new Error(
      `Refusing restore target "${name}": must match ^reconly_restore_[a-z0-9_]+_test$`,
    );
  }
  return name;
}

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function formatBackupTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

export interface PruneResult {
  kept: string[];
  removed: string[];
  dryRun: boolean;
}

export function pruneBackupFiles(opts: {
  backupsDir: string;
  keep: number;
  apply: boolean;
}): PruneResult {
  if (opts.keep < 1) {
    throw new Error('keep must be >= 1');
  }
  if (!fs.existsSync(opts.backupsDir)) {
    return { kept: [], removed: [], dryRun: !opts.apply };
  }

  const dumps = fs
    .readdirSync(opts.backupsDir)
    .filter((f) => f.endsWith('.dump'))
    .map((f) => ({
      name: f,
      mtimeMs: fs.statSync(path.join(opts.backupsDir, f)).mtimeMs,
    }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

  const kept = dumps.slice(0, opts.keep).map((d) => d.name);
  const toRemoveDumps = dumps.slice(opts.keep).map((d) => d.name);
  const removed: string[] = [];

  for (const dumpName of toRemoveDumps) {
    const stem = dumpName.slice(0, -'.dump'.length);
    const candidates = [
      dumpName,
      `${stem}.json`,
      `${stem}-storage.tar.gz`,
    ];
    for (const rel of candidates) {
      const target = path.resolve(opts.backupsDir, rel);
      const safeRel = path.relative(path.resolve(opts.backupsDir), target);
      if (safeRel.startsWith('..') || path.isAbsolute(safeRel)) {
        throw new Error(`Unsafe prune path: ${target}`);
      }
      if (fs.existsSync(target)) {
        removed.push(rel);
        if (opts.apply) {
          fs.unlinkSync(target);
        }
      }
    }
  }

  return { kept, removed, dryRun: !opts.apply };
}

