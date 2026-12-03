const pad = (n: number) => String(n).padStart(2, '0');

export function todayISO(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function parts(iso: string): [number, number, number] {
  const [y, m, d] = iso.split('-').map(Number);
  return [y, m, d];
}

export function isValidISO(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = parts(s);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function build(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100) return null;
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  return isValidISO(iso) ? iso : null;
}

/** Parsuje daty w typowych formatach bankowych do RRRR-MM-DD. Dzień przed miesiącem (format polski). */
export function parseDate(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = input.trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T\s].*)?$/);
  if (m) return build(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})(?:[T\s].*)?$/);
  if (m) return build(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{2})$/);
  if (m) return build(2000 + +m[3], +m[2], +m[1]);
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return build(+m[1], +m[2], +m[3]);
  return null;
}

export function addDays(iso: string, n: number): string {
  const [y, m, d] = parts(iso);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** a − b w dniach. */
export function diffDays(a: string, b: string): number {
  const [ya, ma, da] = parts(a);
  const [yb, mb, db] = parts(b);
  return Math.round((Date.UTC(ya, ma - 1, da) - Date.UTC(yb, mb - 1, db)) / 86400000);
}

export function startOfMonth(iso: string): string {
  return iso.slice(0, 8) + '01';
}

export function endOfMonth(iso: string): string {
  const [y, m] = parts(iso);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function addMonths(iso: string, n: number): string {
  const [y, m] = parts(iso);
  const dt = new Date(Date.UTC(y, m - 1 + n, 1));
  return dt.toISOString().slice(0, 10);
}

export function monthKey(iso: string): string {
  return iso.slice(0, 7);
}

export function formatDatePL(iso: string): string {
  if (!isValidISO(iso)) return iso;
  const [y, m, d] = parts(iso);
  return `${pad(d)}.${pad(m)}.${y}`;
}

const MONTHS = [
  'styczeń',
  'luty',
  'marzec',
  'kwiecień',
  'maj',
  'czerwiec',
  'lipiec',
  'sierpień',
  'wrzesień',
  'październik',
  'listopad',
  'grudzień',
];
const MONTHS_SHORT = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];

export function monthLabel(key: string, short = false): string {
  const [y, m] = key.split('-').map(Number);
  return short ? `${MONTHS_SHORT[m - 1]} ${y}` : `${MONTHS[m - 1]} ${y}`;
}

const MONTHS_GEN = [
  'stycznia',
  'lutego',
  'marca',
  'kwietnia',
  'maja',
  'czerwca',
  'lipca',
  'sierpnia',
  'września',
  'października',
  'listopada',
  'grudnia',
];

export function formatDayHeader(iso: string, today: string): string {
  if (iso === today) return 'Dzisiaj';
  if (iso === addDays(today, -1)) return 'Wczoraj';
  const [y, m, d] = parts(iso);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const names = ['Niedziela', 'Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota'];
  const year = y !== +today.slice(0, 4) ? ` ${y}` : '';
  return `${names[dow]}, ${d} ${MONTHS_GEN[m - 1]}${year}`;
}

export type PeriodKey = 'week' | 'month' | 'lastMonth' | 'quarter' | 'year' | 'custom';

export interface DateRange {
  from: string;
  to: string;
}

export const PERIOD_LABELS: Record<PeriodKey, string> = {
  week: 'Tydzień',
  month: 'Miesiąc',
  lastMonth: 'Poprzedni miesiąc',
  quarter: 'Kwartał',
  year: 'Rok',
  custom: 'Własny zakres',
};

export function periodRange(key: PeriodKey, today: string, custom?: DateRange): DateRange {
  const [y, m, d] = parts(today);
  switch (key) {
    case 'week': {
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      const from = addDays(today, -((dow + 6) % 7));
      return { from, to: addDays(from, 6) };
    }
    case 'month':
      return { from: startOfMonth(today), to: endOfMonth(today) };
    case 'lastMonth': {
      const from = addMonths(startOfMonth(today), -1);
      return { from, to: endOfMonth(from) };
    }
    case 'quarter': {
      const qStartMonth = Math.floor((m - 1) / 3) * 3;
      const from = `${y}-${pad(qStartMonth + 1)}-01`;
      return { from, to: endOfMonth(addMonths(from, 2)) };
    }
    case 'year':
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'custom':
      return custom && custom.from <= custom.to ? custom : { from: startOfMonth(today), to: endOfMonth(today) };
  }
}

/**
 * Okres porównawczy. Dla miesięcy kalendarzowych: poprzedni miesiąc, a gdy bieżący trwa –
 * tyle samych dni (od 1. do tego samego dnia miesiąca), żeby porównanie było uczciwe.
 */
export function previousRange(r: DateRange, today: string): DateRange {
  const len = diffDays(r.to, r.from) + 1;
  const monthAligned = r.from.endsWith('-01') && r.to <= endOfMonth(r.from);
  if (monthAligned) {
    const prevFrom = addMonths(r.from, -1);
    const prevEnd = endOfMonth(prevFrom);
    const effectiveLen = r.to >= today && today >= r.from ? diffDays(today, r.from) + 1 : len;
    const prevTo = addDays(prevFrom, effectiveLen - 1);
    return { from: prevFrom, to: prevTo > prevEnd ? prevEnd : prevTo };
  }
  const prevTo = addDays(r.from, -1);
  return { from: addDays(prevTo, -(len - 1)), to: prevTo };
}
