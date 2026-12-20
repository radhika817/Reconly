import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Money } from './Money';

describe('Money', () => {
  it('formats positive minor units using formatMinorUnits with tabular-nums', () => {
    render(<Money amountMinor="100050" currency="INR" locale="en-IN" />);
    const el = screen.getByText('₹1,000.50');
    expect(el).toBeInTheDocument();
    expect(el).toHaveClass('tabular-nums');
    expect(el).not.toHaveClass('text-danger');
  });

  it('displays negative differences with typographic minus sign and danger text colour', () => {
    render(<Money amountMinor="-2500" currency="INR" locale="en-IN" />);
    const el = screen.getByText('−₹25.00');
    expect(el).toBeInTheDocument();
    expect(el).toHaveClass('text-danger');
    expect(el).toHaveClass('tabular-nums');
  });
});

