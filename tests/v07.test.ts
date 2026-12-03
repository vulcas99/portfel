import { describe, expect, it } from 'vitest';
import { suggestFromHistory } from '../src/app/TxForm';
import type { Transaction } from '../src/types';

const tx = (o: Partial<Transaction>): Transaction =>
  ({ id: Math.random().toString(), kind: 'expense', amount: -1000, description: '', accountId: 'a', currency: 'PLN', date: '2026-11-01', createdAt: '', updatedAt: '', ...o }) as Transaction;

describe('suggestFromHistory', () => {
  const txs = [
    tx({ counterparty: 'Biedronka', categoryId: 'food' }),
    tx({ counterparty: 'Biedronka', categoryId: 'food' }),
    tx({ counterparty: 'Biedronka', categoryId: 'home' }),
    tx({ description: 'Paliwo Orlen', categoryId: 'car' }),
    tx({ counterparty: 'Firma', amount: 5000, kind: 'income', categoryId: 'salary' }),
    tx({ counterparty: 'Lidl', categoryId: 'food', deletedAt: '2026-11-02' }),
  ];
  it('wybiera najczęstszą kategorię dla kontrahenta', () => {
    expect(suggestFromHistory(txs, 'expense', '', 'biedronka')).toBe('food');
  });
  it('dopasowuje po opisie', () => {
    expect(suggestFromHistory(txs, 'expense', 'paliwo', '')).toBe('car');
  });
  it('rozróżnia przychody i wydatki', () => {
    expect(suggestFromHistory(txs, 'income', '', 'Firma')).toBe('salary');
    expect(suggestFromHistory(txs, 'expense', '', 'Firma')).toBeUndefined();
  });
  it('ignoruje usunięte i zbyt krótkie wpisy', () => {
    expect(suggestFromHistory(txs, 'expense', '', 'Lidl')).toBeUndefined();
    expect(suggestFromHistory(txs, 'expense', 'ab', 'b')).toBeUndefined();
  });
});

import { balanceHistory } from '../src/lib/reports';
import type { Account } from '../src/types';

describe('balanceHistory', () => {
  const acc = { id: 'a', name: 'A', currency: 'PLN', openingBalance: 100000, startDate: '2026-01-01', archived: false, includeInTotal: true, order: 1, type: 'osobisty', createdAt: 'x' } as unknown as Account;
  const txs = [
    tx({ accountId: 'a', date: '2026-10-15', amount: -10000 }),
    tx({ accountId: 'a', date: '2026-11-10', amount: -5000 }),
    tx({ accountId: 'a', date: '2026-11-28', amount: -20000 }),
  ];
  it('liczy koniec miesiąca, a dla bieżącego miesiąca – dzień dzisiejszy', () => {
    const pts = balanceHistory(acc, txs, '2026-10', '2026-11', '2026-11-25');
    expect(pts.map((p) => p.asOf)).toEqual(['2026-10-31', '2026-11-25']);
    expect(pts[0].balance).toBe(90000);
    expect(pts[1].balance).toBe(85000);
  });
  it('bez parametru today liczy do końca miesiąca', () => {
    expect(balanceHistory(acc, txs, '2026-11', '2026-11')[0].balance).toBe(65000);
  });
});
