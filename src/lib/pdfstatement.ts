import { parseAmount } from './money';
import { isValidISO, parseDate } from './dates';
import { digitsOnly, normalize } from './text';

/** Fragment tekstu z PDF z pozycją na stronie (współrzędne jak w pdf.js: y rośnie ku górze). */
export interface PdfItem {
  str: string;
  x: number;
  y: number;
  w: number;
}
export interface PdfPage {
  items: PdfItem[];
}

export interface BalanceCheck {
  checked: number;
  mismatches: number;
}

export interface StatementResult {
  headers: string[];
  rows: string[][];
  /** Numery rachunków znalezione w nagłówku wyciągu (same cyfry). */
  accountNumbers: string[];
  balanceCheck?: BalanceCheck;
  pages: number;
}

/* ------------------------------------------------------------------ */
/*  Linie i komórki                                                    */
/* ------------------------------------------------------------------ */

interface Cell {
  x: number;
  x2: number;
  text: string;
}
interface Line {
  y: number;
  cells: Cell[];
  page: number;
}

function buildLines(page: PdfPage, pageNo: number): Line[] {
  const items = page.items.filter((i) => i.str.trim() !== '' || i.str === ' ').slice();
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: PdfItem[][] = [];
  for (const it of items) {
    const g = groups[groups.length - 1];
    if (g && Math.abs(g[0].y - it.y) <= 2.5) g.push(it);
    else groups.push([it]);
  }
  return groups.map((g) => {
    g.sort((a, b) => a.x - b.x);
    const cells: Cell[] = [];
    for (const it of g) {
      const t = it.str;
      if (t.trim() === '') {
        continue;
      }
      const last = cells[cells.length - 1];
      const gap = last ? it.x - last.x2 : Infinity;
      if (last && gap < 4) {
        last.text += (gap < 0.8 ? '' : ' ') + t.trim();
        last.x2 = Math.max(last.x2, it.x + it.w);
      } else {
        cells.push({ x: it.x, x2: it.x + it.w, text: t.trim() });
      }
    }
    return { y: g[0].y, cells, page: pageNo };
  });
}

/* ------------------------------------------------------------------ */
/*  Rozpoznawanie typów komórek                                        */
/* ------------------------------------------------------------------ */

const PL_MONTHS: Record<string, number> = {
  sty: 1, lut: 2, mar: 3, kwi: 4, maj: 5, cze: 6, lip: 7, sie: 8, wrz: 9, paz: 10, lis: 11, gru: 12,
};

/** Data w formacie 15-11-2026, 15.11.2026, 2026-11-15 albo „15 lis 2026”. Zwraca RRRR-MM-DD. */
export function parsePdfDate(text: string): string | null {
  const t = text.trim();
  const m = t.match(/^(\d{1,2})\s+([A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]{3,12})\.?\s+(\d{4})$/);
  if (m) {
    const mon = PL_MONTHS[normalize(m[2]).slice(0, 3)];
    if (!mon) return null;
    const iso = `${m[3]}-${String(mon).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return isValidISO(iso) ? iso : null;
  }
  if (/^\d{1,2}[-./]\d{1,2}[-./]\d{4}$/.test(t) || /^\d{4}-\d{2}-\d{2}$/.test(t)) return parseDate(t);
  return null;
}

const AMOUNT_RE = /^[-−–+]?\s*\d{1,3}(?:[  ]\d{3})*[,.]\d{2}(?:\s*[A-Z]{3})?$|^[-−–+]?\s*\d+[,.]\d{2}(?:\s*[A-Z]{3})?$/;

function isAmountText(t: string): boolean {
  return AMOUNT_RE.test(t.trim());
}
function isNumericFragment(t: string): boolean {
  const s = t.trim();
  return isAmountText(s) || /^[A-Z]{3}$/.test(s) || /^[-−–+]$/.test(s);
}
function currencyOf(t: string): string | undefined {
  return t.match(/([A-Z]{3})\s*$/)?.[1];
}

/* ------------------------------------------------------------------ */
/*  Kolumny tabeli                                                     */
/* ------------------------------------------------------------------ */

type Role = 'date' | 'booking' | 'desc' | 'amount' | 'amountAcct' | 'balance' | 'other';
interface Column {
  x: number;
  x2: number;
  label: string;
  role: Role;
}

function roleOf(label: string): Role {
  const n = normalize(label);
  if (/^saldo/.test(n)) return 'balance';
  if (/^kwota.*waluc.*rachunku/.test(n) || /^kwota.*rachunku/.test(n)) return 'amountAcct';
  if (/^kwota|^wartosc/.test(n)) return 'amount';
  if (/^data.*ksiegowania|^ksiegowanie/.test(n)) return 'booking';
  if (/^data/.test(n)) return 'date';
  if (/operacj|szczegol|opis|tytul|nazwa|kontrahent/.test(n)) return 'desc';
  return 'other';
}

function isHeaderish(line: Line): boolean {
  const txt = normalize(line.cells.map((c) => c.text).join(' '));
  return /\bdata\b/.test(txt) && /(kwota|saldo|wartosc)/.test(txt);
}

/** Szuka nagłówka tabeli (może być dwuwierszowy) i buduje z niego kolumny. */
function findColumns(lines: Line[]): { columns: Column[]; headerEnd: number } | null {
  const hi = lines.findIndex(isHeaderish);
  if (hi < 0) return null;
  const headerLines = [lines[hi]];
  for (let j = hi + 1; j < lines.length; j++) {
    const prev = headerLines[headerLines.length - 1];
    const l = lines[j];
    const hasDate = l.cells.some((c) => parsePdfDate(c.text));
    const hasAmount = l.cells.some((c) => isAmountText(c.text));
    if (prev.y - l.y > 14 || hasDate || hasAmount) break;
    headerLines.push(l);
  }
  const cols: Column[] = [];
  for (const l of headerLines) {
    for (const c of l.cells) {
      const hit = cols.find((k) => Math.abs(k.x - c.x) < 6 || (c.x < k.x2 - 2 && c.x2 > k.x + 2));
      if (hit) {
        hit.label += ' ' + c.text;
        hit.x = Math.min(hit.x, c.x);
        hit.x2 = Math.max(hit.x2, c.x2);
      } else cols.push({ x: c.x, x2: c.x2, label: c.text, role: 'other' });
    }
  }
  cols.sort((a, b) => a.x - b.x);
  for (const c of cols) c.role = roleOf(c.label);
  // pierwsza kolumna z „Data…” bez „księgowania” to data transakcji
  if (!cols.some((c) => c.role === 'date') || !cols.some((c) => c.role === 'amount' || c.role === 'amountAcct')) return null;
  return { columns: cols, headerEnd: hi + headerLines.length };
}

function columnFor(cell: Cell, columns: Column[]): Column | undefined {
  const numeric = isNumericFragment(cell.text);
  if (numeric) {
    const nums = columns.filter((c) => c.role === 'amount' || c.role === 'amountAcct' || c.role === 'balance');
    const cx = (cell.x + cell.x2) / 2;
    let best: Column | undefined;
    let bd = Infinity;
    for (const c of nums) {
      const d = Math.abs((c.x + c.x2) / 2 - cx);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    return best;
  }
  const texts = columns.filter((c) => c.role !== 'amount' && c.role !== 'amountAcct' && c.role !== 'balance');
  let best: Column | undefined;
  for (const c of texts) if (c.x - 6 <= cell.x) best = c;
  return best ?? texts[0];
}

/* ------------------------------------------------------------------ */
/*  Opis z etykietami (np. „Nadawca: … Odbiorca: … Opis transakcji: …”) */
/* ------------------------------------------------------------------ */

const LABEL_RE = /(Numer rachunku nadawcy|Numer rachunku odbiorcy|Nadawca|Odbiorca|Opis transakcji|Tytuł)\s*:/gi;

function splitLabels(text: string): { free: string; fields: Record<string, string> } | null {
  const marks: { key: string; start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  LABEL_RE.lastIndex = 0;
  while ((m = LABEL_RE.exec(text))) marks.push({ key: normalize(m[1]), start: m.index, end: m.index + m[0].length });
  if (!marks.some((k) => k.key === 'nadawca' || k.key === 'odbiorca' || k.key === 'opis transakcji')) return null;
  const fields: Record<string, string> = {};
  marks.forEach((k, i) => {
    const val = text.slice(k.end, i + 1 < marks.length ? marks[i + 1].start : undefined).trim();
    fields[k.key] = fields[k.key] ? `${fields[k.key]} ${val}` : val;
  });
  return { free: text.slice(0, marks[0].start).trim(), fields };
}

const FOOTER_RE = /^(dokument|strona|wydruk|niniejszy|bank|wysokosc|rejonowym|sadzie)/;

function fmtAmount(minor: number): string {
  const abs = Math.abs(minor);
  return `${minor < 0 ? '-' : ''}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/*  Główna funkcja                                                     */
/* ------------------------------------------------------------------ */

interface Rec {
  date: string;
  booking?: string;
  amount: number;
  balance?: number;
  currency?: string;
  descLines: string[];
}

export function parseStatement(pages: PdfPage[]): StatementResult {
  const recs: Rec[] = [];
  const accountNumbers = new Set<string>();

  pages.forEach((page, pi) => {
    const lines = buildLines(page, pi);

    // numery rachunków z nagłówka wyciągu
    for (const l of lines) {
      const t = l.cells.map((c) => c.text).join(' ');
      const km = t.match(/^(?:Konto|Rachunek|Nr rachunku|Numer rachunku)\s*:?\s*((?:\d[ ]?){26})\s*$/i);
      if (km) accountNumbers.add(digitsOnly(km[1]));
      const pm = t.match(/^Produkty\s*:\s*(.*)$/i);
      if (pm) {
        for (const num of pm[1].match(/\b\d{26}\b/g) ?? []) accountNumbers.add(num);
      }
    }
    // „Produkty:” może zawijać się do kolejnej linii
    lines.forEach((l, i) => {
      const t = l.cells.map((c) => c.text).join(' ');
      if (/^Produkty\s*:/i.test(t) && lines[i + 1]) {
        for (const num of lines[i + 1].cells.map((c) => c.text).join(' ').match(/\b\d{26}\b/g) ?? []) accountNumbers.add(num);
      }
    });

    const cols = findColumns(lines);
    if (!cols) return;
    const { columns, headerEnd } = cols;
    const dateCol = columns.find((c) => c.role === 'date')!;
    const amountCol = columns.find((c) => c.role === 'amountAcct') ?? columns.find((c) => c.role === 'amount')!;
    const balanceCol = columns.find((c) => c.role === 'balance');

    interface Anchor {
      idx: number;
      rec: Rec;
    }
    const anchors: Anchor[] = [];
    lines.forEach((l, idx) => {
      if (idx < headerEnd) return;
      let date: string | null = null;
      let amountCell: Cell | undefined;
      for (const c of l.cells) {
        const col = columnFor(c, columns);
        if (col === dateCol && !date) date = parsePdfDate(c.text);
        if (col === amountCol && isAmountText(c.text) && !amountCell) amountCell = c;
      }
      if (!date || !amountCell) return;
      const amount = parseAmount(amountCell.text.replace(/\s*[A-Z]{3}$/, ''));
      if (amount === null) return;
      let balance: number | undefined;
      if (balanceCol) {
        const bc = l.cells.find((c) => columnFor(c, columns) === balanceCol && isAmountText(c.text));
        if (bc) balance = parseAmount(bc.text.replace(/\s*[A-Z]{3}$/, '')) ?? undefined;
      }
      anchors.push({
        idx,
        rec: { date, amount, balance, currency: currencyOf(amountCell.text) ?? 'PLN', descLines: [] },
      });
    });

    anchors.forEach((a, ai) => {
      const end = ai + 1 < anchors.length ? anchors[ai + 1].idx : lines.length;
      let prevY = lines[a.idx].y;
      for (let i = a.idx; i < end; i++) {
        const l = lines[i];
        if (i > a.idx) {
          if (prevY - l.y > 22) break; // przerwa: to już stopka, nie ciąg dalszy operacji
          const joined = normalize(l.cells.map((c) => c.text).join(' '));
          if (FOOTER_RE.test(joined)) break;
        }
        prevY = l.y;
        for (const c of l.cells) {
          const col = columnFor(c, columns);
          if (!col) continue;
          if (col.role === 'booking' || col.role === 'date') {
            const d = parsePdfDate(c.text);
            if (d) {
              if (i > a.idx || col.role === 'booking') a.rec.booking = d;
              continue;
            }
            if (col.role === 'booking' && i > a.idx) continue;
            if (/^data\b/i.test(normalize(c.text))) continue; // etykieta „Data księgowania”
            continue;
          }
          if (col.role === 'desc') a.rec.descLines.push(c.text);
        }
      }
      recs.push(a.rec);
    });
  });

  if (!recs.length) {
    const any = pages.some((p) => p.items.some((i) => i.str.trim()));
    throw new Error(
      any
        ? 'Nie rozpoznano w tym PDF tabeli z operacjami (data, opis, kwota). Pobierz z bankowości wyciąg w formacie CSV.'
        : 'Ten PDF nie zawiera tekstu (to prawdopodobnie skan lub zdjęcie). Pobierz z bankowości wyciąg w formacie CSV.',
    );
  }

  // kontrola salda (gdy wyciąg ma kolumnę „Saldo”): kolejne wiersze muszą się zgadzać co do grosza
  let balanceCheck: BalanceCheck | undefined;
  if (recs.every((r) => r.balance !== undefined) && recs.length > 1) {
    // Najnowsze operacje są zwykle na górze: saldo[i] − kwota[i] = saldo[i+1]. Dopuszczamy też kolejność odwrotną.
    let mismDesc = 0;
    let mismAsc = 0;
    for (let i = 0; i + 1 < recs.length; i++) {
      if (recs[i].balance! - recs[i].amount !== recs[i + 1].balance!) mismDesc++;
      if (recs[i].balance! + recs[i + 1].amount !== recs[i + 1].balance!) mismAsc++;
    }
    balanceCheck = { checked: recs.length - 1, mismatches: Math.min(mismDesc, mismAsc) };
  }

  const headers = ['Data transakcji', 'Data księgowania', 'Opis', 'Kontrahent', 'Kwota', 'Waluta'];
  const rows = recs.map((r) => {
    const joined = r.descLines.join(' ').replace(/\s+/g, ' ').trim();
    let description = joined;
    let counterparty = '';
    const lab = splitLabels(joined);
    if (lab) {
      const f = lab.fields;
      const other =
        r.amount < 0
          ? { name: f['odbiorca'], num: f['numer rachunku odbiorcy'] }
          : { name: f['nadawca'], num: f['numer rachunku nadawcy'] };
      counterparty = [other.name, other.num].filter(Boolean).join(' · ');
      description = f['opis transakcji'] || f['tytul'] || lab.free || '';
    }
    return [r.date, r.booking ?? '', description, counterparty, fmtAmount(r.amount), r.currency ?? 'PLN'];
  });

  return { headers, rows, accountNumbers: [...accountNumbers], balanceCheck, pages: pages.length };
}
