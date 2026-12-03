import { ALL_TABLES, db } from './db';
import { uid } from './ids';
import { todayISO } from './dates';
import { findRule } from './rules';
import type {
  Account,
  AuditEntry,
  Category,
  Rule,
  Settings,
  Split,
  Transaction,
  TxKind,
} from '../types';

export async function getSettings(): Promise<Settings> {
  const s = await db.settings.get('main');
  if (s) return s;
  throw new Error('Brak ustawień – baza nie została zainicjowana');
}

export async function currentUser(): Promise<string> {
  try {
    return (await db.settings.get('main'))?.userName || 'Ja';
  } catch {
    return 'Ja';
  }
}

export async function logAudit(
  action: string,
  entity: string,
  summary: string,
  entityId?: string,
  user?: string,
): Promise<void> {
  const entry: AuditEntry = {
    id: uid(),
    at: new Date().toISOString(),
    user: user ?? (await currentUser()),
    action,
    entity,
    entityId,
    summary,
  };
  await db.audit.add(entry);
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  const cur = await getSettings();
  await db.settings.put({ ...cur, ...patch, id: 'main' });
}

/* ------------------------------ Rachunki ------------------------------ */

export type NewAccount = Omit<Account, 'id' | 'createdAt' | 'order' | 'archived'> &
  Partial<Pick<Account, 'archived' | 'order'>>;

export async function createAccount(data: NewAccount): Promise<Account> {
  const count = await db.accounts.count();
  const acc: Account = {
    ...data,
    archived: data.archived ?? false,
    order: data.order ?? count + 1,
    id: uid(),
    createdAt: new Date().toISOString(),
  };
  await db.accounts.add(acc);
  await logAudit('create', 'account', `Dodano rachunek „${acc.name}”`, acc.id);
  return acc;
}

export async function updateAccount(id: string, patch: Partial<Account>): Promise<void> {
  await db.accounts.update(id, patch);
  const acc = await db.accounts.get(id);
  await logAudit('update', 'account', `Zmieniono rachunek „${acc?.name ?? id}”`, id);
}

/**
 * Uzgadnianie: wpisujemy rzeczywiste saldo z banku. Różnica trafia jako osobna operacja
 * techniczna typu „korekta” – nie jest przychodem ani wydatkiem.
 */
export async function reconcileAccount(
  accountId: string,
  actualBalance: number,
  currentBalance: number,
  date = todayISO(),
): Promise<Transaction | null> {
  const diff = actualBalance - currentBalance;
  if (diff === 0) return null;
  const acc = await db.accounts.get(accountId);
  if (!acc) throw new Error('Nie znaleziono rachunku');
  const user = await currentUser();
  const now = new Date().toISOString();
  const tx: Transaction = {
    id: uid(),
    accountId,
    date: date < acc.startDate ? acc.startDate : date,
    amount: diff,
    currency: acc.currency,
    kind: 'adjustment',
    description: 'Korekta salda (uzgodnienie z bankiem)',
    source: 'adjustment',
    createdAt: now,
    updatedAt: now,
    updatedBy: user,
  };
  await db.transactions.add(tx);
  await logAudit('reconcile', 'account', `Korekta salda „${acc.name}” o ${(diff / 100).toFixed(2)}`, accountId, user);
  return tx;
}

/* ----------------------------- Transakcje ----------------------------- */

export interface TxInput {
  accountId: string;
  date: string;
  bookingDate?: string;
  /** Kwota ze znakiem. */
  amount: number;
  currency: string;
  categoryId?: string;
  splits?: Split[];
  description: string;
  counterparty?: string;
  note?: string;
}

export function validateSplits(amount: number, splits?: Split[]): string | null {
  if (!splits || splits.length === 0) return null;
  const sum = splits.reduce((s, x) => s + x.amount, 0);
  if (splits.some((s) => s.amount <= 0)) return 'Każda część podziału musi mieć kwotę większą od zera';
  if (sum !== Math.abs(amount)) return 'Suma części podziału musi być równa kwocie operacji';
  return null;
}

export async function createTransaction(input: TxInput): Promise<Transaction> {
  if (!Number.isInteger(input.amount) || input.amount === 0) throw new Error('Kwota musi być różna od zera');
  const err = validateSplits(input.amount, input.splits);
  if (err) throw new Error(err);
  const acc = await db.accounts.get(input.accountId);
  if (!acc) throw new Error('Nie znaleziono rachunku');
  const user = await currentUser();
  const now = new Date().toISOString();
  const kind: TxKind = input.amount > 0 ? 'income' : 'expense';
  const tx: Transaction = {
    id: uid(),
    accountId: input.accountId,
    date: input.date,
    bookingDate: input.bookingDate,
    amount: input.amount,
    currency: input.currency || acc.currency,
    kind,
    categoryId: input.splits && input.splits.length ? undefined : input.categoryId,
    splits: input.splits && input.splits.length ? input.splits : undefined,
    description: input.description,
    counterparty: input.counterparty,
    note: input.note,
    source: 'manual',
    createdAt: now,
    updatedAt: now,
    updatedBy: user,
  };
  await db.transactions.add(tx);
  await logAudit('create', 'transaction', `Dodano operację „${tx.description || tx.counterparty || ''}”`, tx.id, user);
  return tx;
}

export async function updateTransaction(id: string, input: Partial<TxInput>): Promise<void> {
  const tx = await db.transactions.get(id);
  if (!tx) throw new Error('Nie znaleziono operacji');
  if (tx.kind === 'transfer') throw new Error('Transfer edytuje się osobnym formularzem');
  const amount = input.amount ?? tx.amount;
  if (!Number.isInteger(amount) || amount === 0) throw new Error('Kwota musi być różna od zera');
  const splits = input.splits !== undefined ? input.splits : tx.splits;
  const err = validateSplits(amount, splits);
  if (err) throw new Error(err);
  const user = await currentUser();
  const categoryChanged = input.categoryId !== undefined && input.categoryId !== tx.categoryId;
  const next: Transaction = {
    ...tx,
    ...input,
    amount,
    kind: tx.kind === 'adjustment' ? 'adjustment' : amount > 0 ? 'income' : 'expense',
    splits: splits && splits.length ? splits : undefined,
    categoryId: splits && splits.length ? undefined : (input.categoryId ?? tx.categoryId),
    // ręczna zmiana kategorii zrywa powiązanie z regułą
    ruleId: categoryChanged || (splits && splits.length) ? undefined : tx.ruleId,
    updatedAt: new Date().toISOString(),
    updatedBy: user,
  };
  await db.transactions.put(next);
  await logAudit('update', 'transaction', `Zmieniono operację „${next.description || next.counterparty || ''}”`, id, user);
}

export interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  date: string;
  /** Kwota wychodząca, dodatnia, w walucie rachunku źródłowego. */
  amountOut: number;
  /** Kwota przychodząca, dodatnia, w walucie rachunku docelowego (domyślnie = amountOut). */
  amountIn?: number;
  /** Prowizja, dodatnia, w walucie rachunku źródłowego – zapisywana jako osobny wydatek. */
  fee?: number;
  description?: string;
  bookingDateIn?: string;
}

export async function createTransfer(input: TransferInput): Promise<string> {
  if (input.fromAccountId === input.toAccountId) throw new Error('Rachunki transferu muszą być różne');
  if (!(input.amountOut > 0)) throw new Error('Kwota transferu musi być większa od zera');
  const [from, to] = await Promise.all([db.accounts.get(input.fromAccountId), db.accounts.get(input.toAccountId)]);
  if (!from || !to) throw new Error('Nie znaleziono rachunku');
  const amountIn = input.amountIn ?? input.amountOut;
  if (from.currency !== to.currency && input.amountIn === undefined) {
    throw new Error('Przy różnych walutach podaj kwotę po obu stronach transferu');
  }
  const user = await currentUser();
  const now = new Date().toISOString();
  const transferId = uid();
  const desc = input.description?.trim() || `Transfer: ${from.name} → ${to.name}`;
  const base = { kind: 'transfer' as const, transferId, source: 'transfer' as const, createdAt: now, updatedAt: now, updatedBy: user };
  const legs: Transaction[] = [
    { ...base, id: uid(), accountId: from.id, date: input.date, amount: -input.amountOut, currency: from.currency, description: desc },
    {
      ...base,
      id: uid(),
      accountId: to.id,
      date: input.date,
      bookingDate: input.bookingDateIn,
      amount: amountIn,
      currency: to.currency,
      description: desc,
    },
  ];
  if (input.fee && input.fee > 0) {
    legs.push({
      id: uid(),
      accountId: from.id,
      date: input.date,
      amount: -input.fee,
      currency: from.currency,
      kind: 'expense',
      categoryId: 'c-fees',
      description: `Prowizja za transfer: ${from.name} → ${to.name}`,
      source: 'manual',
      createdAt: now,
      updatedAt: now,
      updatedBy: user,
    });
  }
  await db.transactions.bulkAdd(legs);
  await logAudit('create', 'transfer', desc, transferId, user);
  return transferId;
}

export async function updateTransfer(
  transferId: string,
  patch: {
    date?: string;
    amountOut?: number;
    amountIn?: number;
    description?: string;
    /** Rachunek, z którego wyszły pieniądze (strona wychodząca). */
    fromAccountId?: string;
    /** Rachunek, na który wpłynęły pieniądze (strona przychodząca). */
    toAccountId?: string;
  },
): Promise<void> {
  const user = await currentUser();
  const now = new Date().toISOString();
  await db.transaction('rw', db.transactions, db.accounts, async () => {
    const legs = await db.transactions.where('transferId').equals(transferId).toArray();
    if (!legs.length) throw new Error('Nie znaleziono transferu');
    const accs = new Map((await db.accounts.toArray()).map((a) => [a.id, a]));
    const out = legs.find((l) => l.amount < 0);
    const inn = legs.find((l) => l.amount > 0);
    const finalFrom = patch.fromAccountId ?? out?.accountId;
    const finalTo = patch.toAccountId ?? inn?.accountId;
    if (patch.fromAccountId && !accs.has(patch.fromAccountId)) throw new Error('Nie znaleziono rachunku źródłowego');
    if (patch.toAccountId && !accs.has(patch.toAccountId)) throw new Error('Nie znaleziono rachunku docelowego');
    if (finalFrom && finalTo && finalFrom === finalTo) throw new Error('Rachunki transferu muszą być różne');

    const puts: Transaction[] = [];
    for (const leg of legs) {
      const next: Transaction = { ...leg, updatedAt: now, updatedBy: user };
      if (patch.date) next.date = patch.date;
      if (patch.description !== undefined) next.description = patch.description;
      if (leg.amount < 0) {
        if (patch.amountOut !== undefined) next.amount = -Math.abs(patch.amountOut);
        if (patch.fromAccountId) {
          next.accountId = patch.fromAccountId;
          next.currency = accs.get(patch.fromAccountId)!.currency;
        }
      } else {
        if (patch.amountIn !== undefined) next.amount = Math.abs(patch.amountIn);
        if (patch.toAccountId) {
          next.accountId = patch.toAccountId;
          next.currency = accs.get(patch.toAccountId)!.currency;
        }
      }
      puts.push(next);
    }
    // Transfer z jedną stroną: wybór drugiego rachunku tworzy brakującą stronę.
    if (legs.length === 1) {
      const leg = puts[0];
      const missingOut = !out && patch.fromAccountId;
      const missingIn = !inn && patch.toAccountId;
      const otherId = missingOut || missingIn;
      if (otherId && typeof otherId === 'string') {
        const other = accs.get(otherId)!;
        const wanted = missingOut ? (patch.amountOut ?? Math.abs(leg.amount)) : (patch.amountIn ?? patch.amountOut ?? Math.abs(leg.amount));
        if (other.currency !== leg.currency && (missingOut ? patch.amountOut : patch.amountIn) === undefined) {
          throw new Error(`Przy różnych walutach podaj kwotę w ${other.currency} po drugiej stronie`);
        }
        puts.push({
          ...leg,
          id: uid(),
          accountId: other.id,
          currency: other.currency,
          amount: missingOut ? -Math.abs(wanted) : Math.abs(wanted),
          createdAt: now,
          source: leg.source === 'import' ? 'import' : 'transfer',
        });
      }
    }
    await db.transactions.bulkPut(puts);
  });
  await logAudit('update', 'transfer', 'Zmieniono transfer', transferId, user);
}

/** Zmienia kategorię wielu operacji naraz (transfery i korekty są pomijane). Zwraca liczbę zmienionych. */
export async function bulkSetCategory(ids: string[], categoryId: string | undefined): Promise<number> {
  const user = await currentUser();
  const now = new Date().toISOString();
  let n = 0;
  await db.transaction('rw', db.transactions, async () => {
    for (const id of ids) {
      const t = await db.transactions.get(id);
      if (!t || t.deletedAt || (t.kind !== 'income' && t.kind !== 'expense')) continue;
      const { splits: _s, ...rest } = t;
      void _s;
      await db.transactions.put({ ...rest, categoryId, updatedAt: now, updatedBy: user });
      n++;
    }
  });
  await logAudit('update', 'bulk', `Zbiorcza zmiana kategorii: ${n} operacji`, undefined, user);
  return n;
}

/** Przenosi wiele operacji do kosza. */
export async function bulkTrash(ids: string[]): Promise<number> {
  let n = 0;
  for (const id of ids) {
    const t = await db.transactions.get(id);
    if (!t || t.deletedAt) continue;
    await trashTransaction(id);
    n++;
  }
  return n;
}

/** Zamienia wiele wydatków/przychodów na transfery z/do wskazanego rachunku. Pomija te, których się nie da zamienić. */
export async function bulkConvertToTransfer(ids: string[], otherAccountId: string): Promise<{ done: number; skipped: number }> {
  let done = 0;
  let skipped = 0;
  for (const id of ids) {
    try {
      await convertToTransfer(id, { toAccountId: otherAccountId });
      done++;
    } catch {
      skipped++;
    }
  }
  return { done, skipped };
}

/** Zamienia wybrane transfery na zwykłe operacje (obie strony). Pomija operacje, które nie są transferem. */
export async function bulkConvertTransfersToPlain(ids: string[]): Promise<{ done: number; skipped: number }> {
  let done = 0;
  let skipped = 0;
  for (const id of ids) {
    const t = await db.transactions.get(id);
    if (!t || t.kind !== 'transfer') {
      skipped++;
      continue;
    }
    await convertTransferToTx(id, 'convert');
    done++;
  }
  return { done, skipped };
}

/** Przenosi do kosza. Transfer trafia do kosza razem z obiema stronami. */
export async function trashTransaction(id: string): Promise<void> {
  const tx = await db.transactions.get(id);
  if (!tx) return;
  const user = await currentUser();
  const now = new Date().toISOString();
  const targets = tx.transferId ? await db.transactions.where('transferId').equals(tx.transferId).toArray() : [tx];
  await db.transactions.bulkPut(targets.map((t) => ({ ...t, deletedAt: now, updatedAt: now, updatedBy: user })));
  await logAudit('trash', 'transaction', `Do kosza: „${tx.description || tx.counterparty || ''}”`, id, user);
}

export async function restoreTransaction(id: string): Promise<void> {
  const tx = await db.transactions.get(id);
  if (!tx) return;
  const user = await currentUser();
  const now = new Date().toISOString();
  const targets = tx.transferId ? await db.transactions.where('transferId').equals(tx.transferId).toArray() : [tx];
  await db.transactions.bulkPut(
    targets.map((t) => {
      const { deletedAt: _d, ...rest } = t;
      void _d;
      return { ...rest, updatedAt: now, updatedBy: user };
    }),
  );
  await logAudit('restore', 'transaction', `Przywrócono: „${tx.description || tx.counterparty || ''}”`, id, user);
}

export async function purgeTransaction(id: string): Promise<void> {
  const tx = await db.transactions.get(id);
  if (!tx) return;
  const targets = tx.transferId ? await db.transactions.where('transferId').equals(tx.transferId).toArray() : [tx];
  await db.transactions.bulkDelete(targets.map((t) => t.id));
  await logAudit('purge', 'transaction', 'Trwale usunięto operację z kosza', id);
}

export async function emptyTrash(): Promise<number> {
  const trashed = await db.transactions.filter((t) => !!t.deletedAt).toArray();
  await db.transactions.bulkDelete(trashed.map((t) => t.id));
  await logAudit('purge', 'transaction', `Opróżniono kosz (${trashed.length})`);
  return trashed.length;
}

/** Zamienia transfer na zwykłe operacje (rozłącza strony), np. gdy wykryto go błędnie. */
export async function unlinkTransfer(transferId: string): Promise<void> {
  const legs = await db.transactions.where('transferId').equals(transferId).toArray();
  const now = new Date().toISOString();
  const user = await currentUser();
  await db.transactions.bulkPut(
    legs.map((l) => {
      const { transferId: _t, ...rest } = l;
      void _t;
      return { ...rest, kind: (l.amount > 0 ? 'income' : 'expense') as TxKind, source: l.source === 'transfer' ? 'manual' : l.source, updatedAt: now, updatedBy: user };
    }),
  );
  await logAudit('unlink', 'transfer', 'Rozłączono transfer na zwykłe operacje', transferId, user);
}

export type TransferTarget =
  | { linkTxId: string }
  | { toAccountId: string; /** Kwota po drugiej stronie (dodatnia), wymagana przy różnych walutach. */ otherAmount?: number };

/** Zamienia zwykły wydatek/przychód na transfer: łączy go z istniejącą operacją po drugiej stronie albo tworzy drugą stronę. */
export async function convertToTransfer(txId: string, target: TransferTarget): Promise<void> {
  const user = await currentUser();
  const now = new Date().toISOString();
  const transferId = uid();
  await db.transaction('rw', db.transactions, db.accounts, async () => {
    const tx = await db.transactions.get(txId);
    if (!tx || tx.deletedAt) throw new Error('Nie znaleziono operacji');
    if (tx.kind !== 'income' && tx.kind !== 'expense') throw new Error('Tę operację nie można zamienić na transfer');
    const asLeg = (t: Transaction): Transaction => {
      const { categoryId: _c, splits: _s, ruleId: _r, ...rest } = t;
      void _c; void _s; void _r;
      return { ...rest, kind: 'transfer', transferId, updatedAt: now, updatedBy: user };
    };
    if ('linkTxId' in target) {
      const other = await db.transactions.get(target.linkTxId);
      if (!other || other.deletedAt) throw new Error('Nie znaleziono drugiej operacji');
      if (other.kind !== 'income' && other.kind !== 'expense') throw new Error('Druga operacja jest już transferem lub korektą');
      if (other.accountId === tx.accountId) throw new Error('Obie strony transferu muszą być na różnych rachunkach');
      if (Math.sign(other.amount) === Math.sign(tx.amount)) throw new Error('Jedna strona transferu musi być wpływem, a druga wypływem');
      await db.transactions.bulkPut([asLeg(tx), asLeg(other)]);
    } else {
      const to = await db.accounts.get(target.toAccountId);
      if (!to) throw new Error('Nie znaleziono rachunku');
      if (to.id === tx.accountId) throw new Error('Rachunki transferu muszą być różne');
      if (to.currency !== tx.currency && !target.otherAmount) {
        throw new Error(`Przy różnych walutach podaj kwotę w ${to.currency} po drugiej stronie`);
      }
      const abs = Math.abs(target.otherAmount ?? tx.amount);
      const counter: Transaction = {
        id: uid(),
        accountId: to.id,
        date: tx.date,
        amount: tx.amount < 0 ? abs : -abs,
        currency: to.currency,
        kind: 'transfer',
        transferId,
        description: tx.description,
        source: 'transfer',
        importId: tx.importId,
        createdAt: now,
        updatedAt: now,
        updatedBy: user,
      };
      await db.transactions.bulkPut([asLeg(tx), counter]);
    }
  });
  await logAudit('update', 'transfer', 'Zamieniono operację na transfer', transferId, user);
}

/**
 * Zamienia stronę transferu na zwykły wydatek/przychód (według znaku kwoty).
 * `other`: 'convert' – druga strona też staje się zwykłą operacją, 'trash' – druga strona trafia do kosza.
 */
export async function convertTransferToTx(txId: string, other: 'convert' | 'trash'): Promise<void> {
  const user = await currentUser();
  const now = new Date().toISOString();
  await db.transaction('rw', db.transactions, async () => {
    const tx = await db.transactions.get(txId);
    if (!tx || tx.kind !== 'transfer') throw new Error('To nie jest transfer');
    const legs = tx.transferId ? await db.transactions.where('transferId').equals(tx.transferId).toArray() : [tx];
    const plain = (l: Transaction): Transaction => {
      const { transferId: _t, ...rest } = l;
      void _t;
      return { ...rest, kind: l.amount > 0 ? 'income' : 'expense', source: l.source === 'transfer' ? 'manual' : l.source, updatedAt: now, updatedBy: user };
    };
    for (const l of legs) {
      if (l.id === tx.id || other === 'convert') await db.transactions.put(plain(l));
      else await db.transactions.put({ ...plain(l), deletedAt: now });
    }
  });
  await logAudit('unlink', 'transfer', 'Zamieniono transfer na zwykłą operację', txId, user);
}

/* ------------------------- Kategorie i reguły ------------------------- */

export async function saveCategory(cat: Partial<Category> & Pick<Category, 'name' | 'kind'>): Promise<Category> {
  const existing = cat.id ? await db.categories.get(cat.id) : undefined;
  const count = await db.categories.count();
  const full: Category = {
    id: cat.id ?? uid(),
    name: cat.name.trim(),
    kind: cat.kind,
    parentId: cat.parentId,
    icon: cat.icon ?? existing?.icon ?? '🏷️',
    color: cat.color ?? existing?.color ?? '#94a3a0',
    order: cat.order ?? existing?.order ?? count + 1,
  };
  await db.categories.put(full);
  await logAudit(existing ? 'update' : 'create', 'category', `Kategoria „${full.name}”`, full.id);
  return full;
}

export async function deleteCategory(id: string): Promise<{ affected: number }> {
  const [txs, kids] = await Promise.all([
    db.transactions.filter((t) => t.categoryId === id || !!t.splits?.some((s) => s.categoryId === id)).toArray(),
    db.categories.where('parentId').equals(id).toArray(),
  ]);
  const cat = await db.categories.get(id);
  await db.transaction('rw', db.transactions, db.categories, db.rules, async () => {
    for (const t of txs) {
      const next: Transaction = { ...t };
      if (next.categoryId === id) {
        next.categoryId = undefined;
        next.ruleId = undefined;
      }
      if (next.splits) {
        next.splits = next.splits.filter((s) => s.categoryId !== id);
        if (next.splits.length === 0) next.splits = undefined;
      }
      await db.transactions.put(next);
    }
    for (const k of kids) await db.categories.put({ ...k, parentId: undefined });
    const ruleRows = await db.rules.filter((r) => r.categoryId === id).toArray();
    await db.rules.bulkDelete(ruleRows.map((r) => r.id));
    await db.categories.delete(id);
  });
  await logAudit('delete', 'category', `Usunięto kategorię „${cat?.name ?? id}”`, id);
  return { affected: txs.length };
}

export async function saveRule(rule: Partial<Rule> & Pick<Rule, 'pattern' | 'categoryId'>): Promise<Rule> {
  const count = await db.rules.count();
  const full: Rule = {
    id: rule.id ?? uid(),
    name: rule.name?.trim() || rule.pattern,
    field: rule.field ?? 'any',
    matchType: rule.matchType ?? 'contains',
    pattern: rule.pattern.trim(),
    categoryId: rule.categoryId,
    priority: rule.priority ?? (count + 1) * 10,
    direction: rule.direction ?? 'any',
    active: rule.active ?? true,
  };
  await db.rules.put(full);
  await logAudit(rule.id ? 'update' : 'create', 'rule', `Reguła „${full.name}”`, full.id);
  return full;
}

export async function deleteRule(id: string): Promise<void> {
  await db.rules.delete(id);
  await logAudit('delete', 'rule', 'Usunięto regułę', id);
}

/**
 * Stosuje reguły do istniejących operacji.
 * - `uncategorized`: tylko operacje bez kategorii,
 * - `rules`: także operacje, które wcześniej przypisała reguła (ręczne zmiany kategorii zostają nietknięte).
 */
export async function applyRules(mode: 'uncategorized' | 'rules'): Promise<number> {
  const rules = await db.rules.toArray();
  const txs = await db.transactions.filter((t) => !t.deletedAt && (t.kind === 'income' || t.kind === 'expense')).toArray();
  const user = await currentUser();
  const now = new Date().toISOString();
  const changed: Transaction[] = [];
  for (const t of txs) {
    if (t.splits && t.splits.length) continue;
    const eligible = mode === 'uncategorized' ? !t.categoryId : !t.categoryId || !!t.ruleId;
    if (!eligible) continue;
    const rule = findRule(rules, { description: t.originalDescription ?? t.description, counterparty: t.counterparty, amount: t.amount });
    const catId = rule?.categoryId;
    if (catId === t.categoryId && rule?.id === t.ruleId) continue;
    if (!rule) {
      if (mode === 'rules' && t.ruleId) changed.push({ ...t, categoryId: undefined, ruleId: undefined, updatedAt: now, updatedBy: user });
      continue;
    }
    changed.push({ ...t, categoryId: catId, ruleId: rule.id, updatedAt: now, updatedBy: user });
  }
  if (changed.length) {
    await db.transactions.bulkPut(changed);
    await logAudit('apply-rules', 'rule', `Zastosowano reguły do ${changed.length} operacji`);
  }
  return changed.length;
}

/* ------------------------------- Reset ------------------------------- */

export async function wipeAllData(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    for (const name of ALL_TABLES) await db.table(name).clear();
  });
}
