import { DEFAULT_SETTINGS, type PortfelDB } from '../lib/db';
import type { Settings } from '../types';
import type { Data } from './canon';

export type Collection =
  | 'accounts'
  | 'transactions'
  | 'categories'
  | 'rules'
  | 'imports'
  | 'profiles'
  | 'decisions'
  | 'audit'
  | 'settings';

export interface Adapter {
  collection: Collection;
  /** Ustawienia nigdy nie są usuwane przez synchronizację. */
  neverDelete?: boolean;
  list(db: PortfelDB): Promise<Array<{ id: string; data: Data }>>;
  get(db: PortfelDB, id: string): Promise<Data | undefined>;
  put(db: PortfelDB, id: string, data: Data): Promise<void>;
  remove(db: PortfelDB, id: string): Promise<void>;
}

function tableAdapter(collection: Exclude<Collection, 'settings'>): Adapter {
  return {
    collection,
    async list(db) {
      const rows = (await db.table(collection).toArray()) as Array<{ id: string }>;
      return rows.map((r) => ({ id: r.id, data: r as unknown as Data }));
    },
    async get(db, id) {
      return (await db.table(collection).get(id)) as Data | undefined;
    },
    async put(db, id, data) {
      await db.table(collection).put({ ...data, id });
    },
    async remove(db, id) {
      await db.table(collection).delete(id);
    },
  };
}

/** Ze wspólnych ustawień synchronizujemy tylko nazwę Portfela, walutę i kursy. Motyw, PIN i imię zostają na urządzeniu. */
const SETTINGS_ID = 'main';
function settingsData(s: Settings): Data {
  return { walletName: s.walletName, defaultCurrency: s.defaultCurrency, rates: s.rates ?? {} };
}

const settingsAdapter: Adapter = {
  collection: 'settings',
  neverDelete: true,
  async list(db) {
    const s = await db.settings.get(SETTINGS_ID);
    return s ? [{ id: SETTINGS_ID, data: settingsData(s) }] : [];
  },
  async get(db, id) {
    if (id !== SETTINGS_ID) return undefined;
    const s = await db.settings.get(SETTINGS_ID);
    return s ? settingsData(s) : undefined;
  },
  async put(db, id, data) {
    if (id !== SETTINGS_ID) return;
    const cur = (await db.settings.get(SETTINGS_ID)) ?? DEFAULT_SETTINGS;
    await db.settings.put({
      ...cur,
      id: 'main',
      walletName: typeof data.walletName === 'string' ? data.walletName : cur.walletName,
      defaultCurrency: typeof data.defaultCurrency === 'string' ? data.defaultCurrency : cur.defaultCurrency,
      rates: (data.rates as Record<string, number> | undefined) ?? cur.rates,
    });
  },
  async remove() {
    /* nigdy */
  },
};

export const ADAPTERS: Adapter[] = [
  tableAdapter('accounts'),
  tableAdapter('categories'),
  tableAdapter('rules'),
  tableAdapter('profiles'),
  tableAdapter('imports'),
  tableAdapter('transactions'),
  tableAdapter('decisions'),
  tableAdapter('audit'),
  settingsAdapter,
];

export const ADAPTER_BY_NAME: Record<string, Adapter> = Object.fromEntries(ADAPTERS.map((a) => [a.collection, a]));

/** Tabele Dexie dotykane przez synchronizację (do transakcji). */
export const SYNC_TABLES = [
  'accounts',
  'transactions',
  'categories',
  'rules',
  'imports',
  'profiles',
  'decisions',
  'audit',
  'settings',
  'syncBase',
  'syncState',
] as const;
