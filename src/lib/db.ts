import { shortenId } from './ids';
import Dexie, { type Table } from 'dexie';
import type {
  Account,
  AuditEntry,
  Category,
  DuplicateDecision,
  ImportBatch,
  ImportProfile,
  Rule,
  Settings,
  SyncBase,
  SyncState,
  Transaction,
} from '../types';

export class PortfelDB extends Dexie {
  accounts!: Table<Account, string>;
  transactions!: Table<Transaction, string>;
  categories!: Table<Category, string>;
  rules!: Table<Rule, string>;
  imports!: Table<ImportBatch, string>;
  profiles!: Table<ImportProfile, string>;
  decisions!: Table<DuplicateDecision, string>;
  audit!: Table<AuditEntry, string>;
  settings!: Table<Settings, string>;
  syncBase!: Table<SyncBase, string>;
  syncState!: Table<SyncState, string>;

  constructor(name = 'DomowyPortfel') {
    super(name);
    this.version(1).stores({
      accounts: 'id, order, archived',
      transactions: 'id, accountId, date, transferId, importId, deletedAt, bankId, kind',
      categories: 'id, parentId, kind, order',
      rules: 'id, priority',
      imports: 'id, createdAt',
      profiles: 'id, signature',
      decisions: 'id',
      audit: 'id, at',
      settings: 'id',
    });
    this.version(2).stores({
      syncBase: 'key, collection',
      syncState: 'id',
    });
    // v3: długie identyfikatory decyzji o duplikatach (>100 znaków) blokowały synchronizację – skracamy je.
    this.version(3)
      .stores({})
      .upgrade(async (tx) => {
        const table = tx.table('decisions');
        const rows = (await table.toArray()) as Array<{ id: string }>;
        for (const r of rows) {
          if (r.id.length <= 90) continue;
          await table.delete(r.id);
          await table.put({ ...r, id: shortenId(r.id) });
        }
      });
  }
}

/** Aktywna baza. Zmienna (live binding), żeby testy mogły symulować dwa urządzenia. */
export let db = new PortfelDB();
export function setActiveDb(next: PortfelDB): PortfelDB {
  const prev = db;
  db = next;
  return prev;
}

export const DEFAULT_SETTINGS: Settings = {
  id: 'main',
  walletName: 'Domowy Portfel',
  defaultCurrency: 'PLN',
  theme: 'system',
  userName: 'Ja',
  rates: {},
};

export const ALL_TABLES = [
  'accounts',
  'transactions',
  'categories',
  'rules',
  'imports',
  'profiles',
  'decisions',
  'audit',
  'settings',
] as const;
export type TableName = (typeof ALL_TABLES)[number];
