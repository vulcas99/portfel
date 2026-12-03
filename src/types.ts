export type AccountType = 'osobisty' | 'oszczednosciowy' | 'walutowy' | 'gotowka' | 'skarbonka' | 'inny';

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  osobisty: 'Konto osobiste',
  oszczednosciowy: 'Konto oszczędnościowe',
  walutowy: 'Konto walutowe',
  gotowka: 'Gotówka',
  skarbonka: 'Skarbonka (cel)',
  inny: 'Inne konto',
};

/** Wszystkie kwoty przechowujemy jako liczby całkowite w groszach (1/100 waluty). */
export interface Account {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  openingBalance: number;
  /** Operacje sprzed tej daty nie wchodzą do salda (saldo początkowe obowiązuje na ten dzień). */
  startDate: string;
  accountNumber?: string;
  /** Skarbonka (podkonto) należy do tego rachunku; jej środki nie są częścią salda rachunku głównego. */
  parentId?: string;
  /** Kwota docelowa skarbonki (grosze) – do paska postępu. */
  goalAmount?: number;
  archived: boolean;
  includeInTotal: boolean;
  order: number;
  createdAt: string;
}

export type TxKind = 'income' | 'expense' | 'transfer' | 'adjustment';
export type TxSource = 'manual' | 'import' | 'transfer' | 'adjustment';

export interface Split {
  categoryId: string;
  /** Kwota dodatnia, w groszach. Suma części = |kwota transakcji|. */
  amount: number;
}

export interface Transaction {
  id: string;
  accountId: string;
  /** Data transakcji (RRRR-MM-DD). */
  date: string;
  /** Data księgowania, jeśli bank ją podaje. */
  bookingDate?: string;
  /** Kwota ze znakiem: wydatek ujemna, przychód dodatnia. */
  amount: number;
  currency: string;
  kind: TxKind;
  categoryId?: string;
  splits?: Split[];
  description: string;
  counterparty?: string;
  bankId?: string;
  originalDescription?: string;
  note?: string;
  ruleId?: string;
  /** Wspólny identyfikator dwóch stron tego samego transferu. */
  transferId?: string;
  importId?: string;
  source: TxSource;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  /** Jeśli ustawione – operacja jest w koszu. */
  deletedAt?: string;
}

export interface Category {
  id: string;
  name: string;
  parentId?: string;
  kind: 'expense' | 'income';
  icon: string;
  color: string;
  order: number;
}

export type MatchField = 'description' | 'counterparty' | 'any';
export type MatchType = 'contains' | 'equals' | 'startsWith';

export interface Rule {
  id: string;
  name: string;
  field: MatchField;
  matchType: MatchType;
  pattern: string;
  categoryId: string;
  /** Mniejsza liczba = ważniejsza reguła (sprawdzana wcześniej). */
  priority: number;
  direction: 'any' | 'expense' | 'income';
  active: boolean;
}

export interface LinkedExisting {
  txId: string;
  prevKind: TxKind;
  prevCategoryId?: string;
  prevSplits?: Split[];
  prevTransferId?: string;
}

export interface ImportBatch {
  id: string;
  fileName: string;
  accountId: string;
  createdAt: string;
  createdBy: string;
  rowCount: number;
  importedCount: number;
  duplicateCount: number;
  skippedCount: number;
  errorCount: number;
  transferCount: number;
  encoding?: string;
  undoneAt?: string;
  linkedExisting: LinkedExisting[];
}

export type FieldKey =
  | 'date'
  | 'bookingDate'
  | 'amount'
  | 'debit'
  | 'credit'
  | 'description'
  | 'counterparty'
  | 'bankId'
  | 'currency'
  | 'fee'
  | 'state';

export type ColumnMapping = Partial<Record<FieldKey, string>> & {
  /** Dodatkowe kolumny doklejane do opisu (np. kolejne kolumny „Opis transakcji” w PKO). */
  extra?: string[];
};

export interface ImportProfile {
  id: string;
  name: string;
  /** Podpis nagłówków pliku – po nim rozpoznajemy ten sam format przy kolejnym imporcie. */
  signature: string;
  mapping: ColumnMapping;
  accountId?: string;
  updatedAt: string;
}

export interface DuplicateDecision {
  /** Odcisk palca operacji (patrz importer.ts). */
  id: string;
  decision: 'import' | 'skip';
  at: string;
}

export interface AuditEntry {
  id: string;
  at: string;
  user: string;
  action: string;
  entity: string;
  entityId?: string;
  summary: string;
}

export interface Settings {
  id: 'main';
  walletName: string;
  defaultCurrency: string;
  theme: 'system' | 'light' | 'dark';
  userName: string;
  /** Kursy ręczne: ile jednostek waluty domyślnej przypada na 1 jednostkę danej waluty. */
  rates: Record<string, number>;
  pinHash?: string;
  pinSalt?: string;
  lastBackupAt?: string;
}

/** Ostatnio zsynchronizowany stan rekordu (do wykrywania zmian i scalania). Nie wchodzi do kopii zapasowej. */
export interface SyncBase {
  key: string;
  collection: string;
  id: string;
  version: number;
  /** null = rekord usunięty na serwerze. */
  data: Record<string, unknown> | null;
}

export interface SyncState {
  id: 'main';
  householdId?: string;
  lastSeq: number;
  lastSyncAt?: string;
}
