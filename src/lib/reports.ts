import { distinctColors } from './palette';
import type { Account, Category, Transaction } from '../types';
import { addMonths, monthKey, startOfMonth } from './dates';
import { balanceMap } from './balances';
import { convert } from './money';
import { normalize } from './text';

export interface ReportCtx {
  defaultCurrency: string;
  rates: Record<string, number>;
}

export interface Filter {
  from?: string;
  to?: string;
  accountIds?: string[];
  categoryIds?: string[];
}

export interface Line {
  txId: string;
  date: string;
  accountId: string;
  kind: 'income' | 'expense';
  categoryId?: string;
  /** Wartość dodatnia w walucie domyślnej (grosze). */
  amount: number;
  counterparty?: string;
  description: string;
}

export interface LinesResult {
  lines: Line[];
  missingRates: string[];
}

/**
 * Zamienia transakcje na „linie” raportowe: tylko przychody i wydatki (bez transferów i korekt),
 * z podziałem na kategorie i przeliczeniem na walutę domyślną.
 */
export function buildLines(txs: Transaction[], accounts: Account[], ctx: ReportCtx, f: Filter = {}): LinesResult {
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const accSet = f.accountIds && f.accountIds.length ? new Set(f.accountIds) : null;
  const catSet = f.categoryIds && f.categoryIds.length ? new Set(f.categoryIds) : null;
  const missing = new Set<string>();
  const lines: Line[] = [];
  for (const t of txs) {
    if (t.deletedAt) continue;
    if (t.kind !== 'income' && t.kind !== 'expense') continue;
    const acc = accountById.get(t.accountId);
    if (!acc) continue;
    if (accSet) {
      if (!accSet.has(t.accountId)) continue;
    } else if (!acc.includeInTotal) continue;
    if (f.from && t.date < f.from) continue;
    if (f.to && t.date > f.to) continue;
    const parts =
      t.splits && t.splits.length
        ? t.splits.map((s) => ({ categoryId: s.categoryId as string | undefined, amount: s.amount }))
        : [{ categoryId: t.categoryId, amount: Math.abs(t.amount) }];
    for (const p of parts) {
      if (catSet && !(p.categoryId && catSet.has(p.categoryId))) continue;
      const signed = t.kind === 'expense' ? -p.amount : p.amount;
      const conv = convert(signed, t.currency, ctx.defaultCurrency, ctx.rates);
      if (conv === null) {
        missing.add(t.currency);
        continue;
      }
      lines.push({
        txId: t.id,
        date: t.date,
        accountId: t.accountId,
        kind: t.kind,
        categoryId: p.categoryId,
        amount: Math.abs(conv),
        counterparty: t.counterparty,
        description: t.description,
      });
    }
  }
  return { lines, missingRates: [...missing] };
}

export interface Summary {
  income: number;
  expense: number;
  balance: number;
}

export function summarize(lines: Line[]): Summary {
  let income = 0;
  let expense = 0;
  for (const l of lines) {
    if (l.kind === 'income') income += l.amount;
    else expense += l.amount;
  }
  return { income, expense, balance: income - expense };
}

export interface CategoryRow {
  categoryId: string | undefined;
  name: string;
  color: string;
  icon: string;
  amount: number;
  share: number;
  children: CategoryRow[];
}

const UNCAT = { name: 'Bez kategorii', color: '#9aa7a4', icon: '❔' };

/** Wydatki (lub przychody) według kategorii, z podkategoriami zsumowanymi w kategorii nadrzędnej. */
export function byCategory(lines: Line[], categories: Category[], kind: 'expense' | 'income' = 'expense'): CategoryRow[] {
  const catById = new Map(categories.map((c) => [c.id, c]));
  const own = new Map<string, number>();
  let total = 0;
  for (const l of lines) {
    if (l.kind !== kind) continue;
    const key = l.categoryId && catById.has(l.categoryId) ? l.categoryId : '';
    own.set(key, (own.get(key) ?? 0) + l.amount);
    total += l.amount;
  }
  const top = new Map<string, CategoryRow>();
  const ensureTop = (id: string): CategoryRow => {
    let row = top.get(id);
    if (!row) {
      const c = id ? catById.get(id) : undefined;
      row = {
        categoryId: id || undefined,
        name: c?.name ?? UNCAT.name,
        color: c?.color ?? UNCAT.color,
        icon: c?.icon ?? UNCAT.icon,
        amount: 0,
        share: 0,
        children: [],
      };
      top.set(id, row);
    }
    return row;
  };
  for (const [id, amount] of own) {
    const c = id ? catById.get(id) : undefined;
    if (c?.parentId && catById.has(c.parentId)) {
      const parent = ensureTop(c.parentId);
      parent.amount += amount;
      parent.children.push({
        categoryId: c.id,
        name: c.name,
        color: c.color,
        icon: c.icon,
        amount,
        share: total ? amount / total : 0,
        children: [],
      });
    } else {
      ensureTop(id).amount += amount;
    }
  }
  const rows = [...top.values()];
  for (const r of rows) {
    r.share = total ? r.amount / total : 0;
    r.children.sort((a, b) => b.amount - a.amount);
  }
  rows.sort((a, b) => b.amount - a.amount);
  // „Bez kategorii” zostaje szare; pozostałe wycinki dostają różne kolory
  const uncat = rows.filter((x) => !x.categoryId);
  const coloured = distinctColors(rows.filter((x) => x.categoryId), uncat.map((x) => x.color));
  const byId = new Map(coloured.map((x) => [x.categoryId, x]));
  return rows.map((x) => (x.categoryId ? byId.get(x.categoryId)! : x));
}

export interface MonthRow {
  month: string;
  income: number;
  expense: number;
  balance: number;
}

/** Przychody i wydatki w kolejnych miesiącach, od `fromMonth` do `toMonth` włącznie (RRRR-MM). */
export function monthlySeries(lines: Line[], fromMonth: string, toMonth: string): MonthRow[] {
  const rows = new Map<string, MonthRow>();
  let cur = `${fromMonth}-01`;
  const last = `${toMonth}-01`;
  while (cur <= last) {
    const k = monthKey(cur);
    rows.set(k, { month: k, income: 0, expense: 0, balance: 0 });
    cur = addMonths(cur, 1);
  }
  for (const l of lines) {
    const r = rows.get(monthKey(l.date));
    if (!r) continue;
    if (l.kind === 'income') r.income += l.amount;
    else r.expense += l.amount;
  }
  for (const r of rows.values()) r.balance = r.income - r.expense;
  return [...rows.values()];
}

export interface MerchantRow {
  name: string;
  amount: number;
  count: number;
}

/** Wydatki według sklepów/odbiorców. Grupowanie po znormalizowanej nazwie kontrahenta (lub opisie). */
export function byMerchant(lines: Line[]): MerchantRow[] {
  const map = new Map<string, MerchantRow>();
  for (const l of lines) {
    if (l.kind !== 'expense') continue;
    const label = (l.counterparty || l.description || 'Brak nazwy').trim();
    const key = normalize(label) || 'brak nazwy';
    const row = map.get(key) ?? { name: label, amount: 0, count: 0 };
    row.amount += l.amount;
    row.count += 1;
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount);
}

export function topExpenses(lines: Line[], n = 10): Line[] {
  return lines
    .filter((l) => l.kind === 'expense')
    .sort((a, b) => b.amount - a.amount)
    .slice(0, n);
}

export interface BalancePoint {
  month: string;
  balance: number;
  /** Dzień, na który policzono saldo (koniec miesiąca, a dla bieżącego miesiąca – dzisiaj). */
  asOf: string;
}

/** Saldo rachunku na koniec każdego miesiąca z zakresu. */
export function balanceHistory(
  account: Account,
  txs: Transaction[],
  fromMonth: string,
  toMonth: string,
  today?: string,
): BalancePoint[] {
  const out: BalancePoint[] = [];
  let cur = `${fromMonth}-01`;
  const last = `${toMonth}-01`;
  while (cur <= last) {
    const monthEnd = new Date(Date.UTC(+cur.slice(0, 4), +cur.slice(5, 7), 0)).toISOString().slice(0, 10);
    const end = today && today < monthEnd ? today : monthEnd;
    out.push({ month: monthKey(cur), balance: balanceMap([account], txs, end).get(account.id) ?? 0, asOf: end });
    cur = addMonths(cur, 1);
  }
  return out;
}

export function lastMonths(today: string, n: number): { from: string; to: string } {
  const to = monthKey(today);
  const from = monthKey(addMonths(startOfMonth(today), -(n - 1)));
  return { from, to };
}
