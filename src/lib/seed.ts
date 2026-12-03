import { db, DEFAULT_SETTINGS } from './db';
import { addDays, addMonths, startOfMonth, todayISO } from './dates';
import { uid } from './ids';
import type { Account, Category, Rule, Transaction } from '../types';

export const UNCATEGORIZED_LABEL = 'Bez kategorii';

export const DEFAULT_CATEGORIES: Category[] = [
  { id: 'c-food', name: 'Żywność', kind: 'expense', icon: '🛒', color: '#3f9d6b', order: 1 },
  { id: 'c-home', name: 'Mieszkanie', kind: 'expense', icon: '🏠', color: '#6b7fd7', order: 2 },
  { id: 'c-bills', name: 'Rachunki i opłaty', kind: 'expense', icon: '🧾', color: '#d9a441', order: 3 },
  { id: 'c-transport', name: 'Transport', kind: 'expense', icon: '🚗', color: '#4a90b8', order: 4 },
  { id: 'c-fuel', name: 'Paliwo', kind: 'expense', icon: '⛽', color: '#4a90b8', order: 5, parentId: 'c-transport' },
  { id: 'c-public', name: 'Komunikacja miejska', kind: 'expense', icon: '🚌', color: '#4a90b8', order: 6, parentId: 'c-transport' },
  { id: 'c-health', name: 'Zdrowie', kind: 'expense', icon: '💊', color: '#d9655b', order: 7 },
  { id: 'c-kids', name: 'Dzieci', kind: 'expense', icon: '🧸', color: '#b86bb5', order: 8 },
  { id: 'c-edu', name: 'Edukacja', kind: 'expense', icon: '🎓', color: '#5aa6a0', order: 9 },
  { id: 'c-fun', name: 'Rozrywka', kind: 'expense', icon: '🎬', color: '#e0834a', order: 10 },
  { id: 'c-clothes', name: 'Odzież i obuwie', kind: 'expense', icon: '👕', color: '#8a7bc4', order: 11 },
  { id: 'c-vacation', name: 'Wakacje', kind: 'expense', icon: '🏖️', color: '#3cb4c4', order: 12 },
  { id: 'c-fees', name: 'Opłaty bankowe', kind: 'expense', icon: '🏦', color: '#8b949e', order: 13 },
  { id: 'c-other', name: 'Pozostałe wydatki', kind: 'expense', icon: '📦', color: '#94a3a0', order: 14 },
  { id: 'i-salary', name: 'Wynagrodzenie', kind: 'income', icon: '💼', color: '#2f9e74', order: 20 },
  { id: 'i-other', name: 'Inne przychody', kind: 'income', icon: '💰', color: '#5fb38e', order: 21 },
];

function rule(
  n: number,
  name: string,
  pattern: string,
  categoryId: string,
  direction: Rule['direction'] = 'expense',
): Rule {
  return {
    id: `r-${n}`,
    name,
    field: 'any',
    matchType: 'contains',
    pattern,
    categoryId,
    priority: n * 10,
    direction,
    active: true,
  };
}

export const DEFAULT_RULES: Rule[] = [
  rule(1, 'Biedronka', 'biedronka', 'c-food'),
  rule(2, 'Lidl', 'lidl', 'c-food'),
  rule(3, 'Żabka', 'zabka', 'c-food'),
  rule(4, 'Kaufland', 'kaufland', 'c-food'),
  rule(5, 'Dino', 'dino', 'c-food'),
  rule(6, 'Carrefour', 'carrefour', 'c-food'),
  rule(7, 'Orlen', 'orlen', 'c-fuel'),
  rule(8, 'Shell', 'shell', 'c-fuel'),
  rule(9, 'Circle K', 'circle k', 'c-fuel'),
  rule(10, 'Uber', 'uber', 'c-public'),
  rule(11, 'Bolt', 'bolt', 'c-public'),
  rule(12, 'Netflix', 'netflix', 'c-fun'),
  rule(13, 'Spotify', 'spotify', 'c-fun'),
  rule(14, 'Apteka', 'apteka', 'c-health'),
  rule(15, 'Prowizja bankowa', 'prowizja', 'c-fees'),
  rule(16, 'Wynagrodzenie', 'wynagrodzenie', 'i-salary', 'income'),
];

/** Pierwsze uruchomienie: ustawienia, kategorie i przykładowe reguły. */
export async function ensureSeed(): Promise<void> {
  await db.transaction('rw', db.settings, db.categories, db.rules, async () => {
    if (!(await db.settings.get('main'))) await db.settings.put({ ...DEFAULT_SETTINGS });
    if ((await db.categories.count()) === 0 && (await db.settings.get('main'))) {
      const seeded = await db.settings.get('seeded');
      if (!seeded) {
        await db.categories.bulkPut(DEFAULT_CATEGORIES);
        await db.rules.bulkPut(DEFAULT_RULES);
        await db.settings.put({ ...DEFAULT_SETTINGS, id: 'seeded' as 'main' });
      }
    }
  });
}

/** Dane demonstracyjne: dwa rachunki i kilka miesięcy operacji. */
export async function loadDemoData(user = 'Ja'): Promise<void> {
  const now = new Date().toISOString();
  const today = todayISO();
  const accounts: Account[] = [
    {
      id: uid(),
      name: 'PKO – konto osobiste (demo)',
      type: 'osobisty',
      currency: 'PLN',
      openingBalance: 1_850_000,
      startDate: addMonths(startOfMonth(today), -3),
      archived: false,
      includeInTotal: true,
      order: 1,
      createdAt: now,
    },
    {
      id: uid(),
      name: 'Revolut (demo)',
      type: 'osobisty',
      currency: 'PLN',
      openingBalance: 320_000,
      startDate: addMonths(startOfMonth(today), -3),
      archived: false,
      includeInTotal: true,
      order: 2,
      createdAt: now,
    },
  ];
  const [pko, rev] = accounts;
  const txs: Transaction[] = [];
  const add = (
    accountId: string,
    date: string,
    amount: number,
    categoryId: string | undefined,
    description: string,
    counterparty?: string,
  ) => {
    txs.push({
      id: uid(),
      accountId,
      date,
      amount,
      currency: 'PLN',
      kind: amount >= 0 ? 'income' : 'expense',
      categoryId,
      description,
      counterparty,
      source: 'manual',
      createdAt: now,
      updatedAt: now,
      updatedBy: user,
    });
  };
  const m0 = startOfMonth(today);
  for (let back = 3; back >= 0; back--) {
    const ms = addMonths(m0, -back);
    const d = (n: number) => {
      const x = addDays(ms, n - 1);
      return x > today ? today : x;
    };
    add(pko.id, d(10), 650_000, 'i-salary', 'Wynagrodzenie', 'Pracodawca Sp. z o.o.');
    add(pko.id, d(2), -180_000, 'c-home', 'Czynsz i media', 'Spółdzielnia Mieszkaniowa');
    add(pko.id, d(3), -34_900, 'c-bills', 'Internet i telefon', 'Orange Polska');
    add(pko.id, d(4), -13_547, 'c-food', 'Zakupy', 'JMP S.A. BIEDRONKA');
    add(pko.id, d(8), -21_890, 'c-food', 'Zakupy', 'LIDL');
    add(pko.id, d(12), -17_650, 'c-food', 'Zakupy', 'Kaufland');
    add(pko.id, d(15), -23_020, 'c-food', 'Zakupy', 'JMP S.A. BIEDRONKA');
    add(pko.id, d(6), -24_500, 'c-fuel', 'Paliwo', 'ORLEN');
    add(pko.id, d(18), -19_800, 'c-fuel', 'Paliwo', 'Shell');
    add(pko.id, d(9), -8_990, 'c-health', 'Leki', 'Apteka Centrum');
    add(pko.id, d(14), -5_000, 'c-fun', 'Streaming', 'Netflix');
    add(rev.id, d(20), -12_900, 'c-clothes', 'Ubrania', 'Zalando');
    add(rev.id, d(22), -6_450, 'c-fun', 'Kino', 'Cinema City');
    add(rev.id, d(25), -31_200, 'c-vacation', 'Nocleg', 'Booking.com');
    // transfer własny PKO → Revolut
    const tid = uid();
    const td = d(5);
    for (const [acc, amt] of [
      [pko.id, -50_000],
      [rev.id, 50_000],
    ] as const) {
      txs.push({
        id: uid(),
        accountId: acc,
        date: td,
        amount: amt,
        currency: 'PLN',
        kind: 'transfer',
        description: 'Przelew własny PKO → Revolut',
        transferId: tid,
        source: 'transfer',
        createdAt: now,
        updatedAt: now,
        updatedBy: user,
      });
    }
  }
  const valid = txs.filter((t) => t.date <= today);
  await db.transaction('rw', db.accounts, db.transactions, async () => {
    await db.accounts.bulkAdd(accounts);
    await db.transactions.bulkAdd(valid);
  });
}
