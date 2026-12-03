import { describe, expect, it } from 'vitest';
import { distinctColors } from '../src/lib/palette';
import { findLikelyDuplicate } from '../src/lib/duplicates';
import { writeXlsx } from '../src/lib/xlsxwrite';
import { readXlsx } from '../src/lib/xlsxread';
import { byCategory } from '../src/lib/reports';
import type { Category, Transaction } from '../src/types';

const t = (o: Partial<Transaction>): Transaction => ({ id: Math.random().toString(), kind: 'expense', amount: -1000, description: '', accountId: 'a', currency: 'PLN', date: '2026-11-10', createdAt: '', updatedAt: '', ...o }) as Transaction;

describe('kolory kategorii', () => {
  it('powtórzone kolory dostają różne', () => {
    const out = distinctColors([{ color: '#4a90b8' }, { color: '#4A90B8' }, { color: '#4a90b8' }, { color: '#d9655b' }]);
    expect(new Set(out.map((x) => x.color.toLowerCase())).size).toBe(4);
    expect(out[0].color).toBe('#4a90b8');
  });
  it('byCategory zwraca unikalne kolory dla kategorii o tym samym kolorze', () => {
    const cats = ['a', 'b', 'c'].map((id, i) => ({ id, name: id, kind: 'expense', icon: 'x', color: '#111111', order: i })) as Category[];
    const lines = ['a', 'b', 'c'].map((id, i) => ({ txId: id, date: '2026-11-01', accountId: 'x', kind: 'expense' as const, categoryId: id, amount: 100 * (i + 1), description: '' }));
    const rows = byCategory(lines, cats, 'expense');
    expect(new Set(rows.map((r) => r.color)).size).toBe(3);
  });
});

describe('duplikaty przy ręcznym dodawaniu', () => {
  const txs = [t({ id: 'x1', amount: -4850, date: '2026-11-10' }), t({ id: 'x2', amount: -999, kind: 'transfer' as never }), t({ id: 'x3', amount: -777, deletedAt: '2026-11-11' })];
  it('wykrywa tę samą kwotę w ±1 dzień na tym koncie', () => {
    expect(findLikelyDuplicate(txs, { accountId: 'a', date: '2026-11-11', amount: -4850 })?.id).toBe('x1');
    expect(findLikelyDuplicate(txs, { accountId: 'a', date: '2026-11-13', amount: -4850 })).toBeUndefined();
    expect(findLikelyDuplicate(txs, { accountId: 'b', date: '2026-11-10', amount: -4850 })).toBeUndefined();
  });
  it('pomija usunięte, transfery i edytowaną operację', () => {
    expect(findLikelyDuplicate(txs, { accountId: 'a', date: '2026-11-11', amount: -777 })).toBeUndefined();
    expect(findLikelyDuplicate(txs, { accountId: 'a', date: '2026-11-10', amount: -999 })).toBeUndefined();
    expect(findLikelyDuplicate(txs, { accountId: 'a', date: '2026-11-10', amount: -4850, excludeId: 'x1' })).toBeUndefined();
  });
});

describe('eksport xlsx', () => {
  it('plik da się odczytać z powrotem (polskie znaki, kwoty, nagłówek)', () => {
    const bytes = writeXlsx([
      { name: 'Podsumowanie', rows: [[{ text: 'Żółć & <test>', bold: true }, 'Zażółć'], ['Wydatki', { money: 1234.5 }], [], ['Data', 7]] },
      { name: 'Drugi: arkusz?', rows: [['a']] },
    ]);
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const sheets = readXlsx(buf);
    expect(sheets.map((s) => s.name)).toEqual(['Podsumowanie', 'Drugi  arkusz']);
    const flat = sheets[0].rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c))));
    expect(flat[0][0]).toBe('Żółć & <test>');
    expect(flat[1]).toEqual(['Wydatki', '1234.5']);
    expect(flat[3]).toEqual(['Data', '7']);
  });
});
