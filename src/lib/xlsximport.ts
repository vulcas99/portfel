import { db } from './db';
import { uid } from './ids';
import { currentUser, logAudit } from './repo';
import { normalize } from './text';
import { isValidISO } from './dates';
import type { Sheet, Cell } from './xlsxread';
import type { Account, AccountType, Category, ImportBatch, Transaction } from '../types';

/**
 * Import z arkusza Excela w formacie eksportu z innej aplikacji finansowej:
 * arkusze „Wydatki”, „Dochody” (data, kategoria, konto, kwoty, waluty, etykietki, komentarz)
 * oraz „Przelewy” (data, konto wychodzące, konto przychodzące, kwoty, waluty, komentarz).
 */

export type EntryKind = 'expense' | 'income' | 'transfer';

export interface XlsxEntry {
  kind: EntryKind;
  /** Numer wiersza w arkuszu (do komunikatów). */
  row: number;
  date: string;
  /** Kwota dodatnia, w groszach – dla przelewu: kwota wychodząca. */
  amount: number;
  currency: string;
  account: string;
  toAccount?: string;
  amountIn?: number;
  currencyIn?: string;
  category?: string;
  comment?: string;
  tag?: string;
}

export interface XlsxAccountInfo {
  name: string;
  count: number;
  currencies: string[];
  firstDate: string;
}
export interface XlsxCategoryInfo {
  key: string;
  kind: 'expense' | 'income';
  name: string;
  count: number;
}
export interface XlsxParsed {
  entries: XlsxEntry[];
  accounts: XlsxAccountInfo[];
  categories: XlsxCategoryInfo[];
  problems: string[];
  sheetCounts: { expense: number; income: number; transfer: number };
  from?: string;
  to?: string;
}

const catKey = (kind: 'expense' | 'income', name: string) => `${kind}|${name}`;
const clean = (v: Cell): string => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());

function toMinor(v: Cell): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  const s = clean(v).replace(/\s/g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

function toDate(v: Cell): string | null {
  const s = clean(v);
  if (!s) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso && isValidISO(iso[0])) return iso[0];
  const pl = /^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})/.exec(s);
  if (pl) {
    const d = `${pl[3]}-${pl[2].padStart(2, '0')}-${pl[1].padStart(2, '0')}`;
    return isValidISO(d) ? d : null;
  }
  return null;
}

type Cols = Record<string, number>;

function findCols(rows: Cell[][], wanted: Record<string, (h: string) => boolean>): { headerRow: number; cols: Cols } | null {
  for (let r = 0; r < Math.min(rows.length, 8); r++) {
    const heads = (rows[r] ?? []).map((c) => normalize(clean(c)));
    const cols: Cols = {};
    for (const [key, test] of Object.entries(wanted)) {
      const i = heads.findIndex((h) => h && test(h));
      if (i >= 0) cols[key] = i;
    }
    if (cols.date !== undefined && Object.keys(cols).length >= 3) return { headerRow: r, cols };
  }
  return null;
}

const TX_COLS: Record<string, (h: string) => boolean> = {
  date: (h) => h.startsWith('data'),
  category: (h) => h === 'kategoria',
  account: (h) => h === 'konto',
  amountAcc: (h) => h.startsWith('kwota w walucie konta'),
  curAcc: (h) => h.startsWith('waluta konta'),
  amountDef: (h) => h.startsWith('kwota w walucie domyslnej'),
  curDef: (h) => h.startsWith('waluta domyslna'),
  tag: (h) => h.startsWith('etykiet') || h === 'tagi' || h === 'tag',
  comment: (h) => h.startsWith('komentarz') || h === 'opis' || h === 'notatka',
};
const TR_COLS: Record<string, (h: string) => boolean> = {
  date: (h) => h.startsWith('data'),
  from: (h) => h.startsWith('wychodz'),
  to: (h) => h.startsWith('przychodz'),
  amountOut: (h) => h.startsWith('kwota w walucie wychodz') || h === 'kwota',
  curOut: (h) => h.startsWith('waluta wychodz'),
  // w eksporcie nagłówek tej kolumny brzmi „Waluta w kwocie przychodzącej”, ale zawiera kwotę
  amountIn: (h) => h.startsWith('waluta w kwocie przychodz') || h.startsWith('kwota w walucie przychodz'),
  curIn: (h) => h.startsWith('waluta przychodz'),
  comment: (h) => h.startsWith('komentarz') || h === 'opis',
};

function sheetRole(s: Sheet): EntryKind | null {
  const n = normalize(s.name);
  if (n.startsWith('wydatk')) return 'expense';
  if (n.startsWith('dochod') || n.startsWith('przychod')) return 'income';
  if (n.startsWith('przelew')) return 'transfer';
  if (findCols(s.rows, TR_COLS)?.cols.from !== undefined) return 'transfer';
  return null;
}

/** Czy to wygląda na eksport w obsługiwanym formacie (co najmniej jeden rozpoznany arkusz). */
export function looksLikeExpenseWorkbook(sheets: Sheet[]): boolean {
  return sheets.some((s) => {
    const role = sheetRole(s);
    if (!role) return false;
    return !!findCols(s.rows, role === 'transfer' ? TR_COLS : TX_COLS);
  });
}

export function parseExpenseWorkbook(sheets: Sheet[]): XlsxParsed {
  const entries: XlsxEntry[] = [];
  const problems: string[] = [];
  const sheetCounts = { expense: 0, income: 0, transfer: 0 };

  for (const s of sheets) {
    const role = sheetRole(s);
    if (!role) {
      problems.push(`Arkusz „${s.name}” pominięty – nie rozpoznano jego układu.`);
      continue;
    }
    const found = findCols(s.rows, role === 'transfer' ? TR_COLS : TX_COLS);
    if (!found) {
      problems.push(`Arkusz „${s.name}” pominięty – nie znaleziono wiersza nagłówków.`);
      continue;
    }
    const { headerRow, cols } = found;
    let bad = 0;
    for (let r = headerRow + 1; r < s.rows.length; r++) {
      const row = s.rows[r] ?? [];
      if (row.every((c) => clean(c) === '')) continue;
      const get = (k: string): Cell => (cols[k] === undefined ? null : (row[cols[k]] ?? null));
      const date = toDate(get('date'));
      if (!date) {
        bad++;
        if (bad <= 3) problems.push(`„${s.name}”, wiersz ${r + 1}: nie rozpoznano daty.`);
        continue;
      }
      if (role === 'transfer') {
        const amount = toMinor(get('amountOut'));
        const from = clean(get('from'));
        const to = clean(get('to'));
        if (amount === null || amount <= 0 || !from || !to) {
          bad++;
          if (bad <= 3) problems.push(`„${s.name}”, wiersz ${r + 1}: brak kwoty lub konta.`);
          continue;
        }
        const currency = clean(get('curOut')).toUpperCase() || 'PLN';
        const amountIn = toMinor(get('amountIn'));
        const currencyIn = clean(get('curIn')).toUpperCase() || currency;
        entries.push({
          kind: 'transfer',
          row: r + 1,
          date,
          amount,
          currency,
          account: from,
          toAccount: to,
          amountIn: amountIn && amountIn > 0 ? amountIn : amount,
          currencyIn,
          comment: clean(get('comment')) || undefined,
        });
        sheetCounts.transfer++;
        continue;
      }
      // Kwota w walucie konta ma pierwszeństwo – to ona zmienia saldo rachunku.
      let amount = toMinor(get('amountAcc'));
      let currency = clean(get('curAcc'));
      if (amount === null) {
        amount = toMinor(get('amountDef'));
        currency = clean(get('curDef'));
      }
      const account = clean(get('account'));
      if (amount === null || amount === 0 || !account) {
        bad++;
        if (bad <= 3) problems.push(`„${s.name}”, wiersz ${r + 1}: brak kwoty lub konta.`);
        continue;
      }
      entries.push({
        kind: role,
        row: r + 1,
        date,
        amount: Math.abs(amount),
        currency: currency.toUpperCase() || 'PLN',
        account,
        category: clean(get('category')) || undefined,
        comment: clean(get('comment')) || undefined,
        tag: clean(get('tag')) || undefined,
      });
      sheetCounts[role]++;
    }
    if (bad > 3) problems.push(`„${s.name}”: łącznie ${bad} wierszy pominięto z powodu błędów.`);
  }

  const acc = new Map<string, XlsxAccountInfo & { cur: Set<string> }>();
  const touch = (name: string, currency: string, date: string) => {
    let a = acc.get(name);
    if (!a) acc.set(name, (a = { name, count: 0, currencies: [], firstDate: date, cur: new Set() }));
    a.count++;
    a.cur.add(currency);
    if (date < a.firstDate) a.firstDate = date;
  };
  const cats = new Map<string, XlsxCategoryInfo>();
  for (const e of entries) {
    touch(e.account, e.currency, e.date);
    if (e.toAccount) touch(e.toAccount, e.currencyIn ?? e.currency, e.date);
    if (e.category && e.kind !== 'transfer') {
      const key = catKey(e.kind, e.category);
      const c = cats.get(key) ?? { key, kind: e.kind, name: e.category, count: 0 };
      c.count++;
      cats.set(key, c);
    }
  }
  const dates = entries.map((e) => e.date).sort();
  return {
    entries,
    accounts: [...acc.values()].map(({ cur, ...a }) => ({ ...a, currencies: [...cur] })).sort((a, b) => b.count - a.count),
    categories: [...cats.values()].sort((a, b) => b.count - a.count),
    problems,
    sheetCounts,
    from: dates[0],
    to: dates[dates.length - 1],
  };
}

/* ------------------------------ Plan importu ------------------------------ */

/** Id istniejącego rachunku/kategorii albo jedna z wartości specjalnych. */
export const NEW = 'new';
export const EXTERNAL = 'external';
export const NONE = 'none';

export type ExternalTransferMode = 'category' | 'single' | 'skip';

export interface XlsxPlan {
  accountMap: Record<string, string>;
  categoryMap: Record<string, string>;
  /** Co zrobić z przelewem, w którym jedna strona to konto oznaczone jako „zewnętrzne”. */
  externalTransfers: ExternalTransferMode;
}

const SYNONYMS: Array<[RegExp, 'expense' | 'income', string]> = [
  [/spozyw|zywnosc|jedzenie|zakupy/, 'expense', 'c-food'],
  [/paliw/, 'expense', 'c-fuel'],
  [/rachunk|oplat/, 'expense', 'c-bills'],
  [/ubrani|odziez/, 'expense', 'c-clothes'],
  [/eduk|szkol/, 'expense', 'c-edu'],
  [/zdrowi|leki|apteka/, 'expense', 'c-health'],
  [/wypoczy|wakacj|urlop/, 'expense', 'c-vacation'],
  [/rozryw/, 'expense', 'c-fun'],
  [/transport|samochod/, 'expense', 'c-transport'],
  [/dzieci/, 'expense', 'c-kids'],
  [/dom|mieszkan|czynsz/, 'expense', 'c-home'],
  [/wyplata|pensja|wynagrodz/, 'income', 'i-salary'],
];

export function suggestPlan(parsed: XlsxParsed, accounts: Account[], categories: Category[]): XlsxPlan {
  const accountMap: Record<string, string> = {};
  const live = accounts.filter((a) => !a.archived);
  for (const a of parsed.accounts) {
    const hit = live.find((x) => normalize(x.name) === normalize(a.name));
    accountMap[a.name] = hit ? hit.id : NEW;
  }
  const categoryMap: Record<string, string> = {};
  for (const c of parsed.categories) {
    const n = normalize(c.name);
    let id = categories.find((x) => x.kind === c.kind && normalize(x.name) === n)?.id;
    if (!id) {
      if (n === 'inne' || n === 'pozostale') id = c.kind === 'expense' ? 'c-other' : 'i-other';
      else id = SYNONYMS.find(([re, k]) => k === c.kind && re.test(n))?.[2];
    }
    if (id && !categories.some((x) => x.id === id && x.kind === c.kind)) id = undefined;
    categoryMap[c.key] = id ?? NEW;
  }
  return { accountMap, categoryMap, externalTransfers: 'category' };
}

export function guessAccountType(name: string, currencies: string[]): AccountType {
  const n = normalize(name);
  if (/gotowk|portfel/.test(n)) return 'gotowka';
  if (/oszczed|obligacj|lokat/.test(n)) return 'oszczednosciowy';
  if (currencies.some((c) => c !== 'PLN')) return 'walutowy';
  return 'osobisty';
}

/* ------------------------------ Operacje do zapisu ------------------------------ */

export interface PlannedLeg {
  /** Id istniejącego rachunku albo `new:<nazwa>` dla rachunku do utworzenia. */
  accountRef: string;
  amount: number;
  currency: string;
  kind: Transaction['kind'];
  categoryRef?: string; // id kategorii albo `new:<klucz>`
}
export interface PlannedOp {
  entry: XlsxEntry;
  description: string;
  legs: PlannedLeg[];
  linked: boolean;
  duplicate: boolean;
}
export interface PlanSummary {
  ops: PlannedOp[];
  toImport: number;
  duplicates: number;
  skipped: number;
  transfers: number;
  newAccounts: string[];
  newCategories: XlsxCategoryInfo[];
}

const dupKey = (accountRef: string, date: string, amount: number, description: string) => `${accountRef}|${date}|${amount}|${normalize(description)}`;

export function buildOps(parsed: XlsxParsed, plan: XlsxPlan, existing: Transaction[]): PlanSummary {
  const seen = new Map<string, number>();
  for (const t of existing) {
    if (t.deletedAt) continue;
    const k = dupKey(t.accountId, t.date, t.amount, t.description);
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const ref = (name: string): string | null => {
    const v = plan.accountMap[name];
    if (!v || v === EXTERNAL) return null;
    return v === NEW ? `new:${name}` : v;
  };
  const catRef = (e: XlsxEntry): string | undefined => {
    if (!e.category || e.kind === 'transfer') return undefined;
    const key = catKey(e.kind, e.category);
    const v = plan.categoryMap[key];
    if (!v || v === NONE) return undefined;
    return v === NEW ? `new:${key}` : v;
  };

  const ops: PlannedOp[] = [];
  let skipped = 0;
  const usedNewAccounts = new Set<string>();
  const usedNewCats = new Set<string>();

  for (const e of parsed.entries) {
    const a = ref(e.account);
    if (e.kind !== 'transfer') {
      if (!a) {
        skipped++;
        continue;
      }
      const description = e.comment || e.category || 'Operacja z importu';
      const cr = catRef(e);
      const op: PlannedOp = {
        entry: e,
        description,
        linked: false,
        duplicate: false,
        legs: [{ accountRef: a, amount: e.kind === 'expense' ? -e.amount : e.amount, currency: e.currency, kind: e.kind, categoryRef: cr }],
      };
      ops.push(op);
      continue;
    }
    const b = ref(e.toAccount!);
    const description = e.comment || `Przelew: ${e.account} → ${e.toAccount}`;
    if (a && b) {
      if (a === b) {
        skipped++;
        continue;
      }
      ops.push({
        entry: e,
        description,
        linked: true,
        duplicate: false,
        legs: [
          { accountRef: a, amount: -e.amount, currency: e.currency, kind: 'transfer' },
          { accountRef: b, amount: e.amountIn ?? e.amount, currency: e.currencyIn ?? e.currency, kind: 'transfer' },
        ],
      });
      continue;
    }
    if (!a && !b) {
      skipped++;
      continue;
    }
    if (plan.externalTransfers === 'skip') {
      skipped++;
      continue;
    }
    const out = !!a; // pieniądze wychodzą z naszego rachunku
    const accountRef = (out ? a : b)!;
    const amount = out ? -e.amount : (e.amountIn ?? e.amount);
    const currency = out ? e.currency : (e.currencyIn ?? e.currency);
    const single = plan.externalTransfers === 'single';
    ops.push({
      entry: e,
      description,
      linked: false,
      duplicate: false,
      legs: [{ accountRef, amount, currency, kind: single ? 'transfer' : out ? 'expense' : 'income' }],
    });
  }

  // duplikaty: porównanie z operacjami, które już są w aplikacji (liczone wielokrotnie – dwa takie same zakupy tego samego dnia są dozwolone)
  const budget = new Map(seen);
  for (const op of ops) {
    const l = op.legs[0];
    const k = dupKey(l.accountRef, op.entry.date, l.amount, op.description);
    const n = budget.get(k) ?? 0;
    if (n > 0) {
      budget.set(k, n - 1);
      op.duplicate = true;
    }
  }

  const live = ops.filter((o) => !o.duplicate);
  for (const op of live) {
    for (const l of op.legs) {
      if (l.accountRef.startsWith('new:')) usedNewAccounts.add(l.accountRef.slice(4));
      if (l.categoryRef?.startsWith('new:')) usedNewCats.add(l.categoryRef.slice(4));
    }
  }
  return {
    ops,
    toImport: live.length,
    duplicates: ops.length - live.length,
    skipped,
    transfers: live.filter((o) => o.linked || o.legs[0].kind === 'transfer').length,
    newAccounts: [...usedNewAccounts],
    newCategories: parsed.categories.filter((c) => usedNewCats.has(c.key)),
  };
}

const PALETTE = ['#3f9d6b', '#6b7fd7', '#d9a441', '#4a90b8', '#d9655b', '#b86bb5', '#5aa6a0', '#e0834a', '#8a7bc4', '#3cb4c4'];

export async function commitXlsx(fileName: string, parsed: XlsxParsed, plan: XlsxPlan): Promise<ImportBatch & { createdAccounts: number; createdCategories: number }> {
  const user = await currentUser();
  const now = new Date().toISOString();
  const batchId = uid();
  let createdAccounts = 0;
  let createdCategories = 0;
  let importedCount = 0;
  let transferCount = 0;
  let firstAccount = '';
  let summary!: PlanSummary;

  await db.transaction('rw', [db.accounts, db.categories, db.transactions, db.imports], async () => {
    const existing = await db.transactions.filter((t) => !t.deletedAt).toArray();
    summary = buildOps(parsed, plan, existing);
    const toImport = summary.ops.filter((o) => !o.duplicate);

    // nowe rachunki
    const accIds = new Map<string, string>();
    let order = (await db.accounts.count()) + 1;
    for (const name of summary.newAccounts) {
      const info = parsed.accounts.find((a) => a.name === name);
      const currency = info?.currencies[0] ?? 'PLN';
      const acc: Account = {
        id: uid(),
        name,
        type: guessAccountType(name, info?.currencies ?? []),
        currency,
        openingBalance: 0,
        startDate: info?.firstDate ?? now.slice(0, 10),
        archived: false,
        includeInTotal: true,
        order: order++,
        createdAt: now,
      };
      await db.accounts.add(acc);
      accIds.set(`new:${name}`, acc.id);
      createdAccounts++;
    }
    // nowe kategorie
    const catIds = new Map<string, string>();
    let corder = (await db.categories.count()) + 1;
    for (const c of summary.newCategories) {
      const cat: Category = {
        id: uid(),
        name: c.name,
        kind: c.kind,
        icon: c.kind === 'income' ? '💰' : '🏷️',
        color: PALETTE[createdCategories % PALETTE.length],
        order: corder++,
      };
      await db.categories.add(cat);
      catIds.set(`new:${c.key}`, cat.id);
      createdCategories++;
    }

    const accountById = new Map((await db.accounts.toArray()).map((a) => [a.id, a]));
    const txs: Transaction[] = [];
    for (const op of toImport) {
      const transferId = op.linked || op.legs[0].kind === 'transfer' ? uid() : undefined;
      if (transferId) transferCount++;
      for (const l of op.legs) {
        const accountId = accIds.get(l.accountRef) ?? l.accountRef;
        if (!accountById.has(accountId)) continue;
        if (!firstAccount) firstAccount = accountId;
        const cr = l.categoryRef ? (catIds.get(l.categoryRef) ?? l.categoryRef) : undefined;
        txs.push({
          id: uid(),
          accountId,
          date: op.entry.date,
          amount: l.amount,
          currency: l.currency,
          kind: l.kind,
          categoryId: l.kind === 'transfer' ? undefined : cr,
          description: op.description,
          originalDescription: op.entry.comment,
          note: op.entry.tag,
          transferId: l.kind === 'transfer' ? transferId : undefined,
          importId: batchId,
          source: 'import',
          createdAt: now,
          updatedAt: now,
          updatedBy: user,
        });
      }
      importedCount++;
    }
    await db.transactions.bulkAdd(txs);
    if (!firstAccount) firstAccount = [...accountById.keys()][0] ?? '';
  });

  const batch: ImportBatch = {
    id: batchId,
    fileName,
    accountId: firstAccount,
    createdAt: now,
    createdBy: user,
    rowCount: parsed.entries.length,
    importedCount,
    duplicateCount: summary.duplicates,
    skippedCount: summary.skipped,
    errorCount: 0,
    transferCount,
    encoding: 'XLSX',
    linkedExisting: [],
  };
  await db.imports.add(batch);
  await logAudit('import', 'import', `Import „${fileName}”: dodano ${importedCount}`, batchId, user);
  return { ...batch, createdAccounts, createdCategories };
}
