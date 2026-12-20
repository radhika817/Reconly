import { describe, expect, it } from 'vitest';
import { getOutcomeMeta, OUTCOME_META, RECONCILIATION_OUTCOMES } from './outcomes';

describe('RECONCILIATION_OUTCOMES mapping', () => {
  it('maps every reconciliation outcome to a non-empty label and valid badge variant', () => {
    const validVariants = new Set(['success', 'warning', 'danger', 'info', 'neutral']);

    expect(Object.keys(OUTCOME_META)).toHaveLength(RECONCILIATION_OUTCOMES.length);

    for (const outcome of RECONCILIATION_OUTCOMES) {
      const meta = getOutcomeMeta(outcome);
      expect(meta.label.trim().length).toBeGreaterThan(0);
      expect(validVariants.has(meta.variant)).toBe(true);
    }
  });
});

