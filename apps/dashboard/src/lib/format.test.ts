import { describe, it, expect } from 'vitest';
import { formatCost, formatMs, formatNumber, formatPercent, formatRelative } from './format';

describe('format helpers', () => {
  it('formats cost with sensible precision and null as a dash', () => {
    expect(formatCost(null)).toBe('—');
    expect(formatCost(0)).toBe('$0');
    expect(formatCost(0.00042)).toBe('$0.000420');
    expect(formatCost(0.0042)).toBe('$0.0042');
    expect(formatCost(12.345)).toBe('$12.35');
    expect(formatCost(2500)).toBe('$2.5k');
  });
  it('formats durations', () => {
    expect(formatMs(null)).toBe('—');
    expect(formatMs(840)).toBe('840 ms');
    expect(formatMs(1234)).toBe('1.23 s');
    expect(formatMs(75_000)).toBe('1m 15s');
  });
  it('formats counts and percentages', () => {
    expect(formatNumber(950)).toBe('950');
    expect(formatNumber(1234)).toBe('1.2k');
    expect(formatNumber(2_500_000)).toBe('2.5M');
    expect(formatPercent(0.034)).toBe('3.4%');
    expect(formatPercent(0.5)).toBe('50%');
  });
  it('formats relative times', () => {
    expect(formatRelative(1000, 1000)).toBe('just now');
    expect(formatRelative(0, 90_000)).toBe('2m ago');
    expect(formatRelative(0, 3 * 86_400_000)).toBe('3d ago');
  });
});
