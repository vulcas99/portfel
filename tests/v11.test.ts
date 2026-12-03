import { describe, expect, it } from 'vitest';
import { balanceMap, totalBalance } from '../src/lib/balances';
import type { Account, Transaction } from '../src/types';

const acc = (o: Partial<Account>): Account => ({ id: 'x', name: 'x', type: 'osobisty', currency: 'PLN', openingBalance: 0, startDate: '2020-01-01', includeInTotal: true, ...o }) as Account;
const tx = (o: Partial<Transaction>): Transaction => ({ id: Math.random().toString(), kind: 'transfer', amount: 0, description: '', accountId: 'erste', currency: 'PLN', date: '2026-11-10', createdAt: '', updatedAt: '', ...o }) as Transaction;

describe('skarbonki', () => {
  const accounts = [
    acc({ id: 'erste', name: 'Erste', openingBalance: 850000 }),
    acc({ id: 'wakacje', name: 'Wakacje', type: 'skarbonka', parentId: 'erste', goalAmount: 500000 }),
  ];
  const txs = [
    tx({ accountId: 'erste', amount: -50000, transferId: 't1' }),
    tx({ accountId: 'wakacje', amount: 50000, transferId: 't1' }),
  ];
  it('wpłata przesuwa środki z rachunku na skarbonkę', () => {
    const b = balanceMap(accounts, txs);
    expect(b.get('erste')).toBe(800000);
    expect(b.get('wakacje')).toBe(50000);
  });
  it('suma wszystkich kont się nie zmienia', () => {
    const before = totalBalance(accounts, balanceMap(accounts, []), 'PLN', {}).total;
    const after = totalBalance(accounts, balanceMap(accounts, txs), 'PLN', {}).total;
    expect(after).toBe(before);
  });
});
