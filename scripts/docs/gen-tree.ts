import fs from 'node:fs';
import path from 'node:path';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'dist',
  'coverage',
  '.storage',
  'backups',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.artifacts',
  '.report',
  'generated',
  'results',
]);

const IGNORED_FILES = new Set(['.env', '.env.prod', '.DS_Store', 'Thumbs.db']);

export function generateRepoTree(rootDir: string, maxDepth = 3): string {
  const lines: string[] = ['reconly/'];

  function walk(dir: string, prefix: string, depth: number): void {
    if (depth > maxDepth) return;
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => {
        if (e.isDirectory()) return !IGNORED_DIRS.has(e.name);
        return !IGNORED_FILES.has(e.name);
      })
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const isLast = i === entries.length - 1;
      const connector = isLast ? '└── ' : '├── ';
      const nextPrefix = prefix + (isLast ? '    ' : '│   ');
      const label = entry.isDirectory() ? `${entry.name}/` : entry.name;
      lines.push(`${prefix}${connector}${label}`);
      if (entry.isDirectory() && depth < maxDepth) {
        walk(path.join(dir, entry.name), nextPrefix, depth + 1);
      }
    }
  }

  walk(rootDir, '', 1);
  return ['```text', ...lines, '```'].join('\n');
}

