import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, DEFAULT_SETTINGS } from '../lib/db';
import { balanceMap } from '../lib/balances';
import type { Account, Category, Rule, Settings, Transaction } from '../types';
import type { ReportCtx } from '../lib/reports';

interface DataValue {
  settings: Settings;
  accounts: Account[];
  activeAccounts: Account[];
  categories: Category[];
  rules: Rule[];
  /** Wszystkie operacje łącznie z koszem. */
  allTxs: Transaction[];
  /** Operacje poza koszem. */
  txs: Transaction[];
  balances: Map<string, number>;
  accountById: Map<string, Account>;
  catById: Map<string, Category>;
  ctx: ReportCtx;
}

const Ctx = createContext<DataValue | null>(null);

export function useData(): DataValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useData poza DataProvider');
  return v;
}

export function DataProvider({ children }: { children: ReactNode }) {
  const settings = useLiveQuery(() => db.settings.get('main'), []);
  const accounts = useLiveQuery(() => db.accounts.orderBy('order').toArray(), []);
  const categories = useLiveQuery(() => db.categories.orderBy('order').toArray(), []);
  const rules = useLiveQuery(() => db.rules.orderBy('priority').toArray(), []);
  const allTxs = useLiveQuery(() => db.transactions.toArray(), []);

  const value = useMemo<DataValue | null>(() => {
    if (!settings || !accounts || !categories || !rules || !allTxs) return null;
    const txs = allTxs.filter((t) => !t.deletedAt);
    return {
      settings: { ...DEFAULT_SETTINGS, ...settings },
      accounts,
      activeAccounts: accounts.filter((a) => !a.archived),
      categories,
      rules,
      allTxs,
      txs,
      balances: balanceMap(accounts, txs),
      accountById: new Map(accounts.map((a) => [a.id, a])),
      catById: new Map(categories.map((c) => [c.id, c])),
      ctx: { defaultCurrency: settings.defaultCurrency, rates: settings.rates ?? {} },
    };
  }, [settings, accounts, categories, rules, allTxs]);

  if (!value) return <div className="loading">Wczytuję dane…</div>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
