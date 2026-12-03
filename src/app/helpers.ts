import { PALETTE_COLORS } from '../lib/palette';
import { useCallback, useState } from 'react';
import type { Category, Transaction } from '../types';

export function lsGet<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function lsSet(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* tryb prywatny / brak miejsca – ustawienie po prostu nie zostanie zapamiętane */
  }
}

export function useLocalState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => lsGet(key, initial));
  const set = useCallback(
    (v: T) => {
      setValue(v);
      lsSet(key, v);
    },
    [key],
  );
  return [value, set];
}

export function catPath(cat: Category | undefined, byId: Map<string, Category>): string {
  if (!cat) return 'Bez kategorii';
  const parent = cat.parentId ? byId.get(cat.parentId) : undefined;
  return parent ? `${parent.name} › ${cat.name}` : cat.name;
}

export function txTitle(t: Transaction): string {
  return t.counterparty?.trim() || t.description?.trim() || (t.kind === 'transfer' ? 'Transfer' : 'Operacja');
}

export const KIND_LABELS: Record<Transaction['kind'], string> = {
  income: 'Przychód',
  expense: 'Wydatek',
  transfer: 'Transfer',
  adjustment: 'Korekta salda',
};

export const COMMON_CURRENCIES = ['PLN', 'EUR', 'USD', 'GBP', 'CHF', 'CZK', 'NOK', 'SEK', 'DKK', 'UAH'];

export const SWATCHES = PALETTE_COLORS;

export function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (n === 1) return one;
  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return few;
  return many;
}
