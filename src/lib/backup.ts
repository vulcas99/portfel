import { ALL_TABLES, db } from './db';
import { logAudit } from './repo';
import { formatDatePL } from './dates';
import type { Account, Category, Transaction } from '../types';

export const BACKUP_VERSION = 1;

export interface BackupFile {
  app: 'domowy-portfel';
  version: number;
  exportedAt: string;
  tables: Record<string, unknown[]>;
}

export async function exportBackup(): Promise<BackupFile> {
  const tables: Record<string, unknown[]> = {};
  for (const name of ALL_TABLES) tables[name] = await db.table(name).toArray();
  return { app: 'domowy-portfel', version: BACKUP_VERSION, exportedAt: new Date().toISOString(), tables };
}

export interface IntegrityIssue {
  level: 'error' | 'warning';
  message: string;
}

/** Sprawdza spójność danych: powiązania transferów, rachunków i kategorii. */
export function checkIntegrity(data: {
  accounts: Account[];
  transactions: Transaction[];
  categories: Category[];
}): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];
  const accIds = new Set(data.accounts.map((a) => a.id));
  const catIds = new Set(data.categories.map((c) => c.id));
  const ids = new Set<string>();
  const transfers = new Map<string, Transaction[]>();
  for (const t of data.transactions) {
    if (ids.has(t.id)) issues.push({ level: 'error', message: `Zduplikowany identyfikator operacji ${t.id}` });
    ids.add(t.id);
    if (!accIds.has(t.accountId)) issues.push({ level: 'error', message: `Operacja „${t.description}” wskazuje nieistniejący rachunek` });
    if (t.categoryId && !catIds.has(t.categoryId)) {
      issues.push({ level: 'warning', message: `Operacja „${t.description}” (${formatDatePL(t.date)}) ma nieznaną kategorię` });
    }
    if (!Number.isInteger(t.amount)) issues.push({ level: 'error', message: `Kwota operacji ${t.id} nie jest liczbą całkowitą groszy` });
    if (t.splits?.length) {
      const sum = t.splits.reduce((s, x) => s + x.amount, 0);
      if (sum !== Math.abs(t.amount)) issues.push({ level: 'error', message: `Podział operacji „${t.description}” nie sumuje się do kwoty` });
    }
    if (t.kind === 'transfer') {
      if (!t.transferId) issues.push({ level: 'error', message: `Transfer „${t.description}” nie ma identyfikatora powiązania` });
      else transfers.set(t.transferId, [...(transfers.get(t.transferId) ?? []), t]);
    }
  }
  for (const [tid, legs] of transfers) {
    if (legs.length > 2) issues.push({ level: 'error', message: `Transfer ${tid} ma ${legs.length} strony zamiast 2` });
    if (legs.length === 2) {
      const [a, b] = legs;
      if (a.accountId === b.accountId) issues.push({ level: 'error', message: `Obie strony transferu „${a.description}” są na tym samym rachunku` });
      if (a.currency === b.currency && a.amount + b.amount !== 0) {
        issues.push({ level: 'error', message: `Strony transferu „${a.description}” mają różne kwoty` });
      }
      if (a.amount > 0 === b.amount > 0) issues.push({ level: 'error', message: `Strony transferu „${a.description}” mają ten sam kierunek` });
      if (!!a.deletedAt !== !!b.deletedAt) issues.push({ level: 'warning', message: `Tylko jedna strona transferu „${a.description}” jest w koszu` });
    } else if (legs.length === 1) {
      issues.push({ level: 'warning', message: `Transfer „${legs[0].description}” (${formatDatePL(legs[0].date)}) czeka na drugą stronę` });
    }
  }
  return issues;
}

export function parseBackup(json: string): BackupFile {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('To nie jest poprawny plik kopii zapasowej (błąd odczytu JSON)');
  }
  const b = data as Partial<BackupFile>;
  if (!b || b.app !== 'domowy-portfel' || typeof b.tables !== 'object' || b.tables === null) {
    throw new Error('To nie jest plik kopii zapasowej Domowego Portfela');
  }
  if (typeof b.version !== 'number' || b.version > BACKUP_VERSION) {
    throw new Error('Kopia pochodzi z nowszej wersji aplikacji – zaktualizuj aplikację i spróbuj ponownie');
  }
  for (const name of ALL_TABLES) {
    if (!Array.isArray(b.tables[name])) throw new Error(`W kopii brakuje tabeli „${name}”`);
  }
  return b as BackupFile;
}

export function backupIssues(b: BackupFile): IntegrityIssue[] {
  return checkIntegrity({
    accounts: b.tables.accounts as Account[],
    transactions: b.tables.transactions as Transaction[],
    categories: b.tables.categories as Category[],
  });
}

/** Zastępuje całą bazę zawartością kopii. Najpierw sprawdza, czy kopia jest spójna. */
export async function restoreBackup(b: BackupFile): Promise<{ transactions: number; accounts: number }> {
  const errors = backupIssues(b).filter((i) => i.level === 'error');
  if (errors.length) throw new Error(`Kopia jest uszkodzona: ${errors[0].message}`);
  await db.transaction('rw', db.tables, async () => {
    for (const name of ALL_TABLES) {
      const t = db.table(name);
      await t.clear();
      await t.bulkPut(b.tables[name] as never[]);
    }
  });
  await logAudit('restore-backup', 'backup', `Odtworzono kopię z ${b.exportedAt}`);
  return { transactions: b.tables.transactions.length, accounts: b.tables.accounts.length };
}

/* ------------------------------ CSV ------------------------------ */

function csvCell(v: string | number | undefined): string {
  const s = v === undefined ? '' : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function transactionsToCsv(
  txs: Transaction[],
  accounts: Account[],
  categories: Category[],
): string {
  const acc = new Map(accounts.map((a) => [a.id, a.name]));
  const cat = new Map(categories.map((c) => [c.id, c.name]));
  const header = ['Data', 'Rachunek', 'Rodzaj', 'Kwota', 'Waluta', 'Kategoria', 'Kontrahent', 'Opis', 'Notatka'];
  const kinds: Record<string, string> = { income: 'Przychód', expense: 'Wydatek', transfer: 'Transfer', adjustment: 'Korekta' };
  const rows = txs
    .filter((t) => !t.deletedAt)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((t) => [
      t.date,
      acc.get(t.accountId) ?? '',
      kinds[t.kind] ?? t.kind,
      (t.amount / 100).toFixed(2).replace('.', ','),
      t.currency,
      t.splits?.length ? t.splits.map((s) => cat.get(s.categoryId) ?? '?').join(' + ') : (t.categoryId ? cat.get(t.categoryId) : '') ?? '',
      t.counterparty ?? '',
      t.description,
      t.note ?? '',
    ]);
  // BOM, żeby Excel poprawnie odczytał polskie znaki
  return '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
}

export function downloadText(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
