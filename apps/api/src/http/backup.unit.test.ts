import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  formatBackupTimestamp,
  pruneBackupFiles,
  validateRestoreTargetDbName,
} from './backup-helpers.js';

describe('backup helpers unit tests', () => {
  it('validates restore target database names and refuses non-_test targets', () => {
    expect(validateRestoreTargetDbName('reconly_restore_ab12_test')).toBe(
      'reconly_restore_ab12_test',
    );
    expect(() => validateRestoreTargetDbName('reconly')).toThrow(/_test/);
    expect(() => validateRestoreTargetDbName('reconly_restore_prod')).toThrow(/_test/);
    expect(() => validateRestoreTargetDbName('reconly_test')).toThrow(/reconly_restore_/);
  });

  it('formats UTC timestamps deterministically', () => {
    expect(formatBackupTimestamp(new Date('2026-03-31T03:15:09Z'))).toBe('20260331-031509');
  });

  it('pruneBackupFiles defaults to dry-run and deletes only older dumps/sidecars when apply=true', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'reconly-prune-'));
    try {
      for (let i = 1; i <= 4; i++) {
        const dump = path.join(dir, `reconly-dev-2026030${i}-000000.dump`);
        const json = path.join(dir, `reconly-dev-2026030${i}-000000.json`);
        writeFileSync(dump, `dump-${i}`);
        writeFileSync(json, `{"i":${i}}`);
        const t = new Date(2026, 2, i, 0, 0, 0);
        utimesSync(dump, t, t);
      }
      const dry = pruneBackupFiles({ backupsDir: dir, keep: 2, apply: false });
      expect(dry.dryRun).toBe(true);
      expect(dry.kept).toHaveLength(2);
      expect(dry.removed).toHaveLength(4); // 2 dumps + 2 sidecars

      const applied = pruneBackupFiles({ backupsDir: dir, keep: 2, apply: true });
      expect(applied.dryRun).toBe(false);
      expect(applied.removed).toHaveLength(4);

      const after = pruneBackupFiles({ backupsDir: dir, keep: 2, apply: false });
      expect(after.removed).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

