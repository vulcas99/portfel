import { describe, expect, it } from 'vitest';
import { parseAmount, formatMoney } from '../src/lib/money';
import { formatDayHeader, parseDate, periodRange, previousRange } from '../src/lib/dates';
import { similarity } from '../src/lib/text';
import { findRule } from '../src/lib/rules';
import { DEFAULT_RULES } from '../src/lib/seed';

describe('parseAmount', () => {
  it.each([
    ['1 234,56', 123456],
    ['1.234,56', 123456],
    ['1,234.56', 123456],
    ['-12,50', -1250],
    ['−12,50 zł', -1250],
    ['(12,50)', -1250],
    ['12,50-', -1250],
    ['+6 500,00', 650000],
    ['0,5', 50],
    ['1.234', 123400],
    ['12.5', 1250],
    ['-1 234,56 PLN', -123456],
    ['1 234,56', 123456],
    ['100', 10000],
  ])('%s -> %d', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it('zwraca null dla śmieci', () => {
    expect(parseAmount('abc')).toBeNull();
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('--')).toBeNull();
  });

  it('nie gubi groszy przy liczbach zmiennoprzecinkowych', () => {
    expect(parseAmount(0.1 + 0.2)).toBe(30);
    expect(parseAmount('19,99')).toBe(1999);
    expect(parseAmount('1.005')).toBe(100500);
  });
});

describe('formatMoney', () => {
  it('formatuje po polsku', () => {
    expect(formatMoney(123456, 'PLN').replace(/\s/g, ' ')).toMatch(/1\s234,56/);
    expect(formatMoney(-500, 'PLN')).toMatch(/^−/);
  });
});

describe('parseDate', () => {
  it('rozpoznaje formaty bankowe, dzień przed miesiącem', () => {
    expect(parseDate('2026-11-05')).toBe('2026-11-05');
    expect(parseDate('05.11.2026')).toBe('2026-11-05');
    expect(parseDate('5/11/2026')).toBe('2026-11-05');
    expect(parseDate('20261105')).toBe('2026-11-05');
    expect(parseDate('2026-11-05 14:30:00')).toBe('2026-11-05');
    expect(parseDate('31.02.2026')).toBeNull();
    expect(parseDate('xx')).toBeNull();
  });
});

describe('okresy', () => {
  it('porównuje bieżący miesiąc z tym samym fragmentem poprzedniego', () => {
    const today = '2026-11-16';
    const r = periodRange('month', today);
    expect(r).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(previousRange(r, today)).toEqual({ from: '2026-10-01', to: '2026-10-16' });
  });
  it('tydzień zaczyna się w poniedziałek', () => {
    expect(periodRange('week', '2026-11-16')).toEqual({ from: '2026-11-16', to: '2026-11-22' });
    expect(periodRange('week', '2026-11-15')).toEqual({ from: '2026-11-09', to: '2026-11-15' });
  });
});

describe('similarity', () => {
  it('rozpoznaje ten sam sklep w różnych zapisach', () => {
    expect(similarity('Biedronka', 'JMP S.A. BIEDRONKA 1234 WARSZAWA')).toBeGreaterThanOrEqual(0.8);
    expect(similarity('Biedronka', 'Lidl Sp. z o.o.')).toBeLessThan(0.3);
  });
});

describe('reguły kategoryzacji', () => {
  it('przypisuje Biedronkę do żywności, ignorując wielkość liter i znaki', () => {
    const r = findRule(DEFAULT_RULES, { description: 'JMP S.A. BIEDRONKA 1234', amount: -1000 });
    expect(r?.categoryId).toBe('c-food');
    expect(findRule(DEFAULT_RULES, { description: 'Żabka Z123', amount: -500 })?.categoryId).toBe('c-food');
  });
  it('respektuje kierunek i priorytet', () => {
    expect(findRule(DEFAULT_RULES, { description: 'Wynagrodzenie za listopad', amount: 650000 })?.categoryId).toBe('i-salary');
    expect(findRule(DEFAULT_RULES, { description: 'Wynagrodzenie', amount: -100 })).toBeUndefined();
  });
});

describe('nagłówki dni', () => {
  it('odmienia miesiące i pomija bieżący rok', () => {
    expect(formatDayHeader('2026-11-15', '2026-11-17')).toBe('Niedziela, 15 listopada');
    expect(formatDayHeader('2026-11-17', '2026-11-17')).toBe('Dzisiaj');
    expect(formatDayHeader('2025-03-02', '2026-11-17')).toBe('Niedziela, 2 marca 2025');
  });
});
