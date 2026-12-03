import Papa from 'papaparse';
import type {
  Account,
  ColumnMapping,
  DuplicateDecision,
  FieldKey,
  ImportBatch,
  ImportProfile,
  LinkedExisting,
  Rule,
  Transaction,
} from '../types';
import { db } from './db';
import { diffDays, parseDate } from './dates';
import { uid, shortenId } from './ids';
import { parseAmount } from './money';
import { digitsOnly, normalize, similarity } from './text';
import { findRule } from './rules';
import { currentUser, logAudit } from './repo';

/* ------------------------------------------------------------------ */
/*  Odczyt pliku                                                       */
/* ------------------------------------------------------------------ */

export function decodeBytes(buf: ArrayBuffer): { text: string; encoding: string } {
  const bytes = new Uint8Array(buf);
  try {
    let text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { text, encoding: 'UTF-8' };
  } catch {
    // Starsze eksporty bankowe (np. PKO, mBank) bywają w Windows-1250.
    try {
      return { text: new TextDecoder('windows-1250').decode(bytes), encoding: 'Windows-1250' };
    } catch {
      return { text: new TextDecoder('iso-8859-2').decode(bytes), encoding: 'ISO-8859-2' };
    }
  }
}

export interface ParsedFile {
  delimiter: string;
  headerRowIndex: number;
  headers: string[];
  rows: string[][];
  preamble: string[][];
  /** Dla plików PDF: informacje z wyciągu. */
  pdf?: { accountNumbers: string[]; balanceCheck?: { checked: number; mismatches: number }; pages: number };
}

function scoreDelimiter(text: string, delimiter: string): number {
  const sample = text.split(/\r?\n/).slice(0, 60).join('\n');
  const res = Papa.parse<string[]>(sample, { delimiter, skipEmptyLines: 'greedy' });
  const freq = new Map<number, number>();
  for (const r of res.data) freq.set(r.length, (freq.get(r.length) ?? 0) + 1);
  let bestLen = 0;
  let bestCount = 0;
  for (const [len, count] of freq) {
    if (len >= 2 && count * len > bestCount * bestLen) {
      bestLen = len;
      bestCount = count;
    }
  }
  return bestCount * bestLen;
}

const HEADER_HINTS = [
  'data',
  'date',
  'kwota',
  'amount',
  'opis',
  'description',
  'tytul',
  'saldo',
  'balance',
  'waluta',
  'currency',
  'nadawca',
  'odbiorca',
  'kontrahent',
  'typ',
  'type',
  'fee',
  'state',
];

function headerScore(row: string[]): number {
  let score = 0;
  for (const cell of row) {
    const n = normalize(cell);
    if (!n) continue;
    if (HEADER_HINTS.some((h) => n === h || n.startsWith(h + ' ') || n.endsWith(' ' + h) || n.includes(h))) score++;
  }
  return score;
}

function uniqueHeaders(raw: string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    let name = h.replace(/^#/, '').trim();
    if (!name) name = `Kolumna ${i + 1}`;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n > 1 ? `${name} (${n})` : name;
  });
}

export function parseCsvText(text: string): ParsedFile {
  const delimiters = [';', ',', '\t'];
  let best = ';';
  let bestScore = -1;
  for (const d of delimiters) {
    const s = scoreDelimiter(text, d);
    if (s > bestScore) {
      best = d;
      bestScore = s;
    }
  }
  const res = Papa.parse<string[]>(text, { delimiter: best, skipEmptyLines: 'greedy' });
  const all = res.data.map((r) => r.map((c) => (c ?? '').trim()));
  if (all.length === 0) throw new Error('Plik jest pusty');

  let headerIdx = -1;
  let top = 0;
  for (let i = 0; i < Math.min(all.length, 40); i++) {
    const nonEmpty = all[i].filter((c) => c !== '').length;
    if (nonEmpty < 2) continue;
    const s = headerScore(all[i]);
    if (s > top) {
      top = s;
      headerIdx = i;
    }
  }
  if (headerIdx < 0) headerIdx = all.findIndex((r) => r.filter((c) => c !== '').length >= 3);
  if (headerIdx < 0) throw new Error('Nie znaleziono wiersza nagłówków – czy to na pewno plik CSV z banku?');

  const headers = uniqueHeaders(all[headerIdx]);
  const width = headers.length;
  const rows = all
    .slice(headerIdx + 1)
    .filter((r) => r.some((c) => c !== ''))
    // pomijamy wiersze podsumowań, które mają tylko 1–2 wypełnione komórki
    .filter((r) => r.filter((c) => c !== '').length >= 2)
    .map((r) => (r.length >= width ? r.slice(0, Math.max(width, r.length)) : [...r, ...Array(width - r.length).fill('')]));
  return { delimiter: best, headerRowIndex: headerIdx, headers, rows, preamble: all.slice(0, headerIdx) };
}

/* ------------------------------------------------------------------ */
/*  Mapowanie kolumn                                                   */
/* ------------------------------------------------------------------ */

export const FIELD_LABELS: Record<FieldKey, string> = {
  date: 'Data transakcji',
  bookingDate: 'Data księgowania',
  amount: 'Kwota',
  debit: 'Obciążenia (wydatki)',
  credit: 'Uznania (wpływy)',
  description: 'Opis / tytuł',
  counterparty: 'Kontrahent',
  bankId: 'Identyfikator bankowy',
  currency: 'Waluta',
  fee: 'Prowizja',
  state: 'Status',
};

function find(headers: string[], exact: string[], opts: { startsWith?: string[]; exclude?: RegExp } = {}): string | undefined {
  const norm = headers.map((h) => normalize(h));
  for (const e of exact) {
    const i = norm.findIndex((n) => n === e);
    if (i >= 0) return headers[i];
  }
  for (const s of opts.startsWith ?? []) {
    const i = norm.findIndex((n) => n.startsWith(s) && !(opts.exclude && opts.exclude.test(n)));
    if (i >= 0) return headers[i];
  }
  return undefined;
}

export function detectMapping(headers: string[]): ColumnMapping {
  const m: ColumnMapping = {};
  m.date = find(headers, ['data operacji', 'data transakcji', 'started date', 'data zlecenia', 'data', 'date']);
  m.bookingDate = find(headers, ['data ksiegowania', 'completed date', 'data waluty', 'data rozliczenia', 'booking date']);
  if (!m.date && m.bookingDate) {
    m.date = m.bookingDate;
    m.bookingDate = undefined;
  }
  m.amount = find(
    headers,
    ['kwota transakcji waluta rachunku', 'kwota operacji', 'kwota', 'amount', 'wartosc'],
    { startsWith: ['kwota'], exclude: /blokad|waluc|saldo/ },
  );
  if (!m.amount) {
    m.debit = find(headers, ['obciazenia', 'winien', 'wydatki', 'debit', 'kwota obciazenia']);
    m.credit = find(headers, ['uznania', 'ma', 'wplywy', 'credit', 'kwota uznania']);
  }
  m.description = find(headers, ['tytul', 'opis transakcji', 'description', 'tytul operacji', 'opis', 'szczegoly', 'title'], {
    startsWith: ['opis', 'tytul'],
  });
  m.counterparty = find(
    headers,
    ['nadawca odbiorca', 'dane kontrahenta', 'kontrahent', 'nazwa odbiorcy', 'odbiorca', 'nadawca', 'counterparty', 'merchant'],
  );
  m.bankId = find(headers, [
    'nr transakcji',
    'numer transakcji',
    'id transakcji',
    'identyfikator transakcji',
    'identyfikator',
    'numer referencyjny',
    'referencje',
    'reference',
    'transaction id',
  ]);
  m.currency = find(headers, ['waluta', 'currency']);
  m.fee = find(headers, ['fee', 'prowizja', 'oplata']);
  m.state = find(headers, ['state', 'status']);

  // Dodatkowe kolumny opisu: pozostałe kolumny „opisowe” oraz puste nagłówki zaraz po opisie (układ PKO).
  const extra: string[] = [];
  const used = new Set(Object.values(m).filter((v): v is string => typeof v === 'string'));
  headers.forEach((h, i) => {
    if (used.has(h)) return;
    const n = normalize(h);
    const descIdx = m.description ? headers.indexOf(m.description) : -1;
    const isBlankAfterDesc = /^kolumna \d+/.test(n) && descIdx >= 0 && i > descIdx;
    const isDescLike = /^(opis operacji|opis transakcji|szczegoly|lokalizacja|tytul)/.test(n);
    if (isBlankAfterDesc || isDescLike) extra.push(h);
  });
  if (extra.length) m.extra = extra;
  for (const k of Object.keys(m) as (keyof ColumnMapping)[]) if (m[k] === undefined) delete m[k];
  return m;
}

export function signatureOf(headers: string[]): string {
  return headers.map((h) => normalize(h)).join('|');
}

export function mappingIsUsable(m: ColumnMapping): string | null {
  if (!m.date) return 'Wskaż kolumnę z datą transakcji';
  if (!m.amount && !(m.debit || m.credit)) return 'Wskaż kolumnę z kwotą (albo osobno obciążenia i uznania)';
  return null;
}

/* ------------------------------------------------------------------ */
/*  Normalizacja wierszy                                               */
/* ------------------------------------------------------------------ */

export interface NormRow {
  rowNo: number;
  date: string | null;
  bookingDate?: string;
  amount: number | null;
  currency?: string;
  description: string;
  counterparty?: string;
  bankId?: string;
  state?: string;
  errors: string[];
  skippedReason?: string;
}

const OK_STATES = ['completed', 'zrealizowana', 'zrealizowany', 'wykonana', 'zaksiegowana', 'zaksiegowany', 'booked', 'done', ''];

const LABEL_PREFIX = /^(tytu[łl]|lokalizacja|adres|miasto|kraj|nazwa odbiorcy|nazwa nadawcy|opis)\s*:\s*/i;

/** Usuwa puste etykiety i prefiksy typu „Tytuł:”, „Lokalizacja: Adres:” z opisów bankowych (np. PKO). */
export function cleanDescriptionPart(part: string): string {
  let t = part.trim();
  if (/^[^:]{1,40}:\s*$/.test(t)) return '';
  for (let i = 0; i < 3 && LABEL_PREFIX.test(t); i++) t = t.replace(LABEL_PREFIX, '');
  return t.trim();
}

export function normalizeRows(parsed: ParsedFile, mapping: ColumnMapping): NormRow[] {
  const idx = (name?: string) => (name ? parsed.headers.indexOf(name) : -1);
  const iDate = idx(mapping.date);
  const iBook = idx(mapping.bookingDate);
  const iAmt = idx(mapping.amount);
  const iDeb = idx(mapping.debit);
  const iCred = idx(mapping.credit);
  const iDesc = idx(mapping.description);
  const iCp = idx(mapping.counterparty);
  const iId = idx(mapping.bankId);
  const iCur = idx(mapping.currency);
  const iFee = idx(mapping.fee);
  const iState = idx(mapping.state);
  const iExtra = (mapping.extra ?? []).map((n) => idx(n)).filter((i) => i >= 0);

  return parsed.rows.map((r, n): NormRow => {
    const rowNo = parsed.headerRowIndex + 2 + n;
    const errors: string[] = [];
    const get = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');

    let date = iDate >= 0 ? parseDate(get(iDate)) : null;
    const bookingDate = iBook >= 0 ? (parseDate(get(iBook)) ?? undefined) : undefined;
    if (!date && bookingDate) date = bookingDate;
    if (!date) errors.push(get(iDate) ? `Nieczytelna data: „${get(iDate)}”` : 'Brak daty');

    let amount: number | null = null;
    if (iAmt >= 0) {
      amount = parseAmount(get(iAmt));
      if (amount === null) errors.push(get(iAmt) ? `Nieczytelna kwota: „${get(iAmt)}”` : 'Brak kwoty');
    } else if (iDeb >= 0 || iCred >= 0) {
      const d = parseAmount(get(iDeb));
      const c = parseAmount(get(iCred));
      if (d === null && c === null) errors.push('Brak kwoty');
      else amount = (c ?? 0) - Math.abs(d ?? 0);
    }
    if (amount !== null && iFee >= 0) {
      const fee = parseAmount(get(iFee));
      if (fee) amount -= Math.abs(fee);
    }
    if (amount === 0) errors.push('Kwota równa zero');

    const descParts = [get(iDesc), ...iExtra.map((i) => get(i))].map(cleanDescriptionPart).filter((x) => x && x !== '-');
    const description = descParts.join(' · ');
    const counterparty = get(iCp) || undefined;
    const state = get(iState);
    const skippedReason = iState >= 0 && !OK_STATES.includes(normalize(state)) ? `Status „${state}” – operacja niezrealizowana` : undefined;

    return {
      rowNo,
      date,
      bookingDate,
      amount,
      currency: get(iCur) ? get(iCur).toUpperCase() : undefined,
      description,
      counterparty,
      bankId: get(iId) || undefined,
      state: state || undefined,
      errors,
      skippedReason,
    };
  });
}

/* ------------------------------------------------------------------ */
/*  Podgląd importu: duplikaty, transfery, kategorie                   */
/* ------------------------------------------------------------------ */

export type PreviewStatus = 'new' | 'duplicate' | 'suspected' | 'error' | 'skipped';

export interface DuplicateMatch {
  txId: string;
  level: 'certain' | 'suspected';
  reason: string;
}

export interface TransferMatch {
  txId: string;
  accountId: string;
  level: 'strong' | 'suggested';
  reason: string;
}

export interface PreviewRow {
  index: number;
  row: NormRow;
  status: PreviewStatus;
  match?: DuplicateMatch;
  /** Czy zapisać ten wiersz (użytkownik może zmienić). */
  decision: 'import' | 'skip';
  categoryId?: string;
  ruleId?: string;
  transfer?: TransferMatch;
  /** Czy połączyć z drugą stroną transferu (użytkownik może zmienić). */
  linkTransfer: boolean;
  /** Wiersz wygląda na przelew na własny rachunek, ale drugiej strony jeszcze nie ma. */
  lonelyTransfer?: { accountId: string; reason: string };
  /** Rachunek, na którym utworzyć drugą stronę przelewu własnego (wybór użytkownika, np. rachunek oszczędnościowy). */
  counterAccountId?: string;
  /** Użytkownik wyłączył zapis jako transfer własny (wiersz trafi jako zwykły wydatek/przychód). */
  lonelyOff?: boolean;
  beforeStart?: boolean;
}

export interface PreviewInput {
  rows: NormRow[];
  account: Account;
  accounts: Account[];
  existing: Transaction[];
  rules: Rule[];
  decisions: Map<string, DuplicateDecision>;
}

export function rowFingerprint(accountId: string, r: Pick<NormRow, 'date' | 'amount' | 'description' | 'counterparty'>): string {
  const text = normalize(`${r.counterparty ?? ''} ${r.description}`);
  return `${accountId}|${r.date}|${r.amount}|${text}`;
}

export function decisionKey(fingerprint: string, txId: string): string {
  return shortenId(`${fingerprint}>${txId}`);
}

function minDateDiff(
  a: { date: string; bookingDate?: string },
  b: { date: string; bookingDate?: string },
): number {
  const as = [a.date, a.bookingDate].filter(Boolean) as string[];
  const bs = [b.date, b.bookingDate].filter(Boolean) as string[];
  let best = Infinity;
  for (const x of as) for (const y of bs) best = Math.min(best, Math.abs(diffDays(x, y)));
  return best;
}

/** Przelewy na cele/skarbonki w ramach tego samego banku – pieniądze zostają „w rodzinie”, więc to nie wydatek. */
const GOAL_PHRASES = ['wplata na cel', 'wyplata z celu', 'wplata na skarbonke', 'wyplata ze skarbonki', 'wplata na lokate', 'przelew na oszczednosci'];

const OWN_TRANSFER_PHRASES = [
  'przelew wlasny',
  'przelew miedzy kontami',
  'przelew na rachunek wlasny',
  'przelew wewnetrzny',
  'transfer wewnetrzny',
  'przelew na konto oszczednosciowe',
  'own account',
  'internal transfer',
];

interface Hint {
  phrase: boolean;
  accountNumberOf?: Account;
  nameOf?: Account;
}

function ownTransferHint(text: string, thisAccountId: string, accounts: Account[]): Hint {
  const n = normalize(text);
  const digits = digitsOnly(text);
  const hint: Hint = { phrase: OWN_TRANSFER_PHRASES.some((p) => n.includes(p)) };
  for (const a of accounts) {
    if (a.id === thisAccountId || a.archived) continue;
    const num = digitsOnly(a.accountNumber);
    if (num.length >= 10 && digits.includes(num.slice(-16))) hint.accountNumberOf = a;
    const name = normalize(a.name.replace(/\(demo\)/i, ''));
    if (name.length >= 4 && n.includes(name)) hint.nameOf = hint.nameOf ?? a;
    else {
      // pierwszy człon nazwy, np. „Revolut” z „Revolut – konto EUR”
      const first = name.split(' ')[0];
      if (first && first.length >= 5 && n.includes(first)) hint.nameOf = hint.nameOf ?? a;
    }
  }
  return hint;
}

export function buildPreview(input: PreviewInput): PreviewRow[] {
  const { account, accounts, rules } = input;
  const consumedDup = new Set<string>();
  const consumedTransfer = new Set<string>();

  const sameAccount = input.existing.filter((t) => t.accountId === account.id && !t.deletedAt);
  const byAmount = new Map<number, Transaction[]>();
  for (const t of sameAccount) {
    const arr = byAmount.get(t.amount) ?? [];
    arr.push(t);
    byAmount.set(t.amount, arr);
  }

  // Kandydaci do transferu: operacje na innych rachunkach, które nie są jeszcze sparowane.
  const legCount = new Map<string, number>();
  for (const t of input.existing) if (t.transferId && !t.deletedAt) legCount.set(t.transferId, (legCount.get(t.transferId) ?? 0) + 1);
  const otherCandidates = input.existing.filter(
    (t) =>
      !t.deletedAt &&
      t.accountId !== account.id &&
      (((t.kind === 'income' || t.kind === 'expense') && !t.transferId) || (t.kind === 'transfer' && t.transferId && legCount.get(t.transferId) === 1)),
  );
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const seenBankIds = new Set<string>();
  const out: PreviewRow[] = [];

  input.rows.forEach((row, index) => {
    const base: PreviewRow = { index, row, status: 'new', decision: 'import', linkTransfer: false };

    if (row.skippedReason) return void out.push({ ...base, status: 'skipped', decision: 'skip' });
    if (row.errors.length || row.date === null || row.amount === null) {
      return void out.push({ ...base, status: 'error', decision: 'skip' });
    }
    const date = row.date;
    const amount = row.amount;
    const currency = row.currency || account.currency;
    if (row.currency && row.currency !== account.currency) {
      row.errors.push(`Waluta ${row.currency} nie zgadza się z walutą rachunku (${account.currency})`);
      return void out.push({ ...base, status: 'error', decision: 'skip' });
    }
    if (row.bankId) {
      if (seenBankIds.has(row.bankId)) {
        return void out.push({
          ...base,
          status: 'duplicate',
          decision: 'skip',
          match: { txId: '', level: 'certain', reason: 'Ten sam identyfikator bankowy występuje w pliku wcześniej' },
        });
      }
      seenBankIds.add(row.bankId);
    }
    const beforeStart = date < account.startDate;
    const text = `${row.counterparty ?? ''} ${row.description}`.trim();

    // ---- kategoria (potrzebna także, gdy użytkownik zdecyduje się zaimportować podejrzany duplikat) ----
    const rule = findRule(rules, { description: row.description, counterparty: row.counterparty, amount });

    // ---- duplikaty ----
    type Best = { tx: Transaction; level: 'certain' | 'suspected'; score: number; reason: string };
    let best = null as Best | null;
    for (const c of byAmount.get(amount) ?? []) {
      if (consumedDup.has(c.id) || c.currency !== currency) continue;
      if (row.bankId && c.bankId) {
        if (row.bankId === c.bankId) {
          best = { tx: c, level: 'certain', score: 1000, reason: 'Ten sam identyfikator bankowy' };
          break;
        }
        continue; // różne identyfikatory – to na pewno różne operacje
      }
      const dd = minDateDiff({ date, bookingDate: row.bookingDate }, c);
      if (dd > 3) continue;
      const cText = `${c.counterparty ?? ''} ${c.description}`.trim();
      const sim = Math.max(similarity(text, cText), c.originalDescription ? similarity(text, c.originalDescription) : 0);
      let cand = null as Best | null;
      if (dd === 0 && sim >= 0.8) {
        cand = { tx: c, level: 'certain', score: 900 + sim * 10, reason: 'Ta sama data, kwota i opis' };
      } else if (dd <= 3 && (sim >= 0.4 || (dd === 0 && c.source === 'manual'))) {
        cand = {
          tx: c,
          level: 'suspected',
          score: 500 - dd * 10 + sim * 10,
          reason:
            dd === 0
              ? c.source === 'manual'
                ? 'Ta sama data i kwota co operacja wpisana ręcznie'
                : 'Ta sama data i kwota, podobny opis'
              : `Ta sama kwota, data różni się o ${dd} dn., podobny opis`,
        };
      }
      if (cand && (!best || cand.score > best.score)) best = cand;
    }
    if (best) {
      consumedDup.add(best.tx.id);
      const decisionId = decisionKey(rowFingerprint(account.id, row), best.tx.id);
      const stored = input.decisions.get(decisionId);
      const defaultDecision: 'import' | 'skip' = best.level === 'certain' ? 'skip' : 'import';
      return void out.push({
        ...base,
        status: best.level === 'certain' ? 'duplicate' : 'suspected',
        match: { txId: best.tx.id, level: best.level, reason: best.reason },
        decision: stored ? stored.decision : defaultDecision,
        categoryId: rule?.categoryId,
        ruleId: rule?.id,
        beforeStart,
      });
    }

    const withCat: PreviewRow = { ...base, categoryId: rule?.categoryId, ruleId: rule?.id, beforeStart };

    // ---- transfer własny ----
    const hint = ownTransferHint(text, account.id, accounts);
    const cands: { tx: Transaction; dd: number }[] = [];
    for (const c of otherCandidates) {
      if (consumedTransfer.has(c.id) || c.currency !== currency || c.amount !== -amount) continue;
      const dd = minDateDiff({ date, bookingDate: row.bookingDate }, c);
      if (dd <= 3) cands.push({ tx: c, dd });
    }
    if (cands.length) {
      cands.sort((a, b) => a.dd - b.dd);
      const top = cands[0];
      const unique = cands.length === 1 || cands[1].dd > top.dd;
      const other = accountById.get(top.tx.accountId);
      const candHint = ownTransferHint(
        `${top.tx.counterparty ?? ''} ${top.tx.description}`,
        top.tx.accountId,
        accounts,
      );
      const hasHint =
        hint.phrase ||
        candHint.phrase ||
        hint.accountNumberOf?.id === top.tx.accountId ||
        hint.nameOf?.id === top.tx.accountId ||
        candHint.nameOf?.id === account.id ||
        candHint.accountNumberOf?.id === account.id ||
        top.tx.kind === 'transfer';
      const strong = unique && top.dd <= 2 && hasHint;
      consumedTransfer.add(top.tx.id);
      withCat.transfer = {
        txId: top.tx.id,
        accountId: top.tx.accountId,
        level: strong ? 'strong' : 'suggested',
        reason: `${amount < 0 ? 'Wpływ' : 'Wypłata'} tej samej kwoty na rachunku „${other?.name ?? '?'}” (${
          top.dd === 0 ? 'ten sam dzień' : `różnica ${top.dd} dn.`
        })${strong ? '' : ' – potwierdź'}`,
      };
      withCat.linkTransfer = strong;
    } else if (hint.accountNumberOf) {
      withCat.lonelyTransfer = {
        accountId: hint.accountNumberOf.id,
        reason: `Numer rachunku „${hint.accountNumberOf.name}” w opisie – druga strona pojawi się po imporcie tamtego rachunku`,
      };
    } else if (GOAL_PHRASES.some((p) => normalize(text).includes(p))) {
      withCat.lonelyTransfer = {
        accountId: '',
        reason: 'Przelew na/z celu oszczędnościowego w tym samym banku – zapisany jako transfer własny, nie jako wydatek',
      };
    }
    out.push(withCat);
  });
  return out;
}

export function previewCounts(rows: PreviewRow[]) {
  const c = { total: rows.length, willImport: 0, duplicates: 0, suspected: 0, errors: 0, skipped: 0, transfers: 0, beforeStart: 0 };
  for (const r of rows) {
    if (r.status === 'duplicate') c.duplicates++;
    else if (r.status === 'suspected') c.suspected++;
    else if (r.status === 'error') c.errors++;
    else if (r.status === 'skipped') c.skipped++;
    if (r.decision === 'import' && r.status !== 'error' && r.status !== 'skipped') {
      c.willImport++;
      if ((r.transfer && r.linkTransfer) || (r.lonelyTransfer && !r.lonelyOff)) c.transfers++;
      if (r.beforeStart) c.beforeStart++;
    }
  }
  return c;
}

/* ------------------------------------------------------------------ */
/*  Zapis importu i cofanie                                            */
/* ------------------------------------------------------------------ */

export interface CommitInput {
  fileName: string;
  accountId: string;
  rows: PreviewRow[];
  encoding?: string;
  profile?: { name: string; signature: string; mapping: ColumnMapping };
}

export async function loadPreviewContext(accountId: string) {
  const [accounts, existing, rules, decisions] = await Promise.all([
    db.accounts.toArray(),
    db.transactions.filter((t) => !t.deletedAt).toArray(),
    db.rules.toArray(),
    db.decisions.toArray(),
  ]);
  const account = accounts.find((a) => a.id === accountId);
  if (!account) throw new Error('Nie znaleziono rachunku');
  return { account, accounts, existing, rules, decisions: new Map(decisions.map((d) => [d.id, d])) };
}

export async function commitImport(input: CommitInput): Promise<ImportBatch> {
  const user = await currentUser();
  const now = new Date().toISOString();
  const batchId = uid();
  const linked: LinkedExisting[] = [];
  const account = await db.accounts.get(input.accountId);
  if (!account) throw new Error('Nie znaleziono rachunku');

  const toImport = input.rows.filter((r) => r.decision === 'import' && (r.status === 'new' || r.status === 'suspected' || r.status === 'duplicate'));
  let transferCount = 0;
  let importedCount = 0;

  await db.transaction('rw', db.transactions, db.imports, db.profiles, db.decisions, db.accounts, async () => {
    for (const p of toImport) {
      const r = p.row;
      if (r.date === null || r.amount === null) continue;
      let kind: Transaction['kind'] = r.amount > 0 ? 'income' : 'expense';
      let transferId: string | undefined;
      let counterAccountId: string | undefined;

      if (p.transfer && p.linkTransfer) {
        const other = await db.transactions.get(p.transfer.txId);
        const free = other && !other.deletedAt && (!other.transferId || other.kind === 'transfer');
        if (other && free) {
          transferId = other.transferId ?? uid();
          if (!other.transferId || other.kind !== 'transfer') {
            linked.push({
              txId: other.id,
              prevKind: other.kind,
              prevCategoryId: other.categoryId,
              prevSplits: other.splits,
              prevTransferId: other.transferId,
            });
            await db.transactions.put({
              ...other,
              kind: 'transfer',
              transferId,
              categoryId: undefined,
              splits: undefined,
              ruleId: undefined,
              updatedAt: now,
              updatedBy: user,
            });
          }
          kind = 'transfer';
          transferCount++;
        }
      } else if (p.lonelyTransfer && !p.lonelyOff) {
        kind = 'transfer';
        transferId = uid();
        transferCount++;
        counterAccountId = p.counterAccountId;
      }

      const tx: Transaction = {
        id: uid(),
        accountId: input.accountId,
        date: r.date,
        bookingDate: r.bookingDate,
        amount: r.amount,
        currency: r.currency || account.currency,
        kind,
        categoryId: kind === 'transfer' ? undefined : p.categoryId,
        ruleId: kind === 'transfer' ? undefined : p.ruleId,
        description: r.description || r.counterparty || 'Operacja z importu',
        counterparty: r.counterparty,
        bankId: r.bankId,
        originalDescription: [r.counterparty, r.description].filter(Boolean).join(' · ') || undefined,
        transferId,
        importId: batchId,
        source: 'import',
        createdAt: now,
        updatedAt: now,
        updatedBy: user,
      };
      await db.transactions.add(tx);
      importedCount++;
      if (counterAccountId && transferId) {
        const ca = await db.accounts.get(counterAccountId);
        if (ca && ca.id !== tx.accountId && ca.currency === tx.currency) {
          await db.transactions.add({
            ...tx,
            id: uid(),
            accountId: ca.id,
            amount: -tx.amount,
            currency: ca.currency,
            bankId: undefined,
            source: 'import',
          });
        }
      }
    }

    // Zapamiętane decyzje użytkownika w sprawie duplikatów (tylko dla dopasowań do istniejących operacji).
    const decisions: DuplicateDecision[] = [];
    for (const p of input.rows) {
      if (!p.match || !p.match.txId) continue;
      const defaultDecision = p.match.level === 'certain' ? 'skip' : 'import';
      if (p.decision !== defaultDecision || p.match.level === 'suspected') {
        decisions.push({ id: decisionKey(rowFingerprint(input.accountId, p.row), p.match.txId), decision: p.decision, at: now });
      }
    }
    if (decisions.length) await db.decisions.bulkPut(decisions);

    if (input.profile) {
      const existing = await db.profiles.where('signature').equals(input.profile.signature).first();
      const profile: ImportProfile = {
        id: existing?.id ?? uid(),
        name: existing?.name ?? input.profile.name,
        signature: input.profile.signature,
        mapping: input.profile.mapping,
        accountId: input.accountId,
        updatedAt: now,
      };
      await db.profiles.put(profile);
    }

    const counts = previewCounts(input.rows);
    const batch: ImportBatch = {
      id: batchId,
      fileName: input.fileName,
      accountId: input.accountId,
      createdAt: now,
      createdBy: user,
      rowCount: input.rows.length,
      importedCount,
      duplicateCount: counts.duplicates,
      skippedCount: counts.skipped,
      errorCount: counts.errors,
      transferCount,
      encoding: input.encoding,
      linkedExisting: linked,
    };
    await db.imports.add(batch);
  });

  await logAudit('import', 'import', `Import „${input.fileName}”: dodano ${importedCount}`, batchId, user);
  const saved = await db.imports.get(batchId);
  if (!saved) throw new Error('Nie udało się zapisać importu');
  return saved;
}

/** Cofa import: usuwa operacje z tego importu i przywraca stan operacji, które zostały z nimi połączone jako transfery. */
export async function undoImport(batchId: string): Promise<{ removed: number; restored: number }> {
  const batch = await db.imports.get(batchId);
  if (!batch) throw new Error('Nie znaleziono importu');
  if (batch.undoneAt) throw new Error('Ten import został już cofnięty');
  const user = await currentUser();
  const now = new Date().toISOString();
  let removed = 0;
  let restored = 0;
  await db.transaction('rw', db.transactions, db.imports, async () => {
    const created = await db.transactions.where('importId').equals(batchId).toArray();
    removed = created.length;
    await db.transactions.bulkDelete(created.map((t) => t.id));
    for (const l of batch.linkedExisting) {
      const t = await db.transactions.get(l.txId);
      if (!t) continue;
      const next: Transaction = {
        ...t,
        kind: l.prevKind,
        categoryId: l.prevCategoryId,
        splits: l.prevSplits,
        transferId: l.prevTransferId,
        updatedAt: now,
        updatedBy: user,
      };
      if (!l.prevTransferId) delete next.transferId;
      await db.transactions.put(next);
      restored++;
    }
    await db.imports.put({ ...batch, undoneAt: now });
  });
  await logAudit('undo-import', 'import', `Cofnięto import „${batch.fileName}” (${removed} operacji)`, batchId, user);
  return { removed, restored };
}
