import type { Transaction } from '../types';

/** Czy zwykła operacja (nie transfer) o tej samej kwocie na tym koncie w ±1 dzień już istnieje. */
export function findLikelyDuplicate(
  txs: Transaction[],
  input: { accountId: string; date: string; amount: number; excludeId?: string },
): Transaction | undefined {
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
  const d = day(input.date);
  return txs.find(
    (t) =>
      !t.deletedAt &&
      t.id !== input.excludeId &&
      t.kind !== 'transfer' &&
      t.accountId === input.accountId &&
      t.amount === input.amount &&
      Math.abs(day(t.date) - d) <= 86400000,
  );
}
