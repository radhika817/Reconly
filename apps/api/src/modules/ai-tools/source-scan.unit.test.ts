import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const AI_TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SQL_WRITE_RE = /\b(INSERT\s+INTO|UPDATE\s+\w+|DELETE\s+FROM|TRUNCATE\b)/gi;

describe('ai-tools module read-only source guard', () => {
  it('contains no SQL write statements except INSERT INTO ai_tool_calls in ai-tools.repo.ts', () => {
    const files = fs
      .readdirSync(AI_TOOLS_DIR)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));

    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    let foundToolCallInsert = false;

    for (const file of files) {
      const content = fs.readFileSync(path.join(AI_TOOLS_DIR, file), 'utf8');
      const matches = content.match(SQL_WRITE_RE) ?? [];
      for (const match of matches) {
        if (file === 'ai-tools.repo.ts' && /^INSERT\s+INTO$/i.test(match)) {
          // Verify the full INSERT INTO target is ai_tool_calls
          const insertTargets = [...content.matchAll(/INSERT\s+INTO\s+([a-z_]+)/gi)].map(
            (m) => m[1],
          );
          if (insertTargets.every((t) => t === 'ai_tool_calls')) {
            foundToolCallInsert = true;
            continue;
          }
        }
        violations.push(`${file}: ${match}`);
      }
    }

    expect(foundToolCallInsert).toBe(true);
    expect(violations).toEqual([]);
  });
});

