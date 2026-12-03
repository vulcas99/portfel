import type { Account, Transaction } from '../types';
import { convert } from './money';

/** Saldo rachunku = saldo początkowe + operacje (bez kosza) od daty rozpoczęcia ewidencji. */
export function balanceMap(accounts: Account[], txs: Transaction[], asOf?: string): Map<string, number> {
  const map = new Map<string, number>();
  const byId = new Map<string, Account>();
  for (const a of accounts) {
    map.set(a.id, a.openingBalance);
    byId.set(a.id, a);
  }
  for (const t of txs) {
    if (t.deletedAt) continue;
    const a = byId.get(t.accountId);
    if (!a) continue;
    if (t.date < a.startDate) continue;
    if (asOf && t.date > asOf) continue;
    map.set(a.id, (map.get(a.id) ?? 0) + t.amount);
  }
  return map;
}

export interface TotalResult {
  total: number;
  /** Waluty, dla których brakuje kursu – ich salda nie weszły do sumy. */
  missingRates: string[];
}

export function totalBalance(
  accounts: Account[],
  balances: Map<string, number>,
  defaultCurrency: string,
  rates: Record<string, number>,
): TotalResult {
  let total = 0;
  const missing = new Set<string>();
  for (const a of accounts) {
    if (!a.includeInTotal) continue;
    const bal = balances.get(a.id) ?? 0;
    const conv = convert(bal, a.currency, defaultCurrency, rates);
    if (conv === null) missing.add(a.currency);
    else total += conv;
  }
  return { total, missingRates: [...missing] };
}
